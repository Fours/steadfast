// Milestone 6, T4: the invariants for agent runs at their edges (decision 0029), on histories built
// by hand. invariants.test.ts edits real rehearsals, which never put two things in one ms, end a
// run exactly at a bound, or change an ending's outcome without its text. Mutation testing found
// each of these untested, so each test here checks the whole violation, message and all, since
// the message is what a user reads when a seed fails. Every invariant is built inside its test,
// never at module level, so a mutant is on when it's built.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import type { History, HistoryEntry, Invariant, JournalEvent } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import {
  agentRunInvariants,
  journaledRuns,
  notes,
  writtenAt,
  type AgentRunInvariant,
} from '../../src/evals/invariants.ts';
import { agent, type Agent, type Budget, type RunEvent } from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';
import {
  allAppended,
  appended,
  faultSpan,
  history,
  note,
  recordedJournal,
  runPath,
  spawned,
  start,
} from './hand-made.ts';
import { loadCase } from './rehearsal-helpers.ts';

const recording = loadCase('4211-approved');
const ROOT = 'incident-4211';
const TRIAGE = `run-triage-${ROOT}`;
const ANALYST = `run-log-analyst-${ROOT}/2.0`;
const QUIET_FROM = 100_000;
const WITHIN = 50_000;
/** When every event is written, unless a test says otherwise. */
const WRITTEN = 1_000;

const finished = recording.runs[0]?.events.at(-1)?.event;
if (finished?.type !== 'runFinished') throw new Error('the recording’s root never finished');
const TEXT = finished.text;

interface Options {
  readonly budget?: Budget;
  readonly roots?: readonly string[];
}

/** The triage and analyst agents, with the triage agent's budget changed if `budget` is given. */
function agents(budget?: Budget): readonly Agent[] {
  const [triage, ...rest] = caseAgents() as [Agent, ...Agent[]];
  if (budget === undefined) return [triage, ...rest];
  return [
    agent({
      name: triage.name,
      model: triage.model,
      system: triage.system,
      tools: triage.tools,
      budget: { ...triage.budget, ...budget },
      persistence: triage.persistence,
    }),
    ...rest,
  ];
}

function check(name: AgentRunInvariant, h: History, options: Options = {}) {
  const inv = agentRunInvariants({
    recording,
    agents: agents(options.budget),
    quietFrom: QUIET_FROM,
    finishWithinMs: WITHIN,
    ...(options.roots === undefined ? {} : { roots: options.roots }),
  }).find((i: Invariant) => i.name === name);
  if (inv === undefined) throw new Error(`no invariant ${name}`);
  return inv.check(h);
}

/** The recorded journal, with the root's events changed by `change`, by seq. */
function journal(
  change: (event: RunEvent, seq: number, runId: string) => RunEvent | undefined = (e) => e,
  rename: (runId: string) => string = (id) => id,
): JournalEvent[] {
  return recordedJournal(recording, rename, (runId, e, seq) => change(e, seq, runId) ?? e).filter(
    (e) => (e.event as { type?: unknown }).type !== 'dropped',
  );
}

/** Drops the event: `journal`'s change returns it to leave the event out. */
const DROP = { type: 'dropped' } as unknown as RunEvent;

/** The root's ending replaced with `outcome` and `text`. */
const endedWith =
  (outcome: string, text: string, onlyRun = ROOT) =>
  (e: RunEvent, _seq: number, runId: string): RunEvent =>
    e.type === 'runFinished' && runId === onlyRun ? ({ ...e, outcome, text } as RunEvent) : e;

/** A history of `events`, every event written at `WRITTEN`, and `entries` besides. */
function written(events: readonly JournalEvent[], entries: readonly HistoryEntry[] = []): History {
  return history([...allAppended(events, WRITTEN), ...entries], events);
}

describe('endsAsRecorded', () => {
  it('fails on another outcome with the recorded text, and the recorded outcome with other text', () => {
    expect(check('endsAsRecorded', written(journal(endedWith('completed', 'Other'))))).toEqual([
      {
        invariant: 'endsAsRecorded',
        message: 'the root ended completed ("Other"), and its recording ended completed',
        time: WRITTEN,
      },
    ]);
    const [v] = check('endsAsRecorded', written(journal(endedWith('failed', TEXT))));
    expect(v?.message).toBe(
      `the root ended failed ("${TEXT.slice(0, 77)}..."), and its recording ended completed`,
    );
  });

  it('clips an ending longer than 80 characters, and no shorter one', () => {
    const eighty = 'x'.repeat(80);
    const [kept] = check('endsAsRecorded', written(journal(endedWith('failed', eighty))));
    expect(kept?.message).toBe(
      `the root ended failed ("${eighty}"), and its recording ended completed`,
    );
    const [clipped] = check('endsAsRecorded', written(journal(endedWith('failed', `${eighty}y`))));
    expect(clipped?.message).toContain(`("${'x'.repeat(77)}...")`);
  });

  it('judges each root by its own run, and excuses it only by what its own tree did', () => {
    const copy = (id: string) => id.replace(ROOT, 'copy-2');
    // Copy 2 comes first in the journal, ends otherwise, and its sub-run's read_log ran out of
    // attempts. The recorded root ends as recorded, but a page in its tree was cut off.
    const second = journal((e, _seq, runId) => {
      if (e.type === 'runFinished' && runId === 'copy-2') {
        return { ...e, outcome: 'failed', text: 'Gave up.' };
      }
      return e.type === 'toolFinished' && e.callId === 'toolu_a1'
        ? { ...e, result: { ok: false, error: 'The tool call failed 5 times. Last: reset' } }
        : e;
    }, copy);
    const first = journal((e) =>
      e.type === 'toolFinished' && e.callId === 'toolu_04'
        ? { ...e, result: { ok: false, error: 'cut off', interrupted: true } }
        : e,
    );
    const both = written([...second, ...first]);
    expect(check('endsAsRecorded', both, { roots: [ROOT, 'copy-2'] })).toEqual([
      {
        invariant: 'endsAsRecorded',
        message: 'root copy-2 ended failed ("Gave up."), and its recording ended completed',
        time: WRITTEN,
        expected: "read_log's attempts ran out in run copy-2/2.0, under the plan's faults",
      },
    ]);
    // Without its sub-run's excuse, copy 2's ending isn't expected, whatever the other tree did.
    const plain = journal(endedWith('failed', 'Gave up.', 'copy-2'), copy);
    const [v] = check('endsAsRecorded', written([...plain, ...first]), {
      roots: [ROOT, 'copy-2'],
    });
    expect(v).not.toHaveProperty('expected');
  });

  it('finds the root by its agent as well as its id', () => {
    // A run of another agent with the root's id, ended otherwise, ahead of the root.
    const impostor = recordedJournal(recording)
      .filter((e) => e.persistenceId === ANALYST)
      .map((e) => ({
        ...e,
        persistenceId: `run-log-analyst-${ROOT}`,
        event:
          (e.event as RunEvent).type === 'runFinished'
            ? { ...(e.event as object), outcome: 'failed' }
            : e.event,
      })) as JournalEvent[];
    expect(check('endsAsRecorded', written([...impostor, ...journal()]))).toEqual([]);
  });

  it('expects no ending from a failure that was neither cut off nor out of attempts', () => {
    const failed = journal((e, _seq, runId) => {
      if (e.type === 'toolFinished' && e.callId === 'toolu_04') {
        return { ...e, result: { ok: false, error: 'boom' } };
      }
      return endedWith('failed', 'Gave up 3 times. Sorry.')(e, _seq, runId);
    });
    const [v] = check('endsAsRecorded', written(failed));
    expect(v?.message).toContain('the root ended failed');
    expect(v).not.toHaveProperty('expected');
  });
});

describe('noRepeatedCalls, atMostOnceEffects and stableIdempotencyKeys', () => {
  it('fails a model call in the same ms its step’s response was written, naming the node', () => {
    const h = written(journal(), [note(WRITTEN, 'modelCall', { runId: ROOT, step: 2 }, 'node-2')]);
    expect(check('noRepeatedCalls', h)).toEqual([
      {
        invariant: 'noRepeatedCalls',
        message: `run ${ROOT} called the model for step 2 at 1000 ms, after its response was written at 1000 ms`,
        time: WRITTEN,
        nodes: ['node-2'],
      },
    ]);
  });

  it('names the node of a repeated effect, and takes a tool or run it doesn’t know as idempotent', () => {
    const effect = (time: number, tool: string, runId = ROOT) =>
      note(time, 'toolEffect', { runId, callId: 'toolu_04', tool }, 'node-3');
    const h = written(journal(), [
      effect(2_000, 'page_oncall'),
      effect(3_000, 'page_oncall'),
      effect(2_000, 'unknown_tool'),
      effect(3_000, 'unknown_tool'),
      effect(2_000, 'page_oncall', 'no-such-run'),
      effect(3_000, 'page_oncall', 'no-such-run'),
    ]);
    expect(check('atMostOnceEffects', h)).toEqual([
      {
        invariant: 'atMostOnceEffects',
        message: `page_oncall, which isn't idempotent, ran again for call toolu_04 of run ${ROOT} at 3000 ms, having run at 2000 ms`,
        time: 3_000,
        nodes: ['node-3'],
      },
    ]);
  });

  it('names the node of a call whose key changed', () => {
    const call = (time: number, key: string) =>
      note(
        time,
        'toolCall',
        { runId: ROOT, callId: 'toolu_01', tool: 'query_metrics', key },
        'node-2',
      );
    expect(
      check('stableIdempotencyKeys', written(journal(), [call(2_000, 'k1'), call(3_000, 'k2')])),
    ).toEqual([
      {
        invariant: 'stableIdempotencyKeys',
        message: `query_metrics's call toolu_01 of run ${ROOT} had the key "k1", then "k2"`,
        time: 3_000,
        nodes: ['node-2'],
      },
    ]);
  });
});

describe('journalFolds', () => {
  it('fails a run cancelled before it started that has events after its ending, at the history’s end', () => {
    const stream = 'run-triage-other';
    const events: JournalEvent[] = [
      {
        persistenceId: stream,
        seq: 1,
        event: { type: 'runFinished', outcome: 'cancelled', text: 'x' },
      },
      {
        persistenceId: stream,
        seq: 2,
        event: {
          type: 'attemptFailed',
          step: 1,
          target: { kind: 'model' },
          error: { message: 'x' },
        },
      },
    ];
    const h = history([...allAppended(events, WRITTEN)], events, { end: 5_000 });
    expect(check('journalFolds', h)).toEqual([
      {
        invariant: 'journalFolds',
        message: `${stream}: doesn't start with runStarted`,
        time: 5_000,
      },
    ]);
  });
});

describe('budgetsHold', () => {
  it('allows exactly the steps in the budget', () => {
    expect(check('budgetsHold', written(journal()), { budget: { maxSteps: 5 } })).toEqual([]);
  });

  // The root's five responses use 10,089 tokens and its sub-run 3,081, so 13,170 in all, and the
  // largest step is 2,652.
  it('allows a tree up to a step past its tokens, adding input and output, and no further', () => {
    expect(check('budgetsHold', written(journal()), { budget: { maxTokens: 10_518 } })).toEqual([]);
    expect(
      check('budgetsHold', history(allAppended(journal(), WRITTEN), journal(), { end: 7_000 }), {
        budget: { maxTokens: 10_517 },
      }),
    ).toEqual([
      {
        invariant: 'budgetsHold',
        message: `run ${ROOT} used 13170 tokens, more than a step past its budget of 10517`,
        time: 7_000,
      },
    ]);
  });

  /** The root, started at 10 s on its clock, and finished, written at `at`, with `entries`. */
  function deadlineHistory(at: number, entries: readonly HistoryEntry[] = []): History {
    const events = journal((e) => (e.type === 'runStarted' ? { ...e, startedAt: 10_000 } : e));
    const writes = events.map((e) =>
      appended(e.persistenceId === TRIAGE && e.seq === 14 ? at : WRITTEN, e.persistenceId, e.seq),
    );
    return history([...writes, ...entries], events);
  }

  // The deadline is 900 s after the run began, written at 1 s: 901,000 ms. With a node's clock
  // 100 ppm off, the deadline may shift by 900 s × 2 × 100 ppm = 180 ms, plus 5 s of grace.
  it('allows the grace and twice the drift past the deadline, and not a ms more', () => {
    const drifting = start(0, 'node-1', 0, 100);
    expect(check('budgetsHold', deadlineHistory(906_180, [drifting]))).toEqual([]);
    expect(check('budgetsHold', deadlineHistory(906_181, [drifting]))).toEqual([
      {
        invariant: 'budgetsHold',
        message: `run ${ROOT} finished at 906181 ms, past its deadline at 901000 ms`,
        time: 906_181,
      },
    ]);
  });

  it('waits for a fault under way at the deadline, from one that begins at it, but not a later one', () => {
    const pause = { at: 901_000, pause: 'node-3', ms: 2_000 } as const;
    const atDeadline = faultSpan(0, 901_000, 903_000, pause);
    const [v] = check('budgetsHold', deadlineHistory(908_001, atDeadline));
    expect(v?.message).toBe(
      `run ${ROOT} finished at 908001 ms, past its deadline at 901000 ms, and the faults then over at 903000 ms`,
    );
    const later = faultSpan(0, 950_000, 960_000, { ...pause, at: 950_000 });
    expect(check('budgetsHold', deadlineHistory(906_001, later))).toHaveLength(1);
  });

  it('says a run that never finished was still running', () => {
    const events = journal((e, seq, runId) => (runId === ROOT && seq === 14 ? DROP : e));
    const h = history(allAppended(events, WRITTEN), events, { end: 950_000 });
    expect(check('budgetsHold', h)).toEqual([
      {
        invariant: 'budgetsHold',
        message: `run ${ROOT} was still running at 950000 ms, past its deadline at 901000 ms`,
        time: 950_000,
      },
    ]);
  });
});

describe('finishes', () => {
  const unfinished = () => journal((e, seq, runId) => (runId === ROOT && seq === 14 ? DROP : e));
  const bound = QUIET_FROM + WITHIN;

  it('judges a run cut short at or after its bound, and not one cut short before it', () => {
    const cut = (untilMs: number) =>
      check(
        'finishes',
        history(allAppended(unfinished(), WRITTEN), unfinished(), {
          run: { untilMs },
          end: untilMs,
        }),
      );
    expect(cut(bound - 1)).toEqual([]);
    const never = {
      invariant: 'finishes',
      message: `run ${ROOT} never finished, 50000 ms after the faults ended at 100000 ms`,
      time: bound,
    };
    expect(cut(bound)).toEqual([never]);
    expect(cut(bound + 1)).toEqual([never]);
  });

  it('allows a run that finished exactly at its bound', () => {
    const events = journal();
    const writes = events.map((e) =>
      appended(
        e.persistenceId === TRIAGE && e.seq === 14 ? bound : WRITTEN,
        e.persistenceId,
        e.seq,
      ),
    );
    expect(check('finishes', history(writes, events))).toEqual([]);
  });
});

describe('approvalsSurvive', () => {
  it('says a call was asked about again, and finished with no decision', () => {
    const again = journal((e, seq, runId) =>
      runId === ROOT && seq === 11
        ? {
            type: 'approvalRequested',
            runId: ROOT,
            step: 4,
            callId: 'toolu_04',
            tool: 'page_oncall',
            input: {},
            requestedAt: 0,
          }
        : e,
    );
    expect(check('approvalsSurvive', written(again)).map((v) => v.message)).toEqual([
      `run ${ROOT} asked for approval of call toolu_04 again`,
      `run ${ROOT} finished call toolu_04, which was waiting for approval, with no decision`,
    ]);
  });
});

describe('noRepeatedCalls after a pause', () => {
  const WOKE =
    "node-1 woke from a pause after run incident-4211 had moved, and called the model before the journal fenced it (Troupe's 0029)";
  const pause = (node: string, from: number, to: number, index = 0) =>
    faultSpan(index, from, to, { at: from, pause: node, ms: to - from });

  /** Why node-1's call for step 2 of `runId` at 5 s is expected, with `entries` besides. */
  function why(entries: readonly HistoryEntry[], runId = ROOT): string | undefined {
    const h = written(journal(), [
      note(5_000, 'modelCall', { runId, step: 2 }, 'node-1', 0),
      ...entries,
    ]);
    const [v] = check('noRepeatedCalls', h);
    return v?.expected;
  }
  const movedTo = (node: string, inc = 0, at = 3_000, id = ROOT) =>
    spawned(at, node, inc, runPath(id));

  it('expects a call from a node that woke from a pause after its run moved, for a sub-run too', () => {
    expect(why([...pause('node-1', 2_000, 4_000), movedTo('node-2')])).toBe(WOKE);
    expect(why([...pause('node-1', 2_000, 4_000), movedTo('node-2')], `${ROOT}/2.0`)).toBe(WOKE);
    // Woke just as it called, and one of two pauses on another node.
    expect(why([...pause('node-1', 2_000, 5_000), movedTo('node-2')])).toBe(WOKE);
    expect(
      why([
        ...pause('node-1', 2_000, 4_000),
        ...pause('node-3', 2_000, 4_000, 1),
        movedTo('node-2'),
      ]),
    ).toBe(WOKE);
    // Moved to the node's own next incarnation.
    expect(why([...pause('node-1', 2_000, 4_000), movedTo('node-1', 1)])).toBe(WOKE);
  });

  it('expects nothing from a node that wasn’t paused, or was still paused, or only killed', () => {
    expect(why([...pause('node-3', 2_000, 4_000), movedTo('node-2')])).toBeUndefined();
    expect(why([...pause('node-1', 2_000, 6_000), movedTo('node-2')])).toBeUndefined();
    const kill = faultSpan(0, 2_000, 4_000, { at: 2_000, kill: 'node-1', restartAfterMs: 2_000 });
    expect(why([...kill, movedTo('node-2')])).toBeUndefined();
  });

  it('expects nothing when the run hadn’t moved: another run did, it stayed, or it moved later', () => {
    const paused = pause('node-1', 2_000, 4_000);
    expect(why([...paused, movedTo('node-2', 0, 3_000, 'another')])).toBeUndefined();
    expect(why([...paused, movedTo('node-1', 0)])).toBeUndefined();
    expect(why([...paused, movedTo('node-2', 0, 5_000)])).toBeUndefined();
  });
});

describe('the readings the invariants share', () => {
  const named = (name: string) =>
    agent({ name, model: scriptedModel([]), system: '', persistence: inMemoryPersistence() });

  it('match a stream to the agent with the longest name it starts with, and sort its events', () => {
    const [a, ab] = [named('a'), named('a-b')];
    const events: JournalEvent[] = [3, 1, 2].map((seq) => ({
      persistenceId: 'run-a-b-x',
      seq,
      event: null,
    }));
    const h = history([], events);
    for (const list of [
      [a, ab],
      [ab, a],
    ]) {
      const [run] = journaledRuns(h, list);
      expect(run?.agent).toBe(ab);
      expect(run?.runId).toBe('x');
      expect(run?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    }
  });

  it('read when each event was written from applied appends only, first write wins', () => {
    const db = (time: number, target: string, op = 'journal.append'): HistoryEntry => ({
      kind: 'db',
      time,
      node: 'node-1',
      op,
      target,
      applied: true,
      ok: true,
      reply: 'delivered',
    });
    const h = history([
      db(1, 's@0+2'),
      db(2, 's@1+1'),
      db(3, 'other@0+1', 'shards.acquire'),
      db(4, 'nothing+1'),
      db(5, 'odd+1@2'),
      db(6, '@0+1'),
      { ...db(7, 'late@0+1'), applied: false } as HistoryEntry,
    ]);
    expect([...writtenAt(h)]).toEqual([
      ['s#1', 1],
      ['s#2', 1],
      ['#1', 6],
    ]);
  });

  it('take only notes of the name whose data is an object', () => {
    const h = history(
      [null, [1], 'text', 7, { runId: 'r' }].map((data, i) => ({
        kind: 'note',
        time: i,
        node: 'n',
        inc: 0,
        name: 'x',
        data,
      })),
    );
    expect(notes(h, 'x').map((n) => n.data)).toEqual([{ runId: 'r' }]);
  });
});
