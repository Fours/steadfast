// Runs as sharded entities (decision 0020). Each root run of an agent is an entity on Troupe's
// cluster, named by its run id, so a run started on one node is found from any other, and a run
// on a node that dies is started again on another, from its journal. The entity is the same
// persistent actor `agent.run` defines, so the journal, the fold and every reader of a run don't
// know about nodes.

import type { ActorRef, ActorSystem, Result } from '@kylewillett/troupe';
import type { Cluster, EntityType } from '@kylewillett/troupe/cluster';
import type { PersistentState } from '@kylewillett/troupe/persistence';
import { checkLimits, isAgent, type Agent } from '../agent.js';
import { isPlanted } from '../internal/plants.js';
import { RUN_BACKOFF, runActor } from '../run/actor.js';
import { ACTOR_NAME } from '../run/sub-run.js';
import type {
  CancelReply,
  DecideReply,
  RunLimits,
  RunMsg,
  RunProgress,
  RunReport,
  RunState,
} from '../run/types.js';
import { checkDecision, type Decision } from '../start-run.js';
import { askAgain } from './ask-again.js';
import { follower } from './follow.js';

/** What {@link shardRuns} takes beside the cluster and the agent. */
export interface ShardRunsOptions {
  /** The entity type's name, the same on every node: an actor name. Default `run-<agent name>`. */
  readonly type?: string;
  /**
   * How many shards the runs are spread over. The same on every node, and never changed on a
   * running cluster. Default 64, as Troupe's.
   */
  readonly shardCount?: number;
  /** Whether this node hosts runs, or only routes to them, as a web server might. Default true. */
  readonly host?: boolean;
  /**
   * How long a new run waits for a `start` before it stops itself, in ms, so a run a stray
   * message woke isn't kept for good. Default 60,000.
   */
  readonly idleMs?: number;
  /**
   * How long a handle's watch on a run lasts unless it's renewed, in ms. Handles renew it every
   * third of this, so after a failover, a run's next incarnation hears from them within a third
   * of it. Default 30,000.
   */
  readonly watchMs?: number;
  /**
   * How long `start`, `decide` and `cancel` go on asking a run that doesn't answer, in ms, as a
   * message or its answer can be lost across a kill. A run being handed off answers nothing until
   * it's on its next node, up to `handoffMs` and a margin later, so keep this well above that.
   * Default 60,000.
   */
  readonly timeoutMs?: number;
  /**
   * How long a run whose shard is handed off, by a graceful leave or a rebalance, waits for its
   * model and tool calls in flight to finish before it moves, in ms. It starts nothing new
   * meanwhile. Calls still going then are stopped, and the next node treats them as it treats
   * calls a kill cut off (decision 0022). Default 30,000.
   *
   * Three settings go together. A tool whose `timeoutMs` is above this is cut off by every leave
   * it's running through, and `timeoutMs` here must stay well above this, since a run being handed
   * off answers nothing until it's on its next node. Raise them together.
   *
   * The defaults don't: this is 30,000 and a tool's `timeoutMs` 60,000, so with both left alone a
   * leave stops a call that has run for more than 30 s. For slow tools, set this above theirs.
   */
  readonly handoffMs?: number;
}

/** What {@link ShardedRuns.start} takes. */
export interface ClusterStartOptions {
  /** The run's input, journaled when it starts. */
  readonly input: string;
  /** Limits on top of the agent's budget, as for `agent.run`. */
  readonly limits?: RunLimits;
  /**
   * Called with the progress of the run and every sub-run under it: each event once, in journal
   * order per run, with any the handle missed read from the journal, and streamed text as it
   * comes. An error it throws is logged and ignored.
   */
  readonly onProgress?: (progress: RunProgress) => void;
}

/** What {@link ShardedRuns.follow} takes. */
export interface ClusterFollowOptions {
  /** As {@link ClusterStartOptions.onProgress}. */
  readonly onProgress?: (progress: RunProgress) => void;
}

/** A run on a cluster, followed from this node by {@link ShardedRuns.start} or `follow`. */
export interface ClusterRunHandle {
  /** The root run's id. */
  readonly runId: string;
  /**
   * Settles with the run's first report. It waits through any failover, since the run comes back
   * on another node and the handle's watch finds it. It rejects with a `RunConflictError` when
   * `start` found the run started with another input, with an error when `start` went unanswered
   * for `timeoutMs`, and when this node's system terminates first.
   */
  readonly done: Promise<RunReport>;
  /**
   * Finishes the run with `cancelled`, or with `runId`, only the sub-run it names, as
   * {@link ShardedRuns.cancel} does.
   */
  cancel(reason: string, runId?: string): Promise<void>;
  /** Sends a decision to the run's root, as {@link ShardedRuns.decide} does. */
  decide(decision: Decision): Promise<DecideReply>;
}

/** One agent's runs on a cluster, made by {@link shardRuns}. */
export interface ShardedRuns {
  /** The entity type's name. */
  readonly type: string;
  /**
   * A ref to the root run with this id, wherever it is now. Its first message makes it, and a
   * run with no events waits for a `start` with its input.
   * @throws TypeError unless `runId` is an actor name: 1 to 64 letters, digits, `.`, `_`, `~` or
   * `-`, starting with a letter or digit. A sub-run's id, with its `/`, isn't one: send to its
   * root, which forwards `decide` and `cancel`.
   */
  ref(runId: string): ActorRef<RunMsg>;
  /**
   * Starts the run with this id, or follows it if it has started already with the same input, from
   * this node, wherever the run is. Starting is asked again until the run answers, and is safe to
   * repeat.
   * @throws TypeError at once for a run id that isn't an actor name, or bad options.
   */
  start(runId: string, options: ClusterStartOptions): ClusterRunHandle;
  /**
   * Follows a run started elsewhere, from this node. A run that never starts never reports.
   * @throws TypeError at once for a run id that isn't an actor name, or bad options.
   */
  follow(runId: string, options?: ClusterFollowOptions): ClusterRunHandle;
  /**
   * Sends a decision to the root of the run `decision.runId` is in, which forwards it, and
   * resolves with the reply. Asked again until it's answered, so a decision whose reply was lost
   * is answered `notWaiting` the second time: the first decision is the one that counts.
   * Rejects if nothing answers within `timeoutMs`.
   * @throws TypeError at once for a bad decision, or a root id that isn't an actor name.
   */
  decide(decision: Decision): Promise<DecideReply>;
  /**
   * Finishes a run, or a sub-run, with `cancelled`, through its root, and resolves once the run
   * has journaled it, or answered that it had finished or isn't live. Asked again until it's
   * answered. Rejects if nothing answers within `timeoutMs`.
   * @throws TypeError at once for a `reason` that isn't a string, or a root id that isn't an
   * actor name.
   */
  cancel(runId: string, reason: string): Promise<void>;
}

const KEYS = new Set(['type', 'shardCount', 'host', 'idleMs', 'watchMs', 'timeoutMs', 'handoffMs']);
const START_KEYS = new Set(['input', 'limits', 'onProgress']);
const FOLLOW_KEYS = new Set(['onProgress']);
const DEFAULT_IDLE_MS = 60_000;
const DEFAULT_WATCH_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_HANDOFF_MS = 30_000;
/**
 * How much longer Troupe waits for a run to stop than the run waits for its calls, so the run's
 * own bound fires first, and it has time to close its watchers and stop.
 */
const HANDOFF_MARGIN_MS = 5_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  return value === null ? 'null' : typeof value;
}

function checkKeys(value: unknown, keys: ReadonlySet<string>, where: string): void {
  if (!isObject(value)) throw new TypeError(`${where}: options must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) throw new TypeError(`${where}: unknown option "${key}"`);
  }
}

function checkOnProgress(value: unknown, where: string): void {
  if (value !== undefined && typeof value !== 'function') {
    throw new TypeError(`${where}: onProgress must be a function`);
  }
}

/** The root of the run `runId` names: the id before its first `/`. */
function rootOf(runId: string): string {
  const slash = runId.indexOf('/');
  return slash === -1 ? runId : runId.slice(0, slash);
}

function checkPositive(value: unknown, where: string): void {
  if (
    value !== undefined &&
    !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  ) {
    throw new RangeError(`${where} must be a positive integer, got ${describe(value)}`);
  }
}

/** Checks that `cluster` is one Troupe's `joinCluster` made, with sharding and its own system. */
function checkCluster(cluster: unknown): void {
  if (
    !isObject(cluster) ||
    !isObject(cluster.sharding) ||
    typeof cluster.sharding.init !== 'function' ||
    !isObject(cluster.system) ||
    typeof cluster.system.spawn !== 'function'
  ) {
    throw new TypeError(
      'shardRuns: cluster must be a Troupe Cluster, from joinCluster in Troupe 1.4.0 or later',
    );
  }
}

/** Checks `shardRuns`' options, and returns the entity type the runs are, given or defaulted. */
function checkOptions(options: unknown, agent: Agent): string {
  if (!isObject(options)) throw new TypeError('shardRuns: options must be an object');
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`shardRuns: unknown option "${key}"`);
  }
  const type = options.type ?? `run-${agent.name}`;
  if (typeof type !== 'string' || !ACTOR_NAME.test(type)) {
    throw new TypeError(
      `shardRuns: type must be an actor name, got ${describe(type)}` +
        (options.type === undefined
          ? '. The agent’s name is too long for the default: give a type'
          : ''),
    );
  }
  checkPositive(options.shardCount, 'shardRuns: shardCount');
  checkPositive(options.idleMs, 'shardRuns: idleMs');
  checkPositive(options.watchMs, 'shardRuns: watchMs');
  checkPositive(options.timeoutMs, 'shardRuns: timeoutMs');
  checkPositive(options.handoffMs, 'shardRuns: handoffMs');
  if (options.host !== undefined && typeof options.host !== 'boolean') {
    throw new TypeError(`shardRuns: host must be a boolean, got ${describe(options.host)}`);
  }
  return type;
}

/**
 * Hosts `agent`'s root runs on this node of `cluster`, as Troupe sharded entities: one entity type
 * per agent, each run an entity named by its run id. Call it on every node that hosts the agent's
 * runs, with the same `type` and `shardCount`, and with `host: false` on a node that only routes.
 *
 * Each run is remembered, so a shard that lands on a node starts every run it holds at once, and
 * a run a kill interrupted resumes with nobody sending it anything. It's supervised with the
 * backoff sub-runs have. A run stops itself once it has finished and reported, so Troupe forgets
 * it, and a message to it later starts it again as finished. Its sub-runs are its children, so a
 * run's whole tree lives on one node and moves with it (decision 0020). When its shard moves, by
 * a graceful leave or a rebalance, a run starts nothing new, lets the calls in flight in its tree
 * finish, for `handoffMs` at most, and then moves (decision 0022).
 *
 * A run's node is its shard's owner, chosen by hashing the run's id, not the node it was started
 * on, so a handful of runs can all land on one node. A test of a node leaving needs runs on that
 * node: start about 30, so that each of three nodes holds some, or check which node holds each.
 *
 * @throws TypeError for a cluster without sharding, something that isn't an agent, an unknown
 * option, a `type` that isn't an actor name, or a `host` that isn't a boolean.
 * @throws RangeError for a `shardCount`, `idleMs`, `watchMs`, `timeoutMs` or `handoffMs` that
 * isn't a positive integer.
 * @throws Error if this node has registered the type already, as Troupe's `sharding.init` does.
 */
export function shardRuns(
  cluster: Cluster,
  agent: Agent,
  options: ShardRunsOptions = {},
): ShardedRuns {
  // The types can't stop untyped callers, or values built at runtime.
  checkCluster(cluster);
  if (!isAgent(agent)) throw new TypeError('shardRuns: agent must be made by agent()');
  const type = checkOptions(options, agent);
  const { shardCount, host } = options;
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const watchMs = options.watchMs ?? DEFAULT_WATCH_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const handoffMs = options.handoffMs ?? DEFAULT_HANDOFF_MS;
  // Helpers run on this node, beside the entities: a cluster belongs to one system (Troupe's 0054).
  const system: ActorSystem = cluster.system;

  const entities: EntityType<RunMsg> = cluster.sharding.init<RunMsg, PersistentState<RunState>>({
    type,
    // A run made from its id alone, as sharding makes entities: its input comes in `start`.
    entity: (runId) => runActor(agent, runId, {}, { sharded: { idleMs }, handoffMs }),
    supervision: RUN_BACKOFF,
    remember: !isPlanted(agent, 'forget-runs'),
    // A run being handed off finishes its calls in flight first, and stops itself (decision 0022).
    handoff: { message: { type: 'handoff' }, waitMs: handoffMs + HANDOFF_MARGIN_MS },
    ...(shardCount === undefined ? {} : { shardCount }),
    ...(host === undefined ? {} : { host }),
  });

  const ref = (runId: string): ActorRef<RunMsg> => {
    // A run id is the caller's choice, so one that can't be an entity id is refused rather
    // than mapped, and a reader finds a run by the id it was given (open question 4).
    if (typeof runId !== 'string' || !ACTOR_NAME.test(runId)) {
      throw new TypeError(
        `shardRuns: a run id on a cluster must be an actor name (1 to 64 letters, digits, ".", "_", "~" or "-", starting with a letter or digit), got ${describe(runId)}`,
      );
    }
    return entities.ref(runId);
  };

  /** Asks the root of `runId` until it answers, from an actor on this node. */
  const askRoot = <R>(
    runId: string,
    what: string,
    build: (replyTo: ActorRef<R>) => RunMsg,
  ): Promise<R> => {
    const to = ref(rootOf(runId));
    return new Promise<R>((resolve, reject) => {
      const settle = (result: Result<R>): void => {
        if (result.ok) resolve(result.value);
        else reject(result.error instanceof Error ? result.error : new Error(String(result.error)));
      };
      system.spawn(askAgain<R>({ to, build, timeoutMs, what, settle }));
    });
  };

  const decide = (decision: Decision): Promise<DecideReply> => {
    checkDecision(decision);
    // Only the decision's own fields go on the wire.
    const { runId, callId, approved, by, note } = decision;
    return askRoot<DecideReply>(runId, `decide ${callId} in ${runId}`, (replyTo) => ({
      type: 'decide',
      runId,
      callId,
      approved,
      by,
      ...(note === undefined ? {} : { note }),
      replyTo,
    }));
  };

  const cancel = (runId: string, reason: string): Promise<void> => {
    if (typeof runId !== 'string') throw new TypeError('cancel: runId must be a string');
    if (typeof reason !== 'string') throw new TypeError('cancel: reason must be a string');
    return askRoot<CancelReply>(runId, `cancel ${runId}`, (replyTo) => ({
      type: 'cancel',
      reason,
      runId,
      replyTo,
    })).then(() => undefined);
  };

  const handle = (
    runId: string,
    start: ClusterStartOptions | undefined,
    onProgress: ((progress: RunProgress) => void) | undefined,
  ): ClusterRunHandle => {
    const root = ref(runId);
    let settle: (result: Result<RunReport>) => void = () => undefined;
    const done = new Promise<RunReport>((resolve, reject) => {
      settle = (result) => {
        if (result.ok) resolve(result.value);
        else reject(result.error instanceof Error ? result.error : new Error(String(result.error)));
      };
    });
    // A caller who only cancels may never await `done`, and its rejection shouldn't crash them.
    done.catch(() => undefined);
    system.spawn(
      follower({
        agent,
        runId,
        ref: root,
        ...(start === undefined
          ? {}
          : {
              start: {
                input: start.input,
                ...(start.limits === undefined ? {} : { limits: start.limits }),
              },
            }),
        ...(onProgress === undefined ? {} : { onProgress }),
        watchMs,
        timeoutMs,
        settle: (result) => {
          settle(result);
        },
      }),
    );
    return Object.freeze({
      runId,
      done,
      cancel: (reason: string, target?: string) => {
        if (target !== undefined && typeof target !== 'string') {
          throw new TypeError('cancel: runId must be a string');
        }
        return cancel(target ?? runId, reason);
      },
      decide,
    });
  };

  return Object.freeze({
    type,
    ref,
    start(runId: string, startOptions: ClusterStartOptions): ClusterRunHandle {
      checkKeys(startOptions, START_KEYS, 'start');
      if (typeof startOptions.input !== 'string') {
        throw new TypeError('start: input must be a string');
      }
      if (startOptions.limits !== undefined) checkLimits(startOptions.limits, 'start');
      checkOnProgress(startOptions.onProgress, 'start');
      return handle(runId, startOptions, startOptions.onProgress);
    },
    follow(runId: string, followOptions: ClusterFollowOptions = {}): ClusterRunHandle {
      checkKeys(followOptions, FOLLOW_KEYS, 'follow');
      checkOnProgress(followOptions.onProgress, 'follow');
      return handle(runId, undefined, followOptions.onProgress);
    },
    decide,
    cancel,
  });
}
