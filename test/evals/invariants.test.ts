// Milestone 4, T4: each invariant for agent runs (decision 0017) fails on a hand-made history that
// breaks it. Every history starts as a clean rehearsal of incident 4211 approved, which passes them
// all, and is then edited to break one thing.

import type {
  History,
  HistoryEntry,
  Invariant,
  JournalEntry,
  JournalEvent,
} from '@kylewillett/troupe/rehearsal';
import { beforeAll, describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import {
  agentRunInvariants,
  DEADLINE_GRACE_MS,
  INVARIANTS,
  type AgentRunInvariant,
} from '../../src/evals/invariants.ts';
import { agent, type Agent, type Budget, type RunEvent } from '../../src/index.ts';
import { caseScenario, loadCase, TRIAGE_STREAM, writtenAt } from './rehearsal-helpers.ts';

const recording = loadCase('4211-approved');
const QUIET_FROM = 110_000;
const WITHIN = 160_000;

let clean: History;
beforeAll(async () => {
  const run = await caseScenario(recording).run({ seed: 1, plan: [] });
  clean = run.history;
});

type Entry = HistoryEntry & Record<string, unknown>;

/** A copy of the clean history to edit. */
function edit(change: (entries: Entry[], journal: JournalEvent[]) => void): History {
  const entries = structuredClone(clean) as Entry[];
  const last = entries.at(-1) as unknown as JournalEntry;
  const journal = [...last.events];
  change(entries, journal);
  entries[entries.length - 1] = { ...last, events: journal };
  return entries;
}

/** The invariants, with the triage agent's budget changed if `budget` is given. */
function invariants(budget?: Budget): Invariant[] {
  let agents: readonly Agent[] = caseAgents();
  if (budget !== undefined) {
    const [triage, ...rest] = agents as [Agent, ...Agent[]];
    agents = [
      agent({
        name: triage.name,
        model: triage.model,
        system: triage.system,
        tools: triage.tools,
        budget,
        persistence: triage.persistence,
      }),
      ...rest,
    ];
  }
  return agentRunInvariants({ recording, agents, quietFrom: QUIET_FROM, finishWithinMs: WITHIN });
}

function check(name: AgentRunInvariant, history: History, budget?: Budget) {
  const inv = invariants(budget).find((i) => i.name === name);
  if (inv === undefined) throw new Error(`no invariant ${name}`);
  return inv.check(history);
}

/** The journal events of the triage run, with their place in `journal`. */
function triageEvents(journal: JournalEvent[]): { i: number; e: JournalEvent; event: RunEvent }[] {
  return journal.flatMap((e, i) =>
    e.persistenceId === TRIAGE_STREAM ? [{ i, e, event: e.event as RunEvent }] : [],
  );
}

/** The seq of the triage run's `runFinished` in the clean history. */
function finishSeq(): number {
  const last = clean.at(-1) as JournalEntry;
  const e = last.events.find(
    (x) => x.persistenceId === TRIAGE_STREAM && (x.event as RunEvent).type === 'runFinished',
  );
  if (e === undefined) throw new Error('no runFinished');
  return e.seq;
}

function note(time: number, name: string, data: Record<string, unknown>): Entry {
  return { kind: 'note', time, node: 'node', inc: 1, name, data } as unknown as Entry;
}

it('are all kept by a clean run, in order', () => {
  const all = invariants();
  expect(all.map((i) => i.name)).toEqual([...INVARIANTS]);
  for (const inv of all) expect(inv.check(clean), inv.name).toEqual([]);
});

describe('endsAsRecorded', () => {
  it('fails when the root ends another way', () => {
    const history = edit((_entries, journal) => {
      const finished = triageEvents(journal).find((x) => x.event.type === 'runFinished');
      if (finished === undefined) throw new Error('no runFinished');
      journal[finished.i] = {
        ...finished.e,
        event: { type: 'runFinished', outcome: 'failed', text: 'Something else' },
      };
    });
    const [v] = check('endsAsRecorded', history);
    expect(v?.message).toMatch(/the root ended failed \("Something else"\)/);
    expect(v).not.toHaveProperty('expected');
  });

  it('expects it when a page that isn’t safe to repeat was cut off', () => {
    const history = edit((_entries, journal) => {
      const events = triageEvents(journal);
      const page = events.find(
        (x) => x.event.type === 'toolFinished' && x.event.callId === 'toolu_04',
      );
      const finished = events.find((x) => x.event.type === 'runFinished');
      if (page === undefined || finished === undefined) throw new Error('no page');
      journal[page.i] = {
        ...page.e,
        event: {
          type: 'toolFinished',
          step: 4,
          callId: 'toolu_04',
          result: { ok: false, error: 'cut off', interrupted: true },
        },
      };
      journal[finished.i] = {
        ...finished.e,
        event: { type: 'runFinished', outcome: 'failed', text: 'The model call failed: left' },
      };
    });
    const [v] = check('endsAsRecorded', history);
    expect(v?.expected).toMatch(/page_oncall was cut off/);
  });

  it('expects it when a step’s attempts ran out', () => {
    const history = edit((_entries, journal) => {
      const finished = triageEvents(journal).find((x) => x.event.type === 'runFinished');
      if (finished === undefined) throw new Error('no runFinished');
      journal[finished.i] = {
        ...finished.e,
        event: {
          type: 'runFinished',
          outcome: 'failed',
          text: 'The model call failed 5 times. The last error: Overloaded',
        },
      };
    });
    expect(check('endsAsRecorded', history)[0]?.expected).toMatch(/attempts ran out/);
  });
});

describe('noRepeatedCalls', () => {
  it('fails when the model is called for a step whose response was written', () => {
    const history = edit((entries) => {
      entries.splice(-1, 0, note(100_000, 'modelCall', { runId: 'incident-4211', step: 1 }));
    });
    const [v] = check('noRepeatedCalls', history);
    expect(v?.message).toMatch(/called the model for step 1 at 100000 ms, after its response/);
  });
});

describe('atMostOnceEffects', () => {
  it('fails when a tool that isn’t idempotent does what it does twice for a call, and not one that is', () => {
    const effect = (callId: string, tool: string) =>
      note(100_000, 'toolEffect', { runId: 'incident-4211', callId, tool });
    const page = edit((entries) => {
      entries.splice(-1, 0, effect('toolu_04', 'page_oncall'));
    });
    expect(check('atMostOnceEffects', page)[0]?.message).toMatch(
      /page_oncall, which isn't idempotent, ran again for call toolu_04/,
    );
    const query = edit((entries) => {
      entries.splice(-1, 0, effect('toolu_01', 'query_metrics'));
    });
    expect(check('atMostOnceEffects', query)).toEqual([]);
  });
});

describe('stableIdempotencyKeys', () => {
  it('fails when a call’s attempts have different keys', () => {
    const history = edit((entries) => {
      entries.splice(
        -1,
        0,
        note(100_000, 'toolCall', {
          runId: 'incident-4211',
          callId: 'toolu_01',
          tool: 'query_metrics',
          key: 'incident-4211:1:toolu_01:2',
        }),
      );
    });
    expect(check('stableIdempotencyKeys', history)[0]?.message).toMatch(
      /had the key "incident-4211:1:toolu_01", then "incident-4211:1:toolu_01:2"/,
    );
  });
});

describe('journalFolds', () => {
  it('fails on a gap in a journal', () => {
    const history = edit((_entries, journal) => {
      const third = triageEvents(journal)[2];
      if (third === undefined) throw new Error('no events');
      journal.splice(third.i, 1);
    });
    expect(check('journalFolds', history)[0]?.message).toMatch(/skips from event 2 to 4/);
  });

  it('fails on a journal that doesn’t start with runStarted, or doesn’t fold', () => {
    const unstarted = edit((_entries, journal) => {
      const [first, second] = triageEvents(journal);
      if (first === undefined || second === undefined) throw new Error('no events');
      journal[first.i] = { ...first.e, event: second.e.event };
    });
    expect(check('journalFolds', unstarted)[0]?.message).toMatch(/doesn't start with runStarted/);
    const unfolding = edit((_entries, journal) => {
      const second = triageEvents(journal)[1];
      if (second === undefined) throw new Error('no events');
      journal[second.i] = { ...second.e, event: { type: 'noSuchEvent' } };
    });
    expect(check('journalFolds', unfolding)[0]?.message).toMatch(/doesn't fold/);
  });

  it('passes a run cancelled before it started, whose only event is its runFinished', () => {
    const cancelled = (outcome: string) =>
      edit((_entries, journal) => {
        const events = triageEvents(journal);
        const [first] = events;
        if (first === undefined) throw new Error('no events');
        journal[first.i] = {
          ...first.e,
          event: { type: 'runFinished', outcome, text: 'Cancelled: A duplicate.' },
        };
        for (const { i } of events.slice(1).reverse()) journal.splice(i, 1);
      });
    expect(check('journalFolds', cancelled('cancelled'))).toEqual([]);
    // Only cancelling can end a run nobody started.
    expect(check('journalFolds', cancelled('completed'))[0]?.message).toMatch(
      /doesn't start with runStarted/,
    );
  });
});

describe('budgetsHold', () => {
  const budget = { maxSteps: 20, maxTokens: 200_000, deadlineMs: 15 * 60_000 };

  it('fails on a run that took more steps than its budget', () => {
    expect(check('budgetsHold', clean, { ...budget, maxSteps: 3 })[0]?.message).toMatch(
      /took 5 steps, past its budget of 3/,
    );
  });

  it('fails on a run that used more tokens than its budget, plus a step', () => {
    expect(check('budgetsHold', clean, { ...budget, maxTokens: 2_000 })[0]?.message).toMatch(
      /tokens, more than a step past its budget of 2000/,
    );
    // Within a step of it is the budget working: the step that ran it out ends the run.
    expect(check('budgetsHold', clean, { ...budget, maxTokens: 15_000 })).toEqual([]);
  });

  it('fails on a run that finished past its deadline, once the faults then were over', () => {
    const start = writtenAt(clean, TRIAGE_STREAM, 1);
    const deadlineMs = 60_000;
    const late = check('budgetsHold', clean, { ...budget, deadlineMs });
    expect(late[0]?.message).toMatch(
      new RegExp(`finished at \\d+ ms, past its deadline at ${String(start + deadlineMs)} ms`),
    );
    // A fault under way at the deadline, until 5 s before the run finished, excuses the wait.
    const finish = writtenAt(clean, TRIAGE_STREAM, finishSeq());
    const held = edit((entries) => {
      const fault = { at: start + deadlineMs - 1, kill: 'node', restartAfterMs: 1 };
      entries.splice(1, 0, {
        kind: 'fault',
        time: start + deadlineMs - 1,
        index: 0,
        phase: 'begin',
        fault,
      } as unknown as Entry);
      entries.splice(-1, 0, {
        kind: 'fault',
        time: finish - DEADLINE_GRACE_MS,
        index: 0,
        phase: 'end',
        fault,
      } as unknown as Entry);
    });
    expect(check('budgetsHold', held, { ...budget, deadlineMs })).toEqual([]);
  });
});

describe('finishes', () => {
  it('fails when a run never finished, unless the run was cut short first', () => {
    const history = edit((_entries, journal) => {
      const finished = triageEvents(journal).find((x) => x.event.type === 'runFinished');
      if (finished === undefined) throw new Error('no runFinished');
      journal.splice(finished.i, 1);
    });
    expect(check('finishes', history)[0]?.message).toMatch(/run incident-4211 never finished/);
    const cut = edit((entries) => {
      const first = entries[0];
      if (first !== undefined) entries[0] = { ...first, untilMs: 60_000 };
    });
    expect(check('finishes', cut)).toEqual([]);
  });

  it('fails when a run finished too long after the faults ended', () => {
    const history = edit((entries) => {
      const at = writtenAt(clean, TRIAGE_STREAM, finishSeq());
      for (const [i, e] of entries.entries()) {
        if (e.kind === 'db' && e.time === at && e.target.startsWith(TRIAGE_STREAM)) {
          entries[i] = { ...e, time: QUIET_FROM + WITHIN + 1 };
        }
      }
    });
    expect(check('finishes', history)[0]?.message).toMatch(/finished at 270001 ms, more than/);
  });
});

describe('approvalsSurvive', () => {
  const remove = (type: string) =>
    edit((_entries, journal) => {
      const found = triageEvents(journal).find((x) => x.event.type === type);
      if (found !== undefined) journal.splice(found.i, 1);
    });
  const repeat = (type: string) =>
    edit((_entries, journal) => {
      const found = triageEvents(journal).find((x) => x.event.type === type);
      if (found !== undefined) journal.splice(found.i + 1, 0, { ...found.e });
    });

  it('fails when a call waiting for approval finished with no decision', () => {
    expect(check('approvalsSurvive', remove('approvalDecided'))[0]?.message).toMatch(
      /finished call toolu_04, which was waiting for approval, with no decision/,
    );
  });

  it('fails when a call is asked about again, or decided twice', () => {
    expect(check('approvalsSurvive', repeat('approvalRequested'))[0]?.message).toMatch(
      /asked for approval of call toolu_04 again/,
    );
    expect(check('approvalsSurvive', repeat('approvalDecided'))[0]?.message).toMatch(
      /decided call toolu_04 twice/,
    );
  });

  it('fails when a decision made before a restart is asked again after it', () => {
    const history = edit((_entries, journal) => {
      const events = triageEvents(journal);
      const asked = events.find((x) => x.event.type === 'approvalRequested');
      const decided = events.find((x) => x.event.type === 'approvalDecided');
      if (asked === undefined || decided === undefined) throw new Error('no approval');
      // Later in the stream than the decision, as a restart's new request would be.
      journal.splice(decided.i + 1, 0, { ...asked.e, seq: decided.e.seq + 0.5 });
    });
    expect(check('approvalsSurvive', history)[0]?.message).toMatch(/again, after it was decided/);
  });
});
