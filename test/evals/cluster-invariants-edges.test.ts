// Milestone 6, T4: the invariants for runs on a cluster, and the readings of a history they rest on,
// at their edges (decision 0029). cluster-invariants.test.ts edits real rehearsals on three nodes,
// which never put a respawn exactly at a bound, a fault exactly at a stop, or a call on a node's
// earlier incarnation. Mutation testing found each of these untested. Each test checks the whole
// violation, and builds its invariants inside it, never at module level.

import type { Fault, History, HistoryEntry, Invariant } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import {
  clusterInvariants,
  CONFLICTED,
  DISPATCHED,
  REPORTED,
  type ClusterInvariant,
} from '../../src/evals/cluster-invariants.ts';
import {
  entityInstances,
  faultSpans,
  largestDrift,
  pastTheMargin,
} from '../../src/evals/history.ts';
import type { JsonValue } from '@kylewillett/troupe';
import type { Agent } from '../../src/index.ts';
import {
  allAppended,
  appended,
  event,
  fault,
  faultSpan,
  history,
  note,
  recordedJournal,
  runPath,
  spawned,
  start,
  stop,
  stopped,
} from './hand-made.ts';
import { loadCase } from './rehearsal-helpers.ts';

const recording = loadCase('4211-approved');
const ROOT = 'incident-4211';
const TRIAGE = `run-triage-${ROOT}`;
const QUIET_FROM = 100_000;
const WITHIN = 50_000;
const HANDOFF_MS = 2_000;

const finished = recording.runs[0]?.events.at(-1)?.event;
if (finished?.type !== 'runFinished') throw new Error('the recording’s root never finished');
const TEXT = finished.text;

function check(name: ClusterInvariant, h: History, journalFolds: Invariant['check'] = () => []) {
  const agents = caseAgents();
  const inv = clusterInvariants({
    root: agents[0] as Agent,
    agents,
    quietFrom: QUIET_FROM,
    finishWithinMs: WITHIN,
    handoffMs: HANDOFF_MS,
    journalFolds: { name: 'journalFolds', check: journalFolds },
  }).find((i) => i.name === name);
  if (inv === undefined) throw new Error(`no invariant ${name}`);
  return inv.check(h);
}

const journal = recordedJournal(recording);
const live = (node: string, inc: number, from: number, id = ROOT, type = 'triage') =>
  spawned(from, node, inc, runPath(id, type));

describe('reportsReach', () => {
  const bound = QUIET_FROM + WITHIN;
  const dispatched = (time: number) => note(time, DISPATCHED, { runId: ROOT });
  const reported = (time: number, outcome = 'completed', text = TEXT) =>
    note(time, REPORTED, { runId: ROOT, outcome, text });
  const reach = (entries: readonly HistoryEntry[], untilMs?: number) =>
    check(
      'reportsReach',
      history([...allAppended(journal, 500), ...entries], journal, {
        ...(untilMs === undefined ? {} : { run: { untilMs } }),
        end: untilMs ?? 160_000,
      }),
    );

  it('counts a run started again by a restarted dispatcher once, from its first start', () => {
    expect(reach([dispatched(1_000), dispatched(9_000)])).toEqual([
      {
        invariant: 'reportsReach',
        message: `run ${ROOT} was started at 1000 ms, and its report never reached its handle`,
        time: 160_000,
      },
    ]);
  });

  it('judges a run cut short at its bound or after it', () => {
    expect(reach([dispatched(1_000)], bound - 1)).toEqual([]);
    expect(reach([dispatched(1_000)], bound)).toHaveLength(1);
    expect(reach([dispatched(1_000)], bound + 1)).toHaveLength(1);
  });

  it('takes the first report a handle heard', () => {
    expect(reach([dispatched(1_000), reported(2_000), reported(3_000, 'failed')])).toEqual([]);
  });

  it('fails a report with the journal’s outcome and other text, or no ending in the journal', () => {
    expect(reach([dispatched(1_000), reported(2_000, 'completed', 'Other')])).toEqual([
      {
        invariant: 'reportsReach',
        message: `run ${ROOT} reported completed, and its journal says it ended completed`,
        time: 2_000,
      },
    ]);
    const unfinished = journal.filter((e) => !(e.persistenceId === TRIAGE && e.seq === 14));
    const h = history([dispatched(1_000), reported(2_000)], unfinished, { end: 160_000 });
    expect(check('reportsReach', h)).toEqual([
      {
        invariant: 'reportsReach',
        message: `run ${ROOT} reported completed, and its journal holds no ending`,
        time: 2_000,
      },
    ]);
  });

  it('fails a start that found the run started with another input', () => {
    const [v] = reach([dispatched(1_000), note(1_500, CONFLICTED, { runId: ROOT })]);
    expect(v?.time).toBe(1_000);
  });
});

describe('failoverWithin', () => {
  // A lease's ttl and a renewal, 1,300 ms, and 2 s of slack: 3,300 ms after the kill at 40 s.
  const KILL = 40_000;
  const BY = 43_300;
  const kill = faultSpan(0, KILL, KILL + 3_000, {
    at: KILL,
    kill: 'node-2',
    restartAfterMs: 3_000,
  });
  const killed = [live('node-2', 0, 1_000), stop(KILL, 'node-2', 0, 'killed')];
  const VIOLATION = {
    invariant: 'failoverWithin',
    message: `run ${ROOT}, on node-2 when it was killed at 40000 ms, wasn't running anywhere else by 43300 ms`,
    time: KILL,
    until: BY,
    nodes: ['node-2'],
  };
  const failover = (entries: readonly HistoryEntry[], end = 100_000) =>
    check('failoverWithin', history([...kill, ...entries], [], { end }));

  it('fails a run that wasn’t running anywhere else by the bound, a ms late or never', () => {
    expect(failover(killed)).toEqual([VIOLATION]);
    expect(failover([...killed, live('node-3', 0, BY + 1)])).toEqual([VIOLATION]);
  });

  it('passes a run running elsewhere from the kill to the bound, on another node or a restart', () => {
    expect(failover([...killed, live('node-3', 0, KILL)])).toEqual([]);
    expect(failover([...killed, live('node-3', 0, BY)])).toEqual([]);
    expect(failover([...killed, live('node-2', 1, BY)])).toEqual([]);
  });

  it('doesn’t count an instance from before the kill, or the killed one itself', () => {
    expect(failover([...killed, live('node-3', 0, KILL - 1)])).toEqual([VIOLATION]);
    // Spawned in the very ms of the kill, and killed with it.
    const atKill = [live('node-2', 0, KILL), stop(KILL, 'node-2', 0, 'killed')];
    expect(failover(atKill)).toEqual([VIOLATION]);
  });

  it('judges only the root agent’s runs, and only kills whose bound is inside the run', () => {
    const other = [live('node-2', 0, 1_000, ROOT, 'other'), stop(KILL, 'node-2', 0, 'killed')];
    expect(failover(other)).toEqual([]);
    expect(failover(killed, BY)).toEqual([VIOLATION]);
    expect(failover(killed, BY - 1)).toEqual([]);
  });

  it('skips a kill with another of Rehearsal’s faults near it, but not one of the scenario’s own', () => {
    const near = (from: number, to: number, f: Fault) =>
      failover([...killed, ...faultSpan(1, from, to, f)]);
    const pause = (at: number, ms: number): Fault => ({ at, pause: 'node-1', ms });
    // Beginning at the bound, or ending a bound before the kill: near.
    expect(near(BY, BY + 500, pause(BY, 500))).toEqual([]);
    expect(near(30_000, KILL - 3_300, pause(30_000, 6_700))).toEqual([]);
    // Ending a ms before that: not near.
    expect(near(30_000, KILL - 3_301, pause(30_000, 6_699))).toEqual([VIOLATION]);
    const own: Fault = { at: KILL, own: 'slowTool', node: 'node-1', ms: 1_000 };
    expect(near(KILL, KILL + 1_000, own)).toEqual([VIOLATION]);
  });
});

describe('drainsCleanly', () => {
  // node-2 begins to leave at 40 s and exits at 40.5 s, inside the 2 s handoff.
  const L = 40_000;
  const S = 40_500;
  const leave = faultSpan(0, L, L + 5_000, { at: L, leave: 'node-2', rejoinAfterMs: 5_000 });
  const exited = stop(S, 'node-2', 0, 'exited');
  const call = (time: number, node = 'node-2', inc = 0, runId = ROOT, step = 3) =>
    note(time, 'modelCall', { runId, step }, node, inc);
  /** Step 3's response, and every event after it, written after the exit. */
  const writes = (respondedAt = S + 200) =>
    journal.map((e) =>
      appended(
        e.persistenceId === TRIAGE && e.seq >= 6 ? respondedAt : 500,
        e.persistenceId,
        e.seq,
      ),
    );
  const base = [...leave, live('node-2', 0, 1_000), exited, call(L + 10), call(S + 100, 'node-3')];
  const drain = (entries: readonly HistoryEntry[], respondedAt?: number, events = journal) =>
    check('drainsCleanly', history([...writes(respondedAt), ...entries], events, { end: 60_000 }));
  const AGAIN = {
    invariant: 'drainsCleanly',
    message: `the model call for step 3 of run ${ROOT}, under way on node-2 as it left at 40000 ms, was cut off and made again at 40600 ms on node-3`,
    time: S,
    nodes: ['node-2'],
  };

  it('fails a call cut off and made again, once however often it was noted', () => {
    expect(drain(base)).toEqual([AGAIN]);
    expect(drain([...base, call(L + 20)])).toEqual([AGAIN]);
    // A sub-run's call, for a step it has no response to, whose tree's root was on the node.
    const sub = [...leave, live('node-2', 0, 1_000), exited];
    const [v] = drain([
      ...sub,
      call(L + 10, 'node-2', 0, `${ROOT}/2.0`, 4),
      call(S + 100, 'node-3', 0, `${ROOT}/2.0`, 4),
    ]);
    expect(v?.message).toContain(`step 4 of run ${ROOT}/2.0`);
  });

  it('passes a call whose result was written by the exit, at it exactly, and not one after', () => {
    expect(drain(base, S - 100)).toEqual([]);
    expect(drain(base, S)).toEqual([]);
    expect(drain(base, S + 1)).toEqual([AGAIN]);
  });

  it('passes a tool call whose result was written by the exit, or finished elsewhere afterwards', () => {
    const toolCall = (time: number, node: string) =>
      note(
        time,
        'toolCall',
        { runId: ROOT, callId: 'toolu_03', tool: 'query_metrics', key: 'k' },
        node,
      );
    const tools = [...leave, live('node-2', 0, 1_000), exited, toolCall(L + 10, 'node-2')];
    // query_metrics' result is seq 8, written at S - 100 by `writes`' first argument.
    expect(drain([...tools, toolCall(S + 100, 'node-3')], S - 100)).toEqual([]);
    // Finished after the exit, not made again: fine, unless the result says it was interrupted.
    expect(drain(tools)).toEqual([]);
    const failedWith = (result: object) =>
      journal.map((e) =>
        e.persistenceId === TRIAGE && e.seq === 8
          ? { ...e, event: { ...(e.event as object), result } as JsonValue }
          : e,
      );
    expect(drain(tools, undefined, failedWith({ ok: false, error: 'x' }))).toEqual([]);
    expect(
      drain(tools, undefined, failedWith({ ok: false, error: 'x', interrupted: true })),
    ).toEqual([
      {
        invariant: 'drainsCleanly',
        message: `query_metrics's call toolu_03 of run ${ROOT}, under way on node-2 as it left at 40000 ms, was cut off and reported interrupted`,
        time: S,
        nodes: ['node-2'],
      },
    ]);
  });

  it('tells a summary from its step’s call, and judges it by its own write', () => {
    const summary = (time: number, node = 'node-2') =>
      note(time, 'modelCall', { runId: ROOT, step: 3, compacting: true }, node);
    const leaving = [...leave, live('node-2', 0, 1_000), exited, summary(L + 10)];
    // The summary under way as the node left, then step 3's own call on another: not a repeat.
    expect(drain([...leaving, call(S + 100, 'node-3')], S - 100)).toEqual([]);
    // The summary asked again on another node, with no summary written by the exit.
    const again = {
      invariant: 'drainsCleanly',
      message: `the summary before step 3 of run ${ROOT}, under way on node-2 as it left at 40000 ms, was cut off and made again at 40600 ms on node-3`,
      time: S,
      nodes: ['node-2'],
    };
    expect(drain([...leaving, summary(S + 100, 'node-3')], S - 100)).toEqual([again]);
    // Its summary written by the exit, at it exactly, or after.
    const compacted = (at: number) => {
      const seq = journal.filter((e) => e.persistenceId === TRIAGE).length + 1;
      const event = { type: 'transcriptCompacted', step: 3 } as unknown as JsonValue;
      const events = [...journal, { persistenceId: TRIAGE, seq, event }];
      return check(
        'drainsCleanly',
        history(
          [...writes(S - 100), appended(at, TRIAGE, seq), ...leaving, summary(S + 100, 'node-3')],
          events,
          { end: 60_000 },
        ),
      );
    };
    expect(compacted(S)).toEqual([]);
    expect(compacted(S + 1)).toEqual([again]);
  });

  it('passes a cut call that was neither made again nor reported interrupted', () => {
    expect(drain([...leave, live('node-2', 0, 1_000), exited, call(L + 10)])).toEqual([]);
  });

  it('judges calls on the leaving incarnation up to its exit, made again after it', () => {
    // A call in the very ms of the exit is judged, and isn't its own repeat.
    expect(drain([...leave, live('node-2', 0, 1_000), exited, call(S)])).toEqual([]);
    const [atExit] = drain([
      ...leave,
      live('node-2', 0, 1_000),
      exited,
      call(S),
      call(S + 100, 'node-3'),
    ]);
    expect(atExit?.message).toContain('made again at 40600 ms on node-3');
    // Calls on another node, or on the node's earlier incarnation, aren't the drain's.
    const elsewhere = [
      ...leave,
      live('node-2', 0, 1_000),
      exited,
      call(L + 10, 'node-3'),
      call(S + 100, 'node-3'),
    ];
    expect(drain(elsewhere)).toEqual([]);
    const restarted = [
      ...leave,
      call(500, 'node-2', 0),
      stop(600, 'node-2', 0, 'killed'),
      live('node-2', 1, 1_000),
      stop(S, 'node-2', 1, 'exited'),
      call(S + 100, 'node-3'),
    ];
    expect(drain(restarted)).toEqual([]);
  });

  it('finds the leaving node’s own exit, at or after the leave', () => {
    const otherStop = stop(L + 100, 'node-3', 0, 'killed');
    expect(drain([...base, otherStop])).toEqual([AGAIN]);
    // An earlier incarnation's stop doesn't count, and an exit in the very ms of the leave does.
    const earlier = [
      ...leave,
      stop(500, 'node-2', 0, 'killed'),
      live('node-2', 1, 1_000),
      stop(S, 'node-2', 1, 'exited'),
      call(L + 10, 'node-2', 1),
      call(S + 100, 'node-3'),
    ];
    expect(drain(earlier)).toEqual([AGAIN]);
    const atLeave = [
      ...leave,
      live('node-2', 0, 1_000),
      stop(L, 'node-2', 0, 'exited'),
      call(L - 10),
      call(L + 100, 'node-3'),
    ];
    const [v] = drain(atLeave);
    expect(v?.time).toBe(L);
  });

  it('doesn’t judge a node killed as it drained, or a drain that ran to its bound', () => {
    const killedNode = [
      ...leave,
      live('node-2', 0, 1_000),
      stop(S, 'node-2', 0, 'killed'),
      call(L + 10),
      call(S + 100, 'node-3'),
    ];
    expect(drain(killedNode)).toEqual([]);
    const bound = L + HANDOFF_MS;
    const toBound = [
      ...leave,
      live('node-2', 0, 1_000),
      stop(bound, 'node-2', 0, 'exited'),
      call(L + 10),
      call(bound + 100, 'node-3'),
    ];
    // Its response written after the exit, so only the bound excuses it.
    expect(drain(toBound, bound + 200)).toEqual([]);
  });

  it('judges only runs that were on the node as it began to leave', () => {
    const on = (from: number, to: number, type = 'triage') => [
      ...leave,
      spawned(from, 'node-2', 0, runPath(ROOT, type)),
      stopped(to, 'node-2', 0, runPath(ROOT, type)),
      exited,
      call(L - 50),
      call(S + 100, 'node-3'),
    ];
    // Live as it began to leave: stopped in the very ms of the leave, or spawned in it.
    expect(drain(on(1_000, L))).toEqual([AGAIN]);
    expect(drain(on(L, S))).toEqual([AGAIN]);
    expect(drain(on(1_000, L - 1))).toEqual([]);
    expect(drain(on(L + 5, S))).toEqual([]);
    expect(drain(on(1_000, S, 'other'))).toEqual([]);
  });

  describe('a fault that disturbs the drain', () => {
    const during = (f: Fault, from = L + 100, to = L + 200) =>
      drain([...base, ...faultSpan(1, from, to, f)]);

    it('excuses a disk fault anywhere, and a cut, pause or kill of the node itself', () => {
      expect(during({ at: L, disk: 'hang', ms: 100 })).toEqual([]);
      expect(during({ at: L, cut: 'node-2', ms: 100 })).toEqual([]);
      expect(during({ at: L, pause: 'node-2', ms: 100 })).toEqual([]);
      expect(during({ at: L, kill: 'node-2', restartAfterMs: 100 })).toEqual([]);
    });

    it('excuses one from the exit’s very ms, or ending in the leave’s, and none outside them', () => {
      expect(during({ at: S, pause: 'node-2', ms: 100 }, S, S + 100)).toEqual([]);
      expect(during({ at: L - 100, pause: 'node-2', ms: 100 }, L - 100, L)).toEqual([]);
      expect(during({ at: S + 1, pause: 'node-2', ms: 100 }, S + 1, S + 101)).toEqual([AGAIN]);
      expect(during({ at: L - 101, pause: 'node-2', ms: 100 }, L - 101, L - 1)).toEqual([AGAIN]);
    });

    it('doesn’t excuse one on another node, a partition, or a drift of the node', () => {
      expect(during({ at: L, cut: 'node-3', ms: 100 })).toEqual([AGAIN]);
      expect(during({ at: L, pause: 'node-3', ms: 100 })).toEqual([AGAIN]);
      expect(during({ at: L, kill: 'node-3', restartAfterMs: 100 })).toEqual([AGAIN]);
      expect(during({ at: L, partition: [['node-1'], ['node-3']], ms: 100 })).toEqual([AGAIN]);
      expect(during({ at: L, drift: 'node-2', ppm: 100, ms: 100 })).toEqual([AGAIN]);
    });
  });
});

describe('the readings of a history', () => {
  const path = runPath(ROOT);

  it('read an entity only from a path that is one, from its start', () => {
    const h = history([spawned(1, 'node-1', 0, `/user${path}`), spawned(2, 'node-1', 0, path)]);
    expect(entityInstances(h).map((i) => i.from)).toEqual([2]);
  });

  it('end the instances of a node incarnation that stopped, and only those', () => {
    const h = history([
      spawned(1, 'node-1', 0, path),
      spawned(2, 'node-2', 0, path),
      stop(5, 'node-1', 0),
    ]);
    expect(entityInstances(h).map((i) => [i.node, i.to])).toEqual([
      ['node-1', 5],
      ['node-2', Infinity],
    ]);
  });

  it('end an instance whose node lost its shard’s lease, matched by node, incarnation, shard and type', () => {
    const lost = (reason: string, shard = 3, entityType = 'run-triage', type = 'shardReleased') =>
      event(5, 'node-1', 0, { type, shard, entityType, reason });
    const ended = (e: HistoryEntry) =>
      entityInstances(
        history([
          spawned(1, 'node-1', 0, path),
          spawned(1, 'node-2', 0, path),
          spawned(1, 'node-1', 0, runPath('other', 'triage', 4)),
          spawned(1, 'node-1', 0, runPath('x', 'analyst')),
          e,
        ]),
      ).map((i) => i.to);
    expect(ended(lost('leaseLost'))).toEqual([5, Infinity, Infinity, Infinity]);
    expect(ended(lost('handedOff'))).toEqual([Infinity, Infinity, Infinity, Infinity]);
    expect(ended(lost('leaseLost', 3, 'run-triage', 'shardAcquired'))).toEqual([
      Infinity,
      Infinity,
      Infinity,
      Infinity,
    ]);
  });

  it('read a fault whose beginning is missing as no span, rather than throw', () => {
    const f: Fault = { at: 0, pause: 'node-1', ms: 5 };
    expect(faultSpans(history([fault(5, 0, 'end', f)]))).toEqual([]);
  });

  it('read the largest drift from a node’s start or a drift fault, whichever way it went', () => {
    expect(largestDrift(history([start(0, 'node-1', 0, -300)]))).toBe(300);
    const drift = fault(5, 0, 'begin', { at: 5, drift: 'node-2', ppm: -500, ms: 10 });
    expect(largestDrift(history([start(0, 'node-1', 0, 100), drift]))).toBe(500);
  });

  describe('past the lease’s margin', () => {
    // A 2 s lease with a 100 ms margin: 50,000 ppm drifts 100 ms over one lease.
    const leases = { ttlMs: 2_000, renewMs: 300, marginMs: 100 };
    const past = (entries: readonly HistoryEntry[], plan: readonly Fault[] = []) =>
      pastTheMargin(history(entries, [], { run: { leases, plan } }));
    const jump = (at: number, by: number): Fault => ({ at, jump: by });

    it('is never true of a history with no run entry', () => {
      expect(pastTheMargin([{ kind: 'journal', time: 0, events: [] }])).toBe(false);
    });

    it('counts a node’s drift over one lease, from its start or the plan, past the margin only', () => {
      expect(past([start(0, 'node-1', 0, 50_000)])).toBe(false);
      expect(past([start(0, 'node-1', 0, 50_001)])).toBe(true);
      expect(past([], [{ at: 0, drift: 'node-1', ppm: -50_001, ms: 10 }])).toBe(true);
    });

    it('adds up the database’s jumps within one lease, wherever they are in the plan', () => {
      expect(past([], [jump(10, 60), jump(2_009, 41)])).toBe(true);
      expect(past([], [jump(10, 60), jump(2_010, 41)])).toBe(false);
      expect(past([], [jump(10, 60), jump(3_000, 41)])).toBe(false);
      expect(past([], [{ at: 0, kill: 'node-1', restartAfterMs: 5 }, jump(5, 101)])).toBe(true);
      // Out of time order in the plan, two jumps 2,490 ms apart are still in two leases.
      expect(past([], [jump(2_500, 60), jump(10, 41)])).toBe(false);
    });
  });
});
