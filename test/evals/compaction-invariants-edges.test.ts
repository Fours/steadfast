// Milestone 7, T2: `compactsCleanly` and what compaction changes in the other invariants, at their
// edges, on histories built by hand from the compacting case's journal (decisions 0029 and 0034).
// Each test checks the whole violation, message and all. Every invariant is built inside its
// test, never at module level, so a mutant is on when it's built.

import type { History, HistoryEntry, Invariant, JournalEvent } from '@kylewillett/troupe/rehearsal';
import type { JsonValue } from '@kylewillett/troupe';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Recording } from '../../src/evals/index.ts';
import {
  agentRunInvariants,
  compactionProblem,
  type AgentRunInvariant,
} from '../../src/evals/invariants.ts';
import { agent, type Agent, type Budget, type RunEvent } from '../../src/index.ts';
import { summaryTurn } from '../../src/run/compaction.ts';
import { initialState, onEvent } from '../../src/run/state.ts';
import type { RunState } from '../../src/run/types.ts';
import { say } from '../../src/testkit/index.ts';
import { COMPACTING_RUN_ID, compactingAgents, compactingCase } from './compacting-case.ts';
import {
  allAppended,
  appended,
  faultSpan,
  history,
  note,
  recordedJournal,
  runPath,
  spawned,
} from './hand-made.ts';

const ROOT = COMPACTING_RUN_ID;
const LEAD = `run-lead-${ROOT}`;
const WRITTEN = 1_000;

let recording: Recording;
beforeAll(async () => {
  recording = await compactingCase();
});

/** The case's agents, the root's budget changed if `budget` is given. */
function agentsWith(budget?: Budget): readonly Agent[] {
  const [lead, digger] = compactingAgents().agents;
  if (budget === undefined) return [lead, digger];
  const changed = agent({
    name: lead.name,
    model: lead.model,
    system: lead.system,
    tools: lead.tools,
    budget: { ...lead.budget, ...budget },
    persistence: lead.persistence,
    ...(lead.context === undefined ? {} : { context: lead.context }),
  });
  return [changed, digger];
}

function check(name: AgentRunInvariant, h: History, budget?: Budget) {
  const inv = agentRunInvariants({
    recording,
    agents: agentsWith(budget),
    quietFrom: 100_000,
    finishWithinMs: 50_000,
  }).find((i: Invariant) => i.name === name);
  if (inv === undefined) throw new Error(`no invariant ${name}`);
  return inv.check(h);
}

/** The root's recorded events, in order. */
function leadEvents(): RunEvent[] {
  return (recording.runs[0]?.events ?? []).map((e) => e.event);
}

/** `events` as the root's journal, the whole recorded sub-run's beside it. */
function journalWith(events: readonly RunEvent[]): JournalEvent[] {
  const sub = recordedJournal(recording).filter((e) => e.persistenceId !== LEAD);
  return [
    ...events.map((event, i) => ({
      persistenceId: LEAD,
      seq: i + 1,
      event: event as unknown as JsonValue,
    })),
    ...sub,
  ];
}

/** `events` as the root's journal, every event written at `WRITTEN`, with `entries` beside. */
function written(events: readonly RunEvent[], entries: readonly HistoryEntry[] = []): History {
  const journal = journalWith(events);
  return history([...allAppended(journal, WRITTEN), ...entries], journal);
}

/** The recorded root's events, with the first compaction moved to just after `index`. */
function compactionMovedTo(index: number): RunEvent[] {
  const events = leadEvents();
  const at = events.findIndex((e) => e.type === 'transcriptCompacted');
  const [compacted] = events.splice(at, 1) as [RunEvent];
  events.splice(index + 1, 0, compacted);
  return events;
}

/** The recorded root's first compaction, changed by `change`. */
function firstCompactionAs(
  change: (e: Extract<RunEvent, { type: 'transcriptCompacted' }>) => RunEvent,
): RunEvent[] {
  let done = false;
  return leadEvents().map((e) => {
    if (done || e.type !== 'transcriptCompacted') return e;
    done = true;
    return change(e);
  });
}

describe('compactsCleanly, on the journal', () => {
  it('passes the recorded tree', () => {
    expect(check('compactsCleanly', written(leadEvents()))).toEqual([]);
  });

  it('fails a compaction with its tool round open, when it was written', () => {
    // runStarted, step 1's response, and the summary before its two results.
    const events = compactionMovedTo(1);
    const journal = journalWith(events);
    const entries = journal.map((e) =>
      appended(e.persistenceId === LEAD && e.seq === 3 ? 700 : WRITTEN, e.persistenceId, e.seq),
    );
    expect(check('compactsCleanly', history(entries, journal))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 2 with a tool round open`,
        time: 700,
      },
      // The results then came after the summary, so the next one replaced one more turn.
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 3, replacing 3 turns of 4`,
        time: WRITTEN,
      },
    ]);
  });

  it('fails a compaction before a step that isn’t next, or replacing another count of turns', () => {
    const at = (step: number) => firstCompactionAs((e) => ({ ...e, step }));
    expect(check('compactsCleanly', written(at(3)))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 3, when its next step was 2`,
        time: WRITTEN,
      },
    ]);
    const replacing = (replaced: number) => firstCompactionAs((e) => ({ ...e, replaced }));
    for (const replaced of [2, 4]) {
      expect(check('compactsCleanly', written(replacing(replaced)))).toEqual([
        {
          invariant: 'compactsCleanly',
          message: `run ${ROOT} compacted before step 2, replacing ${String(replaced)} turns of 3`,
          time: WRITTEN,
        },
      ]);
    }
  });

  it('fails a compaction after the run finished', () => {
    const events = leadEvents();
    const compacted = events.find((e) => e.type === 'transcriptCompacted') as RunEvent;
    const after = [...events, { ...compacted, step: 6 } as RunEvent];
    expect(check('compactsCleanly', written(after))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 6 after it had finished`,
        time: WRITTEN,
      },
    ]);
  });

  it('fails a compaction with a paused response to resume', () => {
    const events = leadEvents().slice(0, 1);
    const paused = { ...say('', { usage: { inputTokens: 3_000, outputTokens: 0 } }) };
    const compacted = leadEvents().find((e) => e.type === 'transcriptCompacted') as RunEvent;
    events.push({ type: 'modelResponded', step: 1, response: { ...paused, stop: 'paused' } }, {
      ...compacted,
      step: 2,
      replaced: 2,
    } as RunEvent);
    expect(check('compactsCleanly', written(events))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 2 with a paused response to resume`,
        time: WRITTEN,
      },
    ]);
  });

  it('fails one with a paused response however long its transcript', () => {
    // Step 1's response and results, then step 2's response paused: four turns.
    const events = leadEvents().slice(0, 4);
    const paused = say('', { usage: { inputTokens: 3_000, outputTokens: 0 } });
    const compacted = leadEvents().find((e) => e.type === 'transcriptCompacted') as RunEvent;
    events.push({ type: 'modelResponded', step: 2, response: { ...paused, stop: 'paused' } }, {
      ...compacted,
      step: 3,
      replaced: 4,
    } as RunEvent);
    expect(check('compactsCleanly', written(events))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 3 with a paused response to resume`,
        time: WRITTEN,
      },
    ]);
  });

  it('leaves a journal the fold refuses to journalFolds', () => {
    const events = [...leadEvents(), { type: 'unknownEvent' } as unknown as RunEvent];
    const compactedTwice = firstCompactionAs((e) => ({ ...e, replaced: 9 }));
    expect(check('compactsCleanly', written(events))).toEqual([]);
    // The fold's refusal stops the reading, after what it found before.
    expect(
      check('compactsCleanly', written([...compactedTwice, events.at(-1) as RunEvent])),
    ).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} compacted before step 2, replacing 9 turns of 3`,
        time: WRITTEN,
      },
    ]);
  });
});

describe('compactionProblem', () => {
  /** The state the recorded root folds to just before, and after, its first compaction. */
  function around(): { before: RunState; after: RunState; event: RunEvent } {
    let state = initialState;
    for (const event of leadEvents()) {
      const next = onEvent(state, event);
      if (event.type === 'transcriptCompacted') return { before: state, after: next, event };
      state = next;
    }
    throw new Error('the recording never compacted');
  }

  it('passes a compaction that folded as it says', () => {
    const { before, after, event } = around();
    if (event.type !== 'transcriptCompacted') return;
    expect(compactionProblem(before, after, event)).toBeUndefined();
  });

  it('fails one whose transcript doesn’t start again from the summary, by its text or length', () => {
    const { before, after, event } = around();
    if (event.type !== 'transcriptCompacted') return;
    const wrong = `compacted before step 2, and its transcript doesn't start again from the summary`;
    const other = { ...after, transcript: [summaryTurn(after.input, 'another summary')] };
    expect(compactionProblem(before, other, event)).toBe(wrong);
    const longer = { ...after, transcript: [...after.transcript, ...after.transcript] };
    expect(compactionProblem(before, longer, event)).toBe(wrong);
    expect(compactionProblem(before, { ...after, transcript: [] }, event)).toBe(wrong);
  });
});

describe('compactsCleanly, on the calls', () => {
  /** The summary before step 2, asked at `time` on `node`. */
  const asked = (time: number, step = 2, runId = ROOT, node = 'node-1') =>
    note(time, 'modelCall', { runId, step, compacting: true }, node);
  /** The recorded root's events, the nth written at `times[n]`, or at `late` past the list. */
  const timed = (times: readonly number[], late: number, entries: readonly HistoryEntry[]) => {
    const journal = journalWith(leadEvents());
    const writes = journal.map((e) =>
      appended(
        e.persistenceId === LEAD ? (times[e.seq - 1] ?? late) : WRITTEN,
        e.persistenceId,
        e.seq,
      ),
    );
    return history([...writes, ...entries], journal);
  };
  // runStarted, step 1's response, its two results, then the summary before step 2.
  const TIMES = [0, 100, 200, 300, 500];

  it('passes a summary asked once the round is closed, until it’s written', () => {
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(300)]))).toEqual([]);
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(499)]))).toEqual([]);
  });

  it('fails a summary asked with the round open, judging by what was written by then', () => {
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(299)]))).toEqual([
      {
        invariant: 'compactsCleanly',
        message: `run ${ROOT} asked for the summary before step 2 at 299 ms, with a tool round open`,
        time: 299,
        nodes: ['node-1'],
      },
    ]);
  });

  it('fails a summary asked again once it was written, in its ms or after', () => {
    const again = (time: number) => ({
      invariant: 'compactsCleanly',
      message: `run ${ROOT} asked for the summary before step 2 at ${String(time)} ms, after it was written at 500 ms`,
      time,
      nodes: ['node-1'],
    });
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(500)]))).toEqual([again(500)]);
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(600)]))).toEqual([again(600)]);
  });

  it('judges a summary by its own step’s compaction, not an earlier one', () => {
    // The summary before step 3, asked once the one before step 2 was written.
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(600, 3)]))).toEqual([]);
  });

  it('expects a summary asked again by a node that woke from a pause after its run moved', () => {
    const woke = [
      ...faultSpan(0, 600, 2_000, { at: 600, pause: 'node-1', ms: 1_400 }),
      spawned(1_000, 'node-2', 0, runPath(ROOT, 'lead')),
    ];
    const [violation] = check('compactsCleanly', timed(TIMES, 9_000, [asked(2_500), ...woke]));
    expect(violation).toEqual({
      invariant: 'compactsCleanly',
      message: `run ${ROOT} asked for the summary before step 2 at 2500 ms, after it was written at 500 ms`,
      time: 2_500,
      nodes: ['node-1'],
      expected: `node-1 woke from a pause after run ${ROOT} had moved, and called the model before the journal fenced it (Troupe's 0029)`,
    });
  });

  it('only judges summaries of runs in the journal, and not step calls', () => {
    const step = note(250, 'modelCall', { runId: ROOT, step: 2 });
    expect(check('compactsCleanly', timed(TIMES, 9_000, [step]))).toEqual([]);
    expect(check('compactsCleanly', timed(TIMES, 9_000, [asked(250, 2, 'other')]))).toEqual([]);
  });

  it('stops reading at an event the fold refuses', () => {
    const journal = journalWith([
      ...leadEvents().slice(0, 2),
      { type: 'unknownEvent' } as unknown as RunEvent,
    ]);
    const h = history([...allAppended(journal, 100), asked(300)], journal);
    expect(check('compactsCleanly', h)).toEqual([]);
  });
});

describe('what compaction changes in the other invariants', () => {
  it('noRepeatedCalls leaves a summary to compactsCleanly', () => {
    // The summary before step 3 is asked after step 2's response, as it should be.
    const h = written(leadEvents(), [
      note(WRITTEN + 10, 'modelCall', { runId: ROOT, step: 2, compacting: true }),
    ]);
    expect(check('noRepeatedCalls', h)).toEqual([]);
    const stepCall = note(WRITTEN + 10, 'modelCall', { runId: ROOT, step: 2 });
    expect(check('noRepeatedCalls', written(leadEvents(), [stepCall]))).toEqual([
      {
        invariant: 'noRepeatedCalls',
        message: `run ${ROOT} called the model for step 2 at 1010 ms, after its response was written at 1000 ms`,
        time: WRITTEN + 10,
        nodes: ['node-1'],
      },
    ]);
  });

  it('endsAsRecorded expects a root whose summary’s attempts ran out under faults', () => {
    const events = leadEvents().slice(0, 4);
    const text = 'The compaction before step 2 failed 3 times. The last error: Overloaded';
    events.push({ type: 'runFinished', outcome: 'failed', text });
    const [violation] = check('endsAsRecorded', written(events));
    expect(violation?.expected).toBe(
      `a summary's attempts ran out in run ${ROOT}, under the plan's faults`,
    );
    const outright = 'The compaction before step 2 failed: Bad request';
    const [refused] = check(
      'endsAsRecorded',
      written([
        ...events.slice(0, 4),
        {
          type: 'runFinished',
          outcome: 'failed',
          text: outright,
        },
      ]),
    );
    expect(refused?.expected).toBeUndefined();
    const endedWith = (ending: string) =>
      check(
        'endsAsRecorded',
        written([...events.slice(0, 4), { type: 'runFinished', outcome: 'failed', text: ending }]),
      )[0]?.expected;
    expect(
      endedWith('The compaction before step 12 failed 10 times. The last error: Overloaded'),
    ).toBe(`a summary's attempts ran out in run ${ROOT}, under the plan's faults`);
    // Only a run's own summary: one quoted after other text isn't.
    expect(endedWith(`Gave up. ${text}`)).toBeUndefined();
    expect(endedWith('The model call failed 3 times. The last error: Overloaded')).toBe(
      `a model call's attempts ran out in run ${ROOT}, under the plan's faults`,
    );
  });

  it('budgetsHold allows a summary to be the call that went past the tokens', () => {
    const events = leadEvents();
    const used = (e: RunEvent) =>
      e.type === 'modelResponded' || e.type === 'transcriptCompacted'
        ? e.response.usage.inputTokens + e.response.usage.outputTokens
        : 0;
    const root = events.reduce((n, e) => n + used(e), 0);
    const sub = (recording.runs[1]?.events ?? []).reduce((n, e) => n + used(e.event), 0);
    // Make the first summary the largest call, so the slack is its size.
    const big = 5_000;
    const summary = firstCompactionAs((e) => ({
      ...e,
      response: { ...e.response, usage: { inputTokens: big, outputTokens: 0 } },
    }));
    const first = events.find((e) => e.type === 'transcriptCompacted');
    const total = root - (first === undefined ? 0 : used(first)) + big + sub;
    expect(check('budgetsHold', written(summary), { maxTokens: total - big })).toEqual([]);
    expect(check('budgetsHold', written(summary), { maxTokens: total - big - 1 })).toEqual([
      {
        invariant: 'budgetsHold',
        message: `run ${ROOT} used ${String(total)} tokens, more than a step past its budget of ${String(total - big - 1)}`,
        time: WRITTEN,
      },
    ]);
  });
});
