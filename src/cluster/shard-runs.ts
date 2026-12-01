// Runs as sharded entities (decision 0020). Each root run of an agent is an entity on Troupe's
// cluster, named by its run id, so a run started on one node is found from any other, and a run
// on a node that dies is started again on another, from its journal. The entity is the same
// persistent actor `agent.run` defines, so the journal, the fold and every reader of a run don't
// know about nodes.

import type { ActorRef } from '@kylewillett/troupe';
import type { Cluster, EntityType } from '@kylewillett/troupe/cluster';
import type { PersistentState } from '@kylewillett/troupe/persistence';
import { isAgent, type Agent } from '../agent.js';
import { RUN_BACKOFF, runActor } from '../run/actor.js';
import { ACTOR_NAME } from '../run/sub-run.js';
import type { RunMsg, RunState } from '../run/types.js';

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
}

const KEYS = new Set(['type', 'shardCount', 'host', 'idleMs']);
const DEFAULT_IDLE_MS = 60_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  return value === null ? 'null' : typeof value;
}

function checkPositive(value: unknown, where: string): void {
  if (
    value !== undefined &&
    !(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  ) {
    throw new RangeError(`${where} must be a positive integer, got ${describe(value)}`);
  }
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
 * run's whole tree lives on one node and moves with it (decision 0020).
 *
 * @throws TypeError for a cluster without sharding, something that isn't an agent, an unknown
 * option, a `type` that isn't an actor name, or a `host` that isn't a boolean.
 * @throws RangeError for a `shardCount` or `idleMs` that isn't a positive integer.
 * @throws Error if this node has registered the type already, as Troupe's `sharding.init` does.
 */
export function shardRuns(
  cluster: Cluster,
  agent: Agent,
  options: ShardRunsOptions = {},
): ShardedRuns {
  // The types can't stop untyped callers, or values built at runtime.
  const rawCluster: unknown = cluster;
  if (
    !isObject(rawCluster) ||
    !isObject(rawCluster.sharding) ||
    typeof rawCluster.sharding.init !== 'function'
  ) {
    throw new TypeError('shardRuns: cluster must be a Troupe Cluster, from joinCluster');
  }
  if (!isAgent(agent)) throw new TypeError('shardRuns: agent must be made by agent()');
  const raw: unknown = options;
  if (!isObject(raw)) throw new TypeError('shardRuns: options must be an object');
  for (const key of Object.keys(raw)) {
    if (!KEYS.has(key)) throw new TypeError(`shardRuns: unknown option "${key}"`);
  }
  const type = raw.type ?? `run-${agent.name}`;
  if (typeof type !== 'string' || !ACTOR_NAME.test(type)) {
    throw new TypeError(
      `shardRuns: type must be an actor name, got ${describe(type)}` +
        (raw.type === undefined
          ? '. The agent’s name is too long for the default: give a type'
          : ''),
    );
  }
  checkPositive(raw.shardCount, 'shardRuns: shardCount');
  checkPositive(raw.idleMs, 'shardRuns: idleMs');
  if (raw.host !== undefined && typeof raw.host !== 'boolean') {
    throw new TypeError(`shardRuns: host must be a boolean, got ${describe(raw.host)}`);
  }
  const { shardCount, host } = options;
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;

  const entities: EntityType<RunMsg> = cluster.sharding.init<RunMsg, PersistentState<RunState>>({
    type,
    // A run made from its id alone, as sharding makes entities: its input comes in `start`.
    entity: (runId) => runActor(agent, runId, {}, { sharded: { idleMs } }),
    supervision: RUN_BACKOFF,
    remember: true,
    ...(shardCount === undefined ? {} : { shardCount }),
    ...(host === undefined ? {} : { host }),
  });

  return Object.freeze({
    type,
    ref(runId: string): ActorRef<RunMsg> {
      // A run id is the caller's choice, so one that can't be an entity id is refused rather
      // than mapped, and a reader finds a run by the id it was given (open question 4).
      if (typeof runId !== 'string' || !ACTOR_NAME.test(runId)) {
        throw new TypeError(
          `shardRuns: a run id on a cluster must be an actor name (1 to 64 letters, digits, ".", "_", "~" or "-", starting with a letter or digit), got ${describe(runId)}`,
        );
      }
      return entities.ref(runId);
    },
  });
}
