// The invariants for runs on a cluster (decision 0023), beside milestone 4's eight, which hold over
// every run on every node. Each is a pure function of the run's history: the entity events Troupe
// publishes, the faults, the journal and its appends, and the notes the dispatcher, the replay
// models and the tool wrappers made.

import {
  invariants as troupe,
  type Invariant,
  type Violation,
} from '@kylewillett/troupe/rehearsal';
import type { Agent } from '../agent.js';
import type { RunEvent } from '../run/types.js';
import {
  endOf,
  entityInstances,
  faultNode,
  faultSpans,
  pastTheMargin,
  runEntry,
  type FaultSpan,
} from './history.js';
import { finishOf, journaledRuns, key, ms, notes, writtenAt } from './invariants.js';

/** The invariants for a cluster's names, in the order they're checked, after milestone 4's. */
export const CLUSTER_INVARIANTS = Object.freeze([
  'oneLiveInstance',
  'reportsReach',
  'failoverWithin',
  'drainsCleanly',
] as const);

/** One of {@link CLUSTER_INVARIANTS}. */
export type ClusterInvariant = (typeof CLUSTER_INVARIANTS)[number];

/** The note the dispatcher makes as it starts a copy of the tree. */
export const DISPATCHED = 'dispatched';
/** The note the dispatcher makes when a copy's handle hears its report. */
export const REPORTED = 'reported';
/** The note the dispatcher makes when a copy's `start` finds it started with another input. */
export const CONFLICTED = 'conflicted';

/** How long past a lease's ttl and one renewal a killed node's runs may take to start elsewhere. */
export const FAILOVER_SLACK_MS = 2_000;

/** What {@link clusterInvariants} builds the invariants from. */
export interface ClusterInvariantsOptions {
  /** The root agent, whose runs are the entities. */
  readonly root: Agent;
  /** Every agent in the tree, as it's rehearsed. */
  readonly agents: readonly Agent[];
  /** When the plan's faults are all over, in ms of simulation time. */
  readonly quietFrom: number;
  /** How long after `quietFrom` every run must have finished, in ms. */
  readonly finishWithinMs: number;
  /** How long a run's handoff waits for its calls in flight, in ms. */
  readonly handoffMs: number;
  /** Milestone 4's `journalFolds`, which says whether the journal held. */
  readonly journalFolds: Invariant;
}

/**
 * The invariants for runs on a cluster (decision 0023), each a `check(history)`.
 * @returns them in {@link CLUSTER_INVARIANTS}'s order.
 */
export function clusterInvariants(options: ClusterInvariantsOptions): Invariant[] {
  const { root, agents, quietFrom, finishWithinMs, handoffMs, journalFolds } = options;
  const type = `run-${root.name}`;
  const one = troupe.oneLiveInstance();

  const oneLiveInstance: Invariant = {
    name: 'oneLiveInstance',
    check(history) {
      const found = one.check(history);
      // Past the lease's margin, two live instances are a limit the lease states, as long as the
      // journal held: its sequence check fenced the stale one (Troupe's 0029).
      if (found.length === 0 || !pastTheMargin(history) || journalFolds.check(history).length > 0) {
        return found;
      }
      return found.map((v) => ({
        ...v,
        expected: "the clocks went past the lease's margin, and the journal held (Troupe's 0029)",
      }));
    },
  };

  const reportsReach: Invariant = {
    name: 'reportsReach',
    check(history) {
      const bound = quietFrom + finishWithinMs;
      const untilMs = runEntry(history)?.untilMs;
      // A run cut short before the bound can't be judged on it.
      if (untilMs !== undefined && untilMs < bound) return [];
      const end = endOf(history);
      const finished = new Map<string, { outcome: string; text: string }>();
      for (const run of journaledRuns(history, [root])) {
        const f = finishOf(run);
        if (f !== undefined) finished.set(run.runId, f);
      }
      const heard = new Map<string, { outcome: string; text: string; time: number }>();
      for (const n of notes(history, REPORTED)) {
        const { runId, outcome, text } = n.data as { runId: string; outcome: string; text: string };
        if (!heard.has(runId)) heard.set(runId, { outcome, text, time: n.time });
      }
      const conflicted = new Set(
        notes(history, CONFLICTED).map((n) => (n.data as { runId: string }).runId),
      );
      // A restarted dispatcher starts its copies again: each counts from when it was first started.
      const seen = new Set<string>();
      const dispatched = notes(history, DISPATCHED).filter((n) => {
        const { runId } = n.data as { runId: string };
        if (seen.has(runId)) return false;
        seen.add(runId);
        return true;
      });
      return dispatched.flatMap((n): Violation[] => {
        const { runId } = n.data as { runId: string };
        const fail = (message: string, time: number): Violation[] => [
          { invariant: 'reportsReach', message: `run ${runId} ${message}`, time },
        ];
        if (conflicted.has(runId)) {
          return fail(
            'was found started with another input than the one it was started with',
            n.time,
          );
        }
        const report = heard.get(runId);
        if (report === undefined) {
          return fail(`was started at ${ms(n.time)}, and its report never reached its handle`, end);
        }
        const journal = finished.get(runId);
        if (journal === undefined) {
          return fail(`reported ${report.outcome}, and its journal holds no ending`, report.time);
        }
        if (journal.outcome !== report.outcome || journal.text !== report.text) {
          return fail(
            `reported ${report.outcome}, and its journal says it ended ${journal.outcome}`,
            report.time,
          );
        }
        return [];
      });
    },
  };

  const failoverWithin: Invariant = {
    name: 'failoverWithin',
    check(history) {
      const run = runEntry(history);
      if (run === undefined) return [];
      const bound = run.leases.ttlMs + run.leases.renewMs + FAILOVER_SLACK_MS;
      const end = endOf(history);
      const faults = faultSpans(history);
      const runs = entityInstances(history).filter((i) => i.type === type);
      const out: Violation[] = [];
      for (const kill of faults) {
        if (!('kill' in kill.fault)) continue;
        const t = kill.from;
        if (t + bound > end) continue;
        // Another of Rehearsal's faults near it, or the cluster settling from one, can stretch a
        // failover by design, as Troupe's own `failoverWithin` allows. Faults on models and tools
        // don't touch the cluster.
        if (
          faults.some(
            (f) => f !== kill && !('own' in f.fault) && f.from <= t + bound && f.to >= t - bound,
          )
        ) {
          continue;
        }
        const killed = kill.fault.kill;
        for (const dead of runs.filter((i) => i.node === killed && i.from <= t && i.to >= t)) {
          const again = runs.some(
            (i) =>
              i.id === dead.id &&
              !(i.node === dead.node && i.inc === dead.inc) &&
              i.from > t - 1 &&
              i.from <= t + bound,
          );
          if (again) continue;
          out.push({
            invariant: 'failoverWithin',
            message: `run ${dead.id}, on ${killed} when it was killed at ${ms(t)}, wasn't running anywhere else by ${ms(t + bound)}`,
            time: t,
            until: t + bound,
            nodes: [killed],
          });
        }
      }
      return out;
    },
  };

  const drainsCleanly: Invariant = {
    name: 'drainsCleanly',
    check(history) {
      const faults = faultSpans(history);
      const written = writtenAt(history);
      const runs = journaledRuns(history, agents);
      const instances = entityInstances(history).filter((i) => i.type === type);
      /** When each step's response and each call's result were written, by run. */
      const results = new Map<string, number>();
      const interrupted = new Set<string>();
      for (const run of runs) {
        for (const e of run.events) {
          const event = e.event as RunEvent;
          const at = written.get(key(run.persistenceId, e.seq));
          if (event.type === 'modelResponded' && at !== undefined) {
            results.set(`${run.runId} step ${String(event.step)}`, at);
          }
          if (event.type === 'toolFinished') {
            if (at !== undefined) results.set(`${run.runId} call ${event.callId}`, at);
            if (!event.result.ok && event.result.interrupted === true) {
              interrupted.add(`${run.runId} call ${event.callId}`);
            }
          }
        }
      }
      const calls = [
        ...notes(history, 'modelCall').map((n) => {
          const d = n.data as { runId: string; step: number };
          return {
            n,
            call: `${d.runId} step ${String(d.step)}`,
            what: `the model call for step ${String(d.step)} of run ${d.runId}`,
          };
        }),
        ...notes(history, 'toolCall').map((n) => {
          const d = n.data as { runId: string; callId: string; tool: string };
          return {
            n,
            call: `${d.runId} call ${d.callId}`,
            what: `${d.tool}'s call ${d.callId} of run ${d.runId}`,
          };
        }),
      ];
      const out: Violation[] = [];
      for (const leave of faults) {
        if (!('leave' in leave.fault)) continue;
        const node = leave.fault.leave;
        const L = leave.from;
        const stop = history.find((e) => e.kind === 'stop' && e.node === node && e.time >= L);
        // Killed while it drained: a kill, which the other invariants judge.
        if (stop?.kind !== 'stop' || stop.why !== 'exited') continue;
        const S = stop.time;
        // A drain that ran to its bound stops what's still going, as a kill would (decision 0022).
        if (S >= L + handoffMs) continue;
        if (faults.some((f) => f !== leave && disturbs(f, node) && f.from <= S && f.to >= L))
          continue;
        /** Whether a run's tree was live on the node as it began to leave, and so drained. */
        const drained = (runId: string): boolean =>
          instances.some(
            (i) =>
              i.id === (runId.split('/')[0] ?? runId) &&
              i.node === node &&
              i.inc === stop.inc &&
              i.from <= L &&
              i.to >= L,
          );
        for (const c of calls) {
          if (c.n.node !== node || c.n.inc !== stop.inc || c.n.time > S) continue;
          // Stopped before the leave, as by a lost lease: not the drain's to keep.
          if (!drained(c.call.split(' ')[0] ?? '')) continue;
          const result = results.get(c.call);
          if (result !== undefined && result <= S) continue;
          const again = calls.find((d) => d.call === c.call && d.n.time > S);
          if (again === undefined && !interrupted.has(c.call)) continue;
          out.push({
            invariant: 'drainsCleanly',
            message:
              again === undefined
                ? `${c.what}, under way on ${node} as it left at ${ms(L)}, was cut off and reported interrupted`
                : `${c.what}, under way on ${node} as it left at ${ms(L)}, was cut off and made again at ${ms(again.n.time)} on ${again.n.node}`,
            time: S,
            nodes: [node],
          });
        }
      }
      return dedupe(out);
    },
  };

  return [oneLiveInstance, reportsReach, failoverWithin, drainsCleanly];
}

/**
 * Whether a fault can cut a drain short by design: the node paused, or killed, or its journal
 * slow, hung, failing or cut off, which can restart a run in the middle of its drain.
 */
function disturbs(f: FaultSpan, node: string): boolean {
  if ('disk' in f.fault) return true;
  if ('cut' in f.fault || 'pause' in f.fault || 'kill' in f.fault)
    return faultNode(f.fault) === node;
  return false;
}

/** One violation per message: a call made again several times is one call cut off. */
function dedupe(found: Violation[]): Violation[] {
  const seen = new Set<string>();
  return found.filter((v) => {
    if (seen.has(v.message)) return false;
    seen.add(v.message);
    return true;
  });
}
