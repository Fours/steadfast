// Milestone 5, T5: each invariant for a cluster (decision 0023) fails on a hand-made history that
// breaks it. Each history starts as a clean rehearsal on three nodes, with a kill or a leave where
// the invariant needs one, which passes them all, and is then edited to break one thing.

import type {
  History,
  HistoryEntry,
  Invariant,
  JournalEntry,
  JournalEvent,
  RunEntry,
} from '@kylewillett/troupe/rehearsal';
import { beforeAll, describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import { clusterInvariants } from '../../src/evals/cluster-invariants.ts';
import { entityInstances } from '../../src/evals/history.ts';
import { agentRunInvariants } from '../../src/evals/invariants.ts';
import { copyIds, HANDOFF_MS } from '../../src/evals/rehearse-cluster.ts';
import type { RunEvent } from '../../src/index.ts';
import { clusterCase } from './cluster-helpers.ts';
import { loadCase, writtenAt } from './rehearsal-helpers.ts';

type Entry = HistoryEntry & Record<string, unknown>;

const recording = loadCase('4211-approved');
const KILL_AT = 40_000;
const LEAVE_AT = 40_000;

let clean: History;
let killed: History;
let left: History;
beforeAll(async () => {
  const s = clusterCase('4211-approved');
  clean = (await s.run({ seed: 1, plan: [] })).history;
  killed = (
    await s.run({ seed: 1, plan: [{ at: KILL_AT, kill: 'node-2', restartAfterMs: 3_000 }] })
  ).history;
  left = (await s.run({ seed: 1, plan: [{ at: LEAVE_AT, leave: 'node-2', rejoinAfterMs: 5_000 }] }))
    .history;
}, 60_000);

/** Every invariant, as the cluster's scenario builds them, with `handoffMs` changed if given. */
function invariants(history: History, handoffMs = HANDOFF_MS): Invariant[] {
  const run = history[0] as RunEntry;
  const agents = caseAgents();
  const options = {
    quietFrom: run.quietFrom,
    finishWithinMs: run.durationMs - run.quietFrom,
  };
  const runInvariants = agentRunInvariants({
    recording,
    agents,
    ...options,
    roots: copyIds(recording.root.runId, 30),
  });
  const journalFolds = runInvariants.find((i) => i.name === 'journalFolds') as Invariant;
  return [
    ...runInvariants,
    ...clusterInvariants({ root: agents[0] as never, agents, handoffMs, journalFolds, ...options }),
  ];
}

function check(name: string, history: History, handoffMs?: number) {
  const inv = invariants(history, handoffMs).find((i) => i.name === name);
  if (inv === undefined) throw new Error(`no invariant ${name}`);
  return inv.check(history);
}

/** A copy of `history` to edit. */
function edit(
  history: History,
  change: (entries: Entry[], journal: JournalEvent[]) => void,
): History {
  const entries = structuredClone(history) as Entry[];
  const last = entries.at(-1) as unknown as JournalEntry;
  const journal = [...last.events];
  change(entries, journal);
  entries[entries.length - 1] = { ...last, events: journal };
  return entries;
}

/** Puts `entry` in time order. */
function insert(entries: Entry[], entry: Record<string, unknown>): void {
  const time = entry.time as number;
  const at = entries.findIndex((e, i) => i > 0 && e.kind !== 'journal' && e.time > time);
  entries.splice(at === -1 ? entries.length - 1 : at, 0, entry as Entry);
}

/** The path of the actor an entry says was spawned, if it's that. */
function spawned(e: HistoryEntry): string | undefined {
  if (e.kind !== 'event' || e.event.type !== 'spawned') return undefined;
  return typeof e.event.path === 'string' ? e.event.path : undefined;
}

/** Removes every spawn of run `id` after `t`. */
function neverRespawned(entries: Entry[], id: string, t: number): void {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as Entry;
    if (e.time > t && spawned(e)?.endsWith(`/${id}`) === true) entries.splice(i, 1);
  }
}

function note(time: number, node: string, inc: number, name: string, data: object): Entry {
  return { kind: 'note', time, node, inc, name, data } as unknown as Entry;
}

describe('every invariant', () => {
  it('holds on the clean, killed and left histories these tests edit', () => {
    for (const history of [clean, killed, left]) {
      for (const inv of invariants(history)) expect(inv.check(history), inv.name).toEqual([]);
    }
  });
});

describe('oneLiveInstance', () => {
  /** The clean history, with run 1 spawned again on a node it isn't on, while it's live. */
  function twice(history: History): History {
    return edit(history, (entries) => {
      const first = entries.find((e) => /\/incident-4211-1$/.test(spawned(e) ?? ''));
      if (first?.kind !== 'event') throw new Error('run 1 was never spawned');
      const other = first.node === 'node-1' ? 'node-2' : 'node-1';
      insert(entries, { ...first, node: other, inc: 0, time: first.time + 1 });
    });
  }

  it('fails when a run is live on two nodes at once', () => {
    const found = check('oneLiveInstance', twice(clean));
    expect(found[0]?.message).toMatch(/incident-4211-1 ran on node-\d#\d+ and node-\d#\d+/);
    expect(found[0]?.expected).toBeUndefined();
  });

  it('expects it past the lease’s margin, if the journal held, and not if it didn’t', () => {
    const jumped = edit(twice(clean), (entries) => {
      const run = entries[0] as unknown as RunEntry;
      entries[0] = { ...run, plan: [{ at: 1_000, jump: 5_000 }] };
    });
    expect(check('oneLiveInstance', jumped)[0]?.expected).toMatch(/past the lease's margin/);
    const broken = edit(jumped, (_entries, journal) => {
      const i = journal.findIndex((e) => e.persistenceId === 'run-triage-incident-4211-1');
      journal.splice(i + 1, 1);
    });
    expect(check('oneLiveInstance', broken)[0]?.expected).toBeUndefined();
  });
});

describe('reportsReach', () => {
  const RUN = 'incident-4211-5';
  const reported = (e: Entry): boolean =>
    e.kind === 'note' && e.name === 'reported' && (e.data as { runId: string }).runId === RUN;

  it('fails when a run’s report never reached its handle', () => {
    const lost = edit(clean, (entries) => {
      entries.splice(entries.findIndex(reported), 1);
    });
    expect(check('reportsReach', lost)[0]?.message).toMatch(
      /run incident-4211-5 was started at \d+ ms, and its report never reached its handle/,
    );
  });

  it('fails when the report isn’t what the journal holds', () => {
    const wrong = edit(clean, (entries) => {
      const i = entries.findIndex(reported);
      const n = entries[i];
      if (n?.kind !== 'note') throw new Error(`run ${RUN} never reported`);
      const data = n.data as Record<string, string>;
      entries[i] = { ...n, data: { ...data, outcome: 'failed' } };
    });
    expect(check('reportsReach', wrong)[0]?.message).toMatch(
      /reported failed, and its journal says it ended completed/,
    );
  });

  it('fails when a start found the run started with another input', () => {
    const conflicted = edit(clean, (entries) => {
      insert(entries, note(1_000, 'dispatcher', 0, 'conflicted', { runId: RUN }));
    });
    expect(check('reportsReach', conflicted)[0]?.message).toMatch(/with another input/);
  });

  it('can’t judge a run cut short before its bound', () => {
    const cut = edit(clean, (entries) => {
      entries.splice(entries.findIndex(reported), 1);
      const run = entries[0] as unknown as RunEntry;
      entries[0] = { ...run, untilMs: run.quietFrom };
    });
    expect(check('reportsReach', cut)).toEqual([]);
  });
});

describe('failoverWithin', () => {
  /** A run that was on node-2 when it was killed, and unfinished. */
  function onKilled(): string {
    const run = entityInstances(killed).find(
      (i) => i.node === 'node-2' && i.from <= KILL_AT && i.to >= KILL_AT,
    );
    if (run === undefined) throw new Error('no run on node-2 at the kill');
    return run.id;
  }

  it('fails when a killed node’s run isn’t running anywhere else within the bound', () => {
    const id = onKilled();
    const stranded = edit(killed, (entries) => {
      neverRespawned(entries, id, KILL_AT);
    });
    expect(check('failoverWithin', stranded)[0]?.message).toMatch(
      new RegExp(
        `run ${id}, on node-2 when it was killed at 40,?000 ms, wasn't running anywhere else by`,
      ),
    );
  });

  it('doesn’t judge a kill with another of Rehearsal’s faults near it', () => {
    const id = onKilled();
    const stranded = edit(killed, (entries) => {
      neverRespawned(entries, id, KILL_AT);
      const fault = { at: KILL_AT + 1_000, pause: 'node-3', ms: 1_000 };
      insert(entries, { kind: 'fault', time: KILL_AT + 1_000, index: 9, phase: 'begin', fault });
      insert(entries, { kind: 'fault', time: KILL_AT + 2_000, index: 9, phase: 'end', fault });
    });
    expect(check('failoverWithin', stranded)).toEqual([]);
  });
});

describe('drainsCleanly', () => {
  /** When node-2's first incarnation exited, and a run whose tree was live there as it left. */
  function leaving(): { stop: number; runId: string } {
    const stop = left.find((e) => e.kind === 'stop' && e.node === 'node-2');
    const run = entityInstances(left).find(
      (i) => i.node === 'node-2' && i.inc === 0 && i.from <= LEAVE_AT && i.to >= LEAVE_AT,
    );
    if (stop === undefined || run === undefined) throw new Error('no run on node-2 as it left');
    return { stop: stop.time, runId: run.id };
  }

  /** A model call for a step nobody answered, cut off on node-2 and made again on node-3. */
  function cutOff(history: History): History {
    const { stop, runId } = leaving();
    return edit(history, (entries) => {
      insert(entries, note(LEAVE_AT - 10, 'node-2', 0, 'modelCall', { runId, step: 99 }));
      insert(entries, note(stop + 100, 'node-3', 0, 'modelCall', { runId, step: 99 }));
    });
  }

  it('fails when a call a leaving node had under way is made again elsewhere', () => {
    const { runId } = leaving();
    expect(check('drainsCleanly', cutOff(left))[0]?.message).toMatch(
      new RegExp(
        `the model call for step 99 of run ${runId}, under way on node-2 as it left at 40,?000 ms, was cut off and made again at`,
      ),
    );
  });

  it('fails when a tool call a leaving node had under way is reported interrupted', () => {
    const { runId } = leaving();
    const interrupted = edit(left, (entries, journal) => {
      insert(
        entries,
        note(LEAVE_AT - 10, 'node-2', 0, 'toolCall', {
          runId,
          callId: 'toolu_x',
          tool: 'query_metrics',
          key: `${runId}:9:toolu_x`,
        }),
      );
      const stream = `run-triage-${runId}`;
      const seq =
        Math.max(...journal.filter((e) => e.persistenceId === stream).map((e) => e.seq)) + 1;
      const event: RunEvent = {
        type: 'toolFinished',
        step: 9,
        callId: 'toolu_x',
        result: { ok: false, error: 'interrupted', interrupted: true },
      };
      journal.push({ persistenceId: stream, seq, event, tags: [] } as unknown as JournalEvent);
    });
    expect(check('drainsCleanly', interrupted)[0]?.message).toMatch(
      /query_metrics's call toolu_x of run .*, was cut off and reported interrupted/,
    );
  });

  it('doesn’t judge a run that had stopped on the node before it left, as on a lost lease', () => {
    // Seed 164 of the denied case: node-1 lost its leases in a disk hang, which stopped its runs
    // and their calls, and left gracefully 1.7 s later.
    const { stop } = leaving();
    const elsewhere = entityInstances(left).find(
      (i) => i.node !== 'node-2' && i.from <= LEAVE_AT && i.to >= LEAVE_AT,
    );
    if (elsewhere === undefined) throw new Error('no run elsewhere as node-2 left');
    const runId = elsewhere.id;
    const stopped = edit(left, (entries) => {
      insert(entries, note(LEAVE_AT - 10, 'node-2', 0, 'modelCall', { runId, step: 99 }));
      insert(entries, note(stop + 100, 'node-3', 0, 'modelCall', { runId, step: 99 }));
    });
    expect(check('drainsCleanly', stopped)).toEqual([]);
  });

  it('excuses a drain that ran to its bound, and one a disk fault disturbed', () => {
    expect(check('drainsCleanly', cutOff(left), 1)).toEqual([]);
    const disturbed = edit(cutOff(left), (entries) => {
      const fault = { at: LEAVE_AT, disk: 'hang', node: 'node-2', ms: 500 };
      insert(entries, { kind: 'fault', time: LEAVE_AT, index: 9, phase: 'begin', fault });
      insert(entries, { kind: 'fault', time: LEAVE_AT + 500, index: 9, phase: 'end', fault });
    });
    expect(check('drainsCleanly', disturbed)).toEqual([]);
  });
});

describe('journalFolds on a cluster', () => {
  it('fails on a run that starts again', () => {
    const again = edit(clean, (_entries, journal) => {
      const stream = 'run-triage-incident-4211-3';
      const first = journal.find((e) => e.persistenceId === stream && e.seq === 1) as JournalEvent;
      const seq =
        Math.max(...journal.filter((e) => e.persistenceId === stream).map((e) => e.seq)) + 1;
      journal.push({ ...first, seq });
    });
    expect(check('journalFolds', again)[0]?.message).toMatch(
      /run-triage-incident-4211-3: starts again at event \d+/,
    );
  });
});

describe('noRepeatedCalls on a cluster', () => {
  /** A repeat of run 1's first model call, from a node it isn't on, after its response. */
  function repeated(paused: boolean): History {
    const run = entityInstances(clean).find((i) => i.id === 'incident-4211-1');
    if (run === undefined) throw new Error('run 1 never ran');
    const other = run.node === 'node-1' ? 'node-2' : 'node-1';
    const at = writtenAt(clean, 'run-triage-incident-4211-1', 2) + 50;
    return edit(clean, (entries) => {
      if (paused) {
        const fault = { at: at - 20_000, pause: other, ms: 19_000 };
        insert(entries, { kind: 'fault', time: at - 20_000, index: 9, phase: 'begin', fault });
        insert(entries, { kind: 'fault', time: at - 1_000, index: 9, phase: 'end', fault });
      }
      insert(entries, note(at, other, 0, 'modelCall', { runId: 'incident-4211-1', step: 1 }));
    });
  }

  it('expects a repeated call from a node that woke from a pause after its run had moved', () => {
    const [found] = check('noRepeatedCalls', repeated(true));
    expect(found?.message).toMatch(/run incident-4211-1 called the model for step 1/);
    expect(found?.expected).toMatch(/woke from a pause after run incident-4211-1 had moved/);
  });

  it('fails on one from a node that wasn’t paused', () => {
    const [found] = check('noRepeatedCalls', repeated(false));
    expect(found?.message).toMatch(/run incident-4211-1 called the model for step 1/);
    expect(found?.expected).toBeUndefined();
  });
});
