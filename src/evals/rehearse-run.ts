// Fault injection on Rehearsal (decision 0017). A recorded run tree is rehearsed on one simulated
// node: its agents are rebuilt on each incarnation, on the simulated database and the node's own
// clock, with every model replaced by a replay model paced as the recording was. Rehearsal draws
// kills, pauses, slow and failing journals and drifting clocks into each seed's plan, and
// Steadfast's own faults on models and tools beside them (Troupe's 0049), so a failure shrinks to
// the fault that caused it and one line replays it. What happened outside the journal, each model
// call and each tool's effect, is noted in the history for the invariants to read.

import {
  scenario,
  type FaultKind,
  type OwnFaultOptions,
  type Scenario,
  type SetupContext,
} from '@kylewillett/troupe/rehearsal';
import { isAgent, type Agent } from '../agent.js';
import type { Plant } from '../internal/plants.js';
import { ACTOR_NAME } from '../run/sub-run.js';
import { readRun, type RunTimeline } from '../read-run.js';
import { startRun, type RunHandle } from '../start-run.js';
import type { ReplayAssumption } from './compare.js';
import { foldRecording, recordedAgents } from './fold-recording.js';
import { agentRunInvariants } from './invariants.js';
import type { Recording } from './recording.js';
import { clusterScenario } from './rehearse-cluster.js';
import {
  rebuildTree,
  recordedDecision,
  recordedStart,
  type RecordedWorld,
} from './rehearsal-world.js';
import { endingOf, type RecordedRunFold } from './replay-model.js';
import { VERSION } from '../version.js';

export { LEFT, MODEL_CALL, TOOL_CALL, TOOL_EFFECT } from './rehearsal-world.js';

/**
 * Steadfast's own kinds of fault, on a run's models and tools, which Rehearsal draws into each
 * seed's plan beside its own. Each lasts a window of simulated time, and every call that starts in
 * the window has it. A minor version can add kinds, so a `switch` over one needs a `default`
 * (decision 0028).
 */
export type StepFault =
  /** The model answers 429, with a `retry-after` drawn from 500 to 5,000 ms. */
  | 'rateLimited'
  /** The model answers 529: the provider is overloaded. */
  | 'overloaded'
  /** The model call hangs until its client's timeout, drawn from 5 to 30 s, and fails. */
  | 'modelHang'
  /** The model streams part of its answer, then the stream is cut off. */
  | 'streamCut'
  /** The model refuses the request outright, which ends the run. Only with `unsurvivable`. */
  | 'modelError'
  /** A tool throws `RetryableToolError` before it does anything. */
  | 'toolError'
  /** A tool hangs past its `timeoutMs`. */
  | 'toolHang'
  /**
   * A tool does what it does, then crashes before it returns. Only on idempotent tools, unless
   * `unsurvivable` is set, since a tool that isn't safe to repeat reports the crash to the model.
   */
  | 'toolCrash';

/**
 * Every {@link StepFault}, in the order a scenario declares them. A minor version can add kinds
 * (decision 0028).
 */
export const STEP_FAULTS: readonly StepFault[] = Object.freeze([
  'rateLimited',
  'overloaded',
  'modelHang',
  'streamCut',
  'modelError',
  'toolError',
  'toolHang',
  'toolCrash',
]);

/** Which faults each seed's plan draws, and how often. */
export interface RehearsalFaults {
  /**
   * Rehearsal's kills, pauses and graceful leaves of the nodes, and on a cluster, a spare node
   * joining. Default true.
   */
  readonly nodes?: boolean;
  /** Rehearsal's slow, hung, failing and lost journal calls, and the node cut off from them. Default true. */
  readonly disks?: boolean;
  /** Rehearsal's clock drift and jumps. Default true. */
  readonly clocks?: boolean;
  /**
   * Rehearsal's network faults, in its contract mode: partitions, resets, delay and reordering
   * across connections. Only on a cluster, where it's the default.
   */
  readonly network?: boolean;
  /** Only these of Rehearsal's kinds, in place of the four groups above. */
  readonly only?: readonly FaultKind[];
  /**
   * Steadfast's own kinds: all of those a run is meant to survive, none, or a list. Default true.
   * A list may name `modelError` only with `unsurvivable`.
   */
  readonly steps?: boolean | readonly StepFault[];
  /**
   * Draws faults a run isn't meant to survive too: `modelError`, and `toolCrash` on tools that
   * aren't idempotent. Default false: only survivable faults (decision 0017).
   */
  readonly unsurvivable?: boolean;
  /** As Rehearsal's: how many faults start a minute, on average. Default 6. */
  readonly perMinute?: number;
  /** As Rehearsal's: how many faults can be under way at once. Default 2. */
  readonly concurrent?: number;
  /** As Rehearsal's: the range each fault's length is drawn from, in ms. Default `[1_000, 8_000]`. */
  readonly lastingMs?: readonly [number, number];
}

/** What {@link rehearseRun} takes. */
export interface RehearseRunOptions {
  /** The run tree to rehearse, as `record` made it. Its root must have finished. */
  readonly recording: Recording;
  /**
   * The agents, as they are now: `agents[0]` is the root's, and the agents it delegates to are
   * found through its delegations, as `replay` finds them. They're rebuilt on each node
   * incarnation, with their models replaced, and their tools really run.
   */
  readonly agents: readonly Agent[];
  /** As `replay`'s: parts of a request that may differ from the recorded one. Default none. */
  readonly assume?: readonly ReplayAssumption[];
  /** Which faults each seed draws. Default every survivable kind. */
  readonly faults?: RehearsalFaults;
  /**
   * How long after the faults end every run must have finished, in ms of simulation time: the
   * run's quiet tail. Default the recorded tree's length plus a minute.
   */
  readonly finishWithinMs?: number;
  /**
   * How many nodes host runs, from 1 to 8. One is a single system, with no cluster (decision 0017).
   * More are a Troupe cluster, `node-1` and on, with a spare to join and a client, `dispatcher`,
   * that hosts nothing and starts the runs (decision 0023). Default 1.
   */
  readonly nodes?: number;
  /**
   * On a cluster, how many copies of the recorded tree the dispatcher starts, each with the
   * recorded root's id and `-1`, `-2` and so on after it, spread over the recorded tree's length,
   * and each answered from the recording. Default 30.
   */
  readonly runs?: number;
}

/** What only tests set: a bug to plant in every rebuilt agent's runs. */
export interface RehearseRunInternals {
  readonly plant?: Plant;
}

/** The node every run is on, with `nodes: 1`. */
export const NODE = 'node';

const KEYS = new Set([
  'recording',
  'agents',
  'assume',
  'faults',
  'finishWithinMs',
  'nodes',
  'runs',
]);
const FAULT_KEYS = new Set([
  'nodes',
  'disks',
  'clocks',
  'network',
  'only',
  'steps',
  'unsurvivable',
  'perMinute',
  'concurrent',
  'lastingMs',
]);
const ASSUMPTIONS: ReadonlySet<string> = new Set(['system', 'tools', 'model', 'compaction']);
/** How a sub-run cancelled by its parent's end words it. */
const BY_PARENT = 'Cancelled: The parent run finished:';
/** How long the approvals driver waits to send a decision again that got no answer. */
export const RESEND_MS = 1_000;
/** How long the approvals driver waits for a journal read before it reads again. */
const READ_TIMEOUT_MS = 5_000;
/** Faults land on the recorded run's span and this much past it. */
const FAULTS_PAST_SPAN_MS = 5_000;
/** The quiet tail's length past the recorded span, by default. */
const FINISH_MARGIN_MS = 60_000;
/** The most nodes a cluster can have. */
const MAX_NODES = 8;
/** How many copies of the tree a cluster runs, by default. */
const DEFAULT_RUNS = 30;

/** How each of Steadfast's own kinds is declared to Rehearsal. */
const DECLARED: Readonly<Record<StepFault, OwnFaultOptions>> = {
  rateLimited: { draw: (chance) => ({ retryAfterMs: chance.int(500, 5_000) }) },
  overloaded: {},
  modelHang: { draw: (chance) => ({ timeoutMs: chance.int(5_000, 30_000) }) },
  streamCut: { draw: (chance) => ({ percent: chance.int(10, 90) }) },
  modelError: {},
  toolError: {},
  toolHang: {},
  toolCrash: {},
};

/**
 * Makes a Rehearsal scenario that rehearses `recording`'s run tree under faults drawn from each
 * seed, with the invariants for agent runs (decision 0017): on one node, or with `nodes`, many
 * copies of it on a cluster, with the invariants for a cluster too (decision 0023). Run it with
 * Troupe's `rehearse`, `scenario.run` or `replay`.
 * @throws TypeError at once for a malformed recording, one whose root hasn't finished or that a
 *   person cancelled, agents whose root isn't the recording's, or bad options.
 */
export function rehearseRun(options: RehearseRunOptions): Scenario {
  return rehearseRunWith(options, {});
}

/** {@link rehearseRun}, with what only tests set. */
export function rehearseRunWith(
  options: RehearseRunOptions,
  internals: RehearseRunInternals,
): Scenario {
  const checked = checkOptions(options);
  const { recording, root, assume, faults } = checked;
  const folds = new Map<string, RecordedRunFold>(
    recording.runs.map((r) => [
      r.runId,
      { agent: r.agent, timeline: foldRecording(recording, r.runId) },
    ]),
  );
  checkRecorded(recording, folds);
  const span = spanOf(recording);
  const finishWithinMs = checked.finishWithinMs ?? span + FINISH_MARGIN_MS;
  const originals = treeOf(root);
  if (checked.nodes > 1) {
    return clusterScenario({
      world: {
        recording,
        folds,
        root,
        assume,
        unsurvivable: faults.unsurvivable,
        recordedIdOf: recordedIdOf(recording.root.runId),
      },
      agents: [...originals.values()],
      nodes: checked.nodes,
      runs: checked.runs,
      spreadMs: span,
      // Faults land while the copies run: from the first's start to the last's recorded end.
      quietFrom: 2 * span + FAULTS_PAST_SPAN_MS,
      finishWithinMs,
      faults: faults.rehearsal,
      plant: internals.plant,
    });
  }
  const quietFrom = span + FAULTS_PAST_SPAN_MS;
  const invariants = agentRunInvariants({
    recording,
    agents: [...originals.values()],
    quietFrom,
    finishWithinMs,
  });
  return scenario({
    nodes: [NODE],
    // A line is promised within one Steadfast version, so it carries this one (decision 0028).
    version: VERSION,
    durationMs: quietFrom + finishWithinMs,
    quietMs: finishWithinMs,
    setup: (ctx) => {
      const world = { recording, folds, root, assume, unsurvivable: faults.unsurvivable };
      node(ctx, { ...world, recordedIdOf: (runId) => runId }, internals);
      return undefined;
    },
    faults: faults.rehearsal,
    invariants,
  });
}

interface Checked {
  readonly recording: Recording;
  readonly root: Agent;
  readonly assume: ReadonlySet<ReplayAssumption>;
  readonly faults: {
    readonly rehearsal: NonNullable<Parameters<typeof scenario>[0]['faults']>;
    readonly unsurvivable: boolean;
  };
  readonly finishWithinMs: number | undefined;
  readonly nodes: number;
  readonly runs: number;
}

/**
 * The recorded run a copy's run is a copy of: `incident-4211-7/2.0` is a copy of
 * `incident-4211/2.0`, when the recorded root is `incident-4211`. Any other id is its own.
 */
function recordedIdOf(rootId: string): (runId: string) => string {
  const prefix = `${rootId}-`;
  return (runId) => {
    if (!runId.startsWith(prefix)) return runId;
    const rest = runId.slice(prefix.length);
    const digits = /^\d+/.exec(rest)?.[0];
    if (digits === undefined) return runId;
    const after = rest.slice(digits.length);
    return after === '' || after.startsWith('/') ? `${rootId}${after}` : runId;
  };
}

function checkOptions(options: unknown): Checked {
  const o = checkShape(options);
  const recording = o.recording as Recording;
  // Checks the recording, and refuses a format it doesn't read.
  recordedAgents(recording);
  const root = checkAgents(o.agents, recording);
  const assume = checkAssume(o.assume);
  const finishWithinMs = checkFinishWithin(o.finishWithinMs);
  const { nodes, runs } = checkCluster(o, recording);
  return {
    recording,
    root,
    assume: new Set((assume ?? []) as ReplayAssumption[]),
    faults: checkFaults(o.faults, nodes),
    finishWithinMs,
    nodes,
    runs,
  };
}

/** The options as an object of known keys. */
function checkShape(options: unknown): Partial<Record<string, unknown>> {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('rehearseRun: options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`rehearseRun: unknown option "${key}"`);
  }
  return options;
}

/** The root agent: `agents[0]`, which must be the recorded root's agent. */
function checkAgents(agents: unknown, recording: Recording): Agent {
  if (!Array.isArray(agents) || agents.length === 0 || !agents.every(isAgent)) {
    throw new TypeError('rehearseRun: agents must be a non-empty array of agents made by agent()');
  }
  const root = agents[0] as Agent;
  if (root.name !== recording.root.agent) {
    throw new TypeError(
      `rehearseRun: the recording's root is a run of "${recording.root.agent}", and agents[0] is "${root.name}"`,
    );
  }
  return root;
}

/** `assume`, if given, as a list of what a replay may assume. */
function checkAssume(assume: unknown): unknown {
  if (
    assume !== undefined &&
    (!Array.isArray(assume) || !assume.every((a) => ASSUMPTIONS.has(a as string)))
  ) {
    throw new TypeError(
      "rehearseRun: assume must be an array of 'system', 'tools', 'model' and 'compaction'",
    );
  }
  return assume;
}

/** `finishWithinMs`, if given, as a positive integer. */
function checkFinishWithin(finishWithinMs: unknown): number | undefined {
  if (
    finishWithinMs !== undefined &&
    !(typeof finishWithinMs === 'number' && Number.isInteger(finishWithinMs) && finishWithinMs > 0)
  ) {
    throw new TypeError('rehearseRun: finishWithinMs must be a positive integer of ms');
  }
  return finishWithinMs;
}

/** How many nodes, and how many copies of the run a seed starts on them. */
function checkCluster(
  o: Partial<Record<string, unknown>>,
  recording: Recording,
): { readonly nodes: number; readonly runs: number } {
  const nodes = o.nodes ?? 1;
  if (!(typeof nodes === 'number' && Number.isInteger(nodes) && nodes >= 1 && nodes <= MAX_NODES)) {
    throw new TypeError(`rehearseRun: nodes must be a whole number from 1 to ${String(MAX_NODES)}`);
  }
  const runs = o.runs ?? (nodes > 1 ? DEFAULT_RUNS : 1);
  if (o.runs !== undefined && nodes === 1) {
    throw new TypeError('rehearseRun: runs needs a cluster: set nodes to 2 or more');
  }
  if (!(typeof runs === 'number' && Number.isInteger(runs) && runs >= 1)) {
    throw new TypeError('rehearseRun: runs must be a positive whole number');
  }
  // Each copy's id must be an entity id, which the recorded root's id and a suffix must fit.
  if (nodes > 1 && !ACTOR_NAME.test(`${recording.root.runId}-${String(runs)}`)) {
    throw new TypeError(
      `rehearseRun: on a cluster, the recorded root's id "${recording.root.runId}" with "-${String(runs)}" after it must be an actor name, as an entity id is`,
    );
  }
  return { nodes, runs };
}

function checkFaults(faults: unknown, nodes: number): Checked['faults'] {
  if (faults === undefined) return checkFaults({}, nodes);
  if (typeof faults !== 'object' || faults === null) {
    throw new TypeError('rehearseRun: faults must be an object');
  }
  for (const key of Object.keys(faults)) {
    if (!FAULT_KEYS.has(key)) throw new TypeError(`rehearseRun: unknown option "faults.${key}"`);
  }
  const f = faults as RehearsalFaults;
  const unsurvivable = f.unsurvivable ?? false;
  if (typeof unsurvivable !== 'boolean') {
    throw new TypeError('rehearseRun: faults.unsurvivable must be a boolean');
  }
  const kinds = stepKinds(f.steps ?? true, unsurvivable);
  checkFaultGroups(f, nodes);
  return { rehearsal: rehearsalFaults(f, nodes, kinds), unsurvivable };
}

/** The step faults `steps` names: every survivable one for `true`. */
function stepKinds(steps: unknown, unsurvivable: boolean): readonly StepFault[] {
  if (steps === true) return STEP_FAULTS.filter((k) => unsurvivable || k !== 'modelError');
  if (steps === false) return [];
  if (isStepFaults(steps)) {
    if (steps.includes('modelError') && !unsurvivable) {
      throw new TypeError('rehearseRun: faults.steps can name modelError only with unsurvivable');
    }
    return steps;
  }
  throw new TypeError(
    `rehearseRun: faults.steps must be a boolean or a list of ${STEP_FAULTS.join(', ')}`,
  );
}

/** Checks the switches for Rehearsal's groups of faults. */
function checkFaultGroups(f: RehearsalFaults, nodes: number): void {
  for (const group of ['nodes', 'disks', 'clocks', 'network'] as const) {
    if (f[group] !== undefined && typeof f[group] !== 'boolean') {
      throw new TypeError(`rehearseRun: faults.${group} must be a boolean`);
    }
  }
  if (f.network === true && nodes === 1) {
    throw new TypeError('rehearseRun: faults.network needs a cluster: set nodes to 2 or more');
  }
}

/** Rehearsal's fault options, with Steadfast's step faults declared as its own. */
function rehearsalFaults(
  f: RehearsalFaults,
  nodes: number,
  kinds: readonly StepFault[],
): Checked['faults']['rehearsal'] {
  // The rest are Rehearsal's own options, which it checks.
  return {
    ...(f.only === undefined
      ? {
          nodes: f.nodes ?? true,
          disks: f.disks ?? true,
          clocks: f.clocks ?? true,
          // One node has no network to fault, and milestone 4's plans draw none.
          ...(nodes > 1 ? { network: f.network ?? true } : {}),
        }
      : { only: f.only }),
    ...(f.perMinute === undefined ? {} : { perMinute: f.perMinute }),
    ...(f.concurrent === undefined ? {} : { concurrent: f.concurrent }),
    ...(f.lastingMs === undefined ? {} : { lastingMs: f.lastingMs }),
    own: Object.fromEntries(kinds.map((k) => [k, DECLARED[k]])),
  };
}

/** Refuses a recording a rehearsal can't follow: an unfinished root, or a person's cancel. */
function checkRecorded(recording: Recording, folds: ReadonlyMap<string, RecordedRunFold>): void {
  const root = folds.get(recording.root.runId);
  if (root?.timeline.state.phase !== 'finished') {
    throw new TypeError(
      `rehearseRun: the recording's root run ${recording.root.runId} hasn't finished, so it has no end to rehearse to`,
    );
  }
  for (const [runId, { timeline }] of folds) {
    const ending = endingOf(timeline);
    if (ending?.outcome === 'cancelled' && !ending.text.startsWith(BY_PARENT)) {
      throw new TypeError(
        `rehearseRun: run ${runId} was cancelled by a person, which a rehearsal doesn't replay yet`,
      );
    }
  }
}

/** How long the recorded tree ran, in ms: from its first event to its last. */
function spanOf(recording: Recording): number {
  const times = recording.runs.flatMap((r) => r.events.map((e) => e.timestamp));
  return times.length === 0 ? 0 : Math.max(...times) - Math.min(...times);
}

/** Every agent in `root`'s tree, by name. */
function treeOf(root: Agent): ReadonlyMap<string, Agent> {
  const found = new Map<string, Agent>();
  const visit = (a: Agent): void => {
    const seen = found.get(a.name);
    if (seen !== undefined) {
      // Two agents of one name would share every journal stream id.
      if (seen !== a) {
        throw new TypeError(`rehearseRun: two different agents in the tree are named "${a.name}"`);
      }
      return;
    }
    found.set(a.name, a);
    for (const t of a.tools) if (t.delegatesTo !== undefined) visit(t.delegatesTo);
  };
  visit(root);
  return found;
}

/**
 * One node incarnation: the agents rebuilt on its database and clock, and the root run spawned,
 * which recovers from its journal on every incarnation after the first, as a restarted process's
 * would. Its approvals are decided as recorded, by a driver that finds the waits in the journal.
 */
function node(ctx: SetupContext, world: RecordedWorld, internals: RehearseRunInternals): void {
  const { scheduler } = ctx;
  const clock = () => scheduler.now();
  const { root, rebuilt } = rebuildTree(ctx, world, internals.plant);
  const { folds } = world;
  const rootId = world.recording.root.runId;
  const { input, limits } = recordedStart(world);
  const scheduled = new Set<string>();
  /** Decides a waiting call as its recording did: the same way, by the same person, after the same wait. */
  const decide = (runId: string, callId: string, requestedAt: number): void => {
    const key = `${runId} ${callId}`;
    const decision = recordedDecision(world, runId, callId);
    // A timeout is the run's own to decide, and a call nobody decided on is left waiting.
    if (scheduled.has(key) || decision === undefined) return;
    scheduled.add(key);
    const send = (): void => {
      handle
        .decide({
          runId,
          callId,
          approved: decision.approved,
          by: decision.by,
          ...(decision.note === undefined ? {} : { note: decision.note }),
        })
        .then(
          (reply) => {
            // Decided, or past deciding. A sub-run that isn't running yet is asked again.
            if (!reply.ok && reply.reason === 'unknownRun') scheduler.setTimer(send, RESEND_MS);
          },
          // No answer in time, as while the journal hangs: the person clicks again.
          () => {
            scheduler.setTimer(send, RESEND_MS);
          },
        );
    };
    scheduler.setTimer(send, Math.max(0, requestedAt + decision.waitMs - clock()));
  };
  /** After a restart, the waits a run's journal holds are decided from what's left of them. */
  const waiting = (runId: string): void => {
    const of = rebuilt.get(folds.get(runId)?.agent ?? '');
    if (of === undefined) return;
    // A journal that can't be read now is read again soon: one that fails, and one whose reply is
    // lost, since a read from outside an actor has no timeout of its own.
    let retried = false;
    const retry = (): void => {
      if (retried) return;
      retried = true;
      scheduler.setTimer(() => {
        waiting(runId);
      }, RESEND_MS);
    };
    const cancel = scheduler.setTimer(retry, READ_TIMEOUT_MS);
    readRun(of, runId).then((t: RunTimeline) => {
      cancel();
      for (const [callId, a] of Object.entries(t.state.approvals)) {
        if (a.status === 'waiting') decide(runId, callId, a.requestedAt);
      }
    }, retry);
  };
  // Decisions are only ever sent from timers, once startRun has returned the handle.
  const handle: RunHandle = startRun(ctx.system, root, rootId, {
    input,
    ...(limits === undefined ? {} : { limits }),
    onProgress: (p) => {
      if (p.type === 'resumed' && p.seq > 0) waiting(p.runId);
      if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
        decide(p.event.runId, p.event.callId, p.event.requestedAt);
      }
    },
  });
}

function isStepFaults(value: unknown): value is readonly StepFault[] {
  return (
    Array.isArray(value) && value.every((k) => (STEP_FAULTS as readonly unknown[]).includes(k))
  );
}
