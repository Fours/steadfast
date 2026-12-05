// A recorded run tree rehearsed on a cluster (decision 0023). Hosts `node-1` and on each rebuild
// the tree's agents, as one node does, and host the root agent's runs with `shardRuns`. A spare
// waits for a plan to join it. A client, the dispatcher, hosts nothing: it starts copies of the
// recorded tree through the handle, spread over the recorded tree's length, decides their
// approvals as recorded, and notes each copy it starts and each report it hears, for the
// invariants. Every message a run gets crosses Troupe's sharding, as it would on real nodes.

import {
  scenario,
  type FaultOptions,
  type Invariant,
  type Scenario,
  type SetupContext,
} from '@kylewillett/troupe/rehearsal';
import type { Agent } from '../agent.js';
import { RunConflictError } from '../cluster/follow.js';
import { shardRuns, type ShardedRuns } from '../cluster/shard-runs.js';
import type { Plant } from '../internal/plants.js';
import { clusterInvariants, CONFLICTED, DISPATCHED, REPORTED } from './cluster-invariants.js';
import { agentRunInvariants } from './invariants.js';
import {
  rebuildTree,
  recordedDecision,
  recordedStart,
  type RecordedWorld,
} from './rehearsal-world.js';
import { VERSION } from '../version.js';

/** The client that starts the runs and decides their approvals. */
export const DISPATCHER = 'dispatcher';
/** How long each run's handoff waits for its calls in flight: `shardRuns`'s default. */
export const HANDOFF_MS = 30_000;
/** How long the dispatcher waits to send again what got no answer. */
const RESEND_MS = 1_000;
/** How often the dispatcher decides again the approvals of a copy it hasn't heard report. */
const UNHEARD_RETRY_MS = 10_000;

/** What {@link clusterScenario} is made from, checked by `rehearseRun`. */
export interface ClusterScenarioOptions {
  readonly world: RecordedWorld;
  /** Every agent in the tree, as it's rehearsed. */
  readonly agents: readonly Agent[];
  readonly nodes: number;
  readonly runs: number;
  /** How long after the first copy starts the last one does, in ms. */
  readonly spreadMs: number;
  readonly quietFrom: number;
  readonly finishWithinMs: number;
  readonly faults: FaultOptions;
  readonly plant: Plant | undefined;
}

/** The ids of the copies of the recorded root a cluster rehearses, in the order they start. */
export function copyIds(rootId: string, runs: number): string[] {
  return Array.from({ length: runs }, (_, i) => `${rootId}-${String(i + 1)}`);
}

/** A scenario of `nodes` hosts, a spare and the dispatcher, with every invariant for a cluster. */
export function clusterScenario(options: ClusterScenarioOptions): Scenario {
  const { world, agents, nodes, runs, quietFrom, finishWithinMs, faults, plant } = options;
  const hosts = Array.from({ length: nodes }, (_, i) => `node-${String(i + 1)}`);
  const roots = copyIds(world.recording.root.runId, runs);
  const runInvariants = agentRunInvariants({
    recording: world.recording,
    agents,
    quietFrom,
    finishWithinMs,
    roots,
  });
  return scenario({
    nodes: hosts,
    // A line is promised within one Steadfast version, so it carries this one (decision 0028).
    version: VERSION,
    spares: [`node-${String(nodes + 1)}`],
    clients: [DISPATCHER],
    durationMs: quietFrom + finishWithinMs,
    quietMs: finishWithinMs,
    setup: (ctx) => {
      const { root } = rebuildTree(ctx, world, plant);
      const sharded = shardRuns(ctx.cluster, root, { host: !ctx.client, handoffMs: HANDOFF_MS });
      if (ctx.client) {
        // A span past the faults, any copy still going has had time to ask for its approvals.
        dispatch(ctx, sharded, world, roots, options.spreadMs, quietFrom + options.spreadMs);
      }
      return undefined;
    },
    faults,
    invariants: [
      ...runInvariants,
      ...clusterInvariants({
        root: world.root,
        agents,
        quietFrom,
        finishWithinMs,
        handoffMs: HANDOFF_MS,
        journalFolds: runInvariants.find((i) => i.name === 'journalFolds') as Invariant,
      }),
    ],
  });
}

/**
 * The dispatcher: starts each copy at its time, follows it, and decides each of its waits as the
 * recording did. A `start` nobody answered in time is made again, which is safe (decision 0020).
 */
function dispatch(
  ctx: SetupContext,
  sharded: ShardedRuns,
  world: RecordedWorld,
  roots: readonly string[],
  spreadMs: number,
  lostFrom: number,
): void {
  const { scheduler, note } = ctx;
  const clock = () => scheduler.now();
  const { input, limits } = recordedStart(world);
  const scheduled = new Set<string>();
  /** Copies whose handle has heard their report: nothing sent to them matters any more. */
  const reported = new Set<string>();

  /**
   * Decides a call as the recording did, once, after the recorded wait from `requestedAt`. A
   * decision sent without hearing of its request, `unheard`, is forgotten if the call wasn't
   * waiting, so it's decided again when its request is heard of.
   */
  const decide = (runId: string, callId: string, requestedAt: number, unheard = false): void => {
    const key = `${runId} ${callId}`;
    const decision = recordedDecision(world, world.recordedIdOf(runId), callId);
    if (scheduled.has(key) || decision === undefined) return;
    scheduled.add(key);
    const root = runId.split('/')[0] ?? runId;
    const send = (): void => {
      if (reported.has(root)) return;
      const again = (): void => {
        scheduler.setTimer(send, RESEND_MS);
      };
      sharded
        .decide({
          runId,
          callId,
          approved: decision.approved,
          by: decision.by,
          ...(decision.note === undefined ? {} : { note: decision.note }),
        })
        .then((reply) => {
          // Decided, or past deciding. A sub-run that isn't running yet is asked again.
          if (!reply.ok && reply.reason === 'unknownRun') again();
          if (unheard && !reply.ok && reply.reason === 'notWaiting') scheduled.delete(key);
        }, again);
    };
    scheduler.setTimer(send, Math.max(0, requestedAt + decision.waitMs - clock()));
  };

  /**
   * Decides each of a copy's recorded approvals it hasn't heard the request for, until the copy
   * reports. Progress is told at most once, so a partition can lose the `approvalRequested` that
   * would have decided one, and the run would wait for good, as it would for a person who never
   * looked (decision 0034).
   */
  const unheard = recordedApprovals(world);
  const decideUnheard = (root: string): void => {
    if (reported.has(root)) return;
    for (const { below, callId } of unheard) decide(`${root}${below}`, callId, -Infinity, true);
    scheduler.setTimer(() => {
      decideUnheard(root);
    }, UNHEARD_RETRY_MS);
  };
  if (unheard.length > 0) {
    scheduler.setTimer(
      () => {
        for (const root of roots) decideUnheard(root);
      },
      Math.max(0, lostFrom - clock()),
    );
  }

  const begin = (runId: string): void => {
    const handle = sharded.start(runId, {
      input,
      ...(limits === undefined ? {} : { limits }),
      onProgress: (p) => {
        if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
          decide(p.event.runId, p.event.callId, p.event.requestedAt);
        }
      },
    });
    handle.done.then(
      (report) => {
        if (reported.has(runId)) return;
        reported.add(runId);
        note(REPORTED, { runId, outcome: report.outcome, text: report.text });
      },
      (error: unknown) => {
        if (error instanceof RunConflictError) note(CONFLICTED, { runId });
        // Nobody answered the start in time: the run may never have heard of it.
        else
          scheduler.setTimer(() => {
            begin(runId);
          }, RESEND_MS);
      },
    );
  };

  // Each copy's time is from the run's start, so a dispatcher the cluster downed and restarted
  // starts again at once the copies already due, which follows them, since `start` is idempotent.
  for (const [i, runId] of roots.entries()) {
    const at = Math.floor((i * spreadMs) / roots.length);
    scheduler.setTimer(
      () => {
        note(DISPATCHED, { runId });
        begin(runId);
      },
      Math.max(0, at - clock()),
    );
  }
}

/**
 * Every call the recording decided, by where its run sits under the root, `''` for the root's own,
 * so a copy's are the copy's id followed by it.
 */
function recordedApprovals(
  world: RecordedWorld,
): readonly { readonly below: string; readonly callId: string }[] {
  const rootId = world.recording.root.runId;
  return [...world.folds].flatMap(([runId, { timeline }]) =>
    timeline.steps.flatMap((step) =>
      step.tools
        .filter((t) => recordedDecision(world, runId, t.callId) !== undefined)
        .map((t) => ({ below: runId.slice(rootId.length), callId: t.callId })),
    ),
  );
}
