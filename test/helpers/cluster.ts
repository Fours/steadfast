// Several nodes of a Troupe cluster in one process, on one ManualScheduler, for milestone 5's
// tests. Built from Troupe's public entry points only, with the loop its ManualScheduler's TSDoc
// gives for several systems on one scheduler. Every node shares one in-memory journal and one
// shard store, as nodes share Postgres, and each sees them through a gate, so a killed node can't
// reach either, as a dead process can't: its leases expire rather than being released, and
// nothing it had in flight is written.

import {
  createActorSystem,
  silentLogger,
  type ActorSystem,
  type SystemEvent,
} from '@kylewillett/troupe';
import {
  inMemoryNetwork,
  inMemoryShardStore,
  joinCluster,
  type Cluster,
  type Connection,
  type InMemoryNetwork,
  type ShardStore,
  type Transport,
} from '@kylewillett/troupe/cluster';
import {
  inMemoryPersistence,
  type Journal,
  type Persistence,
} from '@kylewillett/troupe/persistence';
import { ManualScheduler, seededRandom } from '@kylewillett/troupe/testkit';

/** Membership and lease timings a tenth or so of Troupe's defaults, as Troupe's own tests use. */
export const FAST = {
  heartbeatMs: 200,
  unreachableAfterMs: 1_000,
  downAfterMs: 1_000,
  seedTimeoutMs: 500,
  leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
} as const;

/** One node: its system, its place in the cluster, and the stores as it reaches them. */
export interface TestNode {
  readonly name: string;
  readonly system: ActorSystem;
  readonly cluster: Cluster;
  /** The shared journal, as this node reaches it: cut off once it's killed. */
  readonly persistence: Persistence;
  /** Every event its system published, in order. */
  readonly events: SystemEvent[];
  /** Whether it has been killed. */
  readonly dead: () => boolean;
}

/** What {@link createTestCluster} takes. */
export interface TestClusterOptions {
  /** The nodes' names. Default `node-1` to `node-3`. */
  readonly names?: readonly string[];
  /** Called on each node once it has joined, before the cluster is up: register entity types. */
  readonly setup?: (node: TestNode) => void;
}

/** Nodes on one scheduler, one network, one journal and one shard store. */
export interface TestCluster {
  readonly scheduler: ManualScheduler;
  readonly network: InMemoryNetwork;
  /** The journal every node shares, never cut off, for the test to read. */
  readonly journal: Persistence;
  /** The shard store every node shares, never cut off, for the test to read. */
  readonly store: ShardStore;
  /** The nodes, in the order of `names`. */
  readonly nodes: readonly TestNode[];
  /** The node named `name`. */
  node(name: string): TestNode;
  /** Runs what's ready until a few event-loop turns in a row find nothing more. */
  drain(): Promise<void>;
  /** Moves virtual time on by `ms`, running each timer at its due time. */
  advance(ms: number): Promise<void>;
  /** Advances until `promise` settles, and returns what it settled with. */
  until<T>(promise: Promise<T>, maxMs?: number): Promise<T>;
  /** Advances until `check` holds, for at most `maxMs`. */
  untilTrue(check: () => boolean | Promise<boolean>, maxMs?: number): Promise<void>;
  /**
   * Starts a new node, which joins through the first nodes, runs `setup`, and resolves once it's
   * up. Shards whose desired owner it is move to it, as a rebalance does.
   */
  addNode(name: string): Promise<TestNode>;
  /** Kills a node as `kill -9` would: no goodbye, no store, no journal. */
  kill(name: string): void;
  /**
   * Loses every frame a node sends that `filter` picks, as a broken connection loses what was on
   * it, until it's called again. With no filter, nothing is lost.
   */
  drop(filter?: FrameFilter): void;
  /** Terminates every live node, gracefully. */
  shutdown(): Promise<void>;
}

/** Picks frames to lose: the frame's text, and the node sending it. */
export type FrameFilter = (frame: string, from: string) => boolean;

/** A transport whose connections lose the frames `filter()` picks when they're sent. */
function lossy(inner: Transport, from: string, filter: () => FrameFilter | undefined): Transport {
  const wrap = (c: Connection): Connection => ({
    send(frame) {
      if (filter()?.(frame, from) === true) return;
      c.send(frame);
    },
    onFrame(listener) {
      c.onFrame(listener);
    },
    onClose(listener) {
      c.onClose(listener);
    },
    close() {
      c.close();
    },
  });
  return {
    address: inner.address,
    listen: (onConnection, onRefused) =>
      inner.listen((c) => {
        onConnection(wrap(c));
      }, onRefused),
    connect: (address) => wrap(inner.connect(address)),
    close: () => inner.close(),
  };
}

/** A store, or a journal, that rejects every call once `dead()` holds, as a dead process's would. */
function gated<T extends object>(inner: T, dead: () => boolean, what: string): T {
  return new Proxy(inner, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (dead()) return Promise.reject(new Error(`${what}: the node is dead`));
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** Makes the cluster, and resolves once every node is up. */
export async function createTestCluster(opts: TestClusterOptions = {}): Promise<TestCluster> {
  const names = opts.names ?? ['node-1', 'node-2', 'node-3'];
  const scheduler = new ManualScheduler();
  const network = inMemoryNetwork({ scheduler, latencyMs: 1 });
  const store = inMemoryShardStore({ clock: () => scheduler.now() });
  const journal = inMemoryPersistence({ clock: () => scheduler.now() });
  let dropping: FrameFilter | undefined;

  const drain = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3;) {
      quiet = scheduler.runReady() === 0 ? quiet + 1 : 0;
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const advance = async (ms: number): Promise<void> => {
    const target = scheduler.now() + ms;
    await drain();
    for (let next = scheduler.nextTimerAt(); next !== undefined && next <= target;) {
      scheduler.advanceTo(Math.max(next, scheduler.now()));
      await drain();
      next = scheduler.nextTimerAt();
    }
    scheduler.advanceTo(Math.max(target, scheduler.now()));
    await drain();
  };
  const until = async <T>(promise: Promise<T>, maxMs = 60_000): Promise<T> => {
    const state = { settled: false };
    const done = (): void => {
      state.settled = true;
    };
    promise.then(done, done);
    for (let waited = 0; !state.settled; waited += 100) {
      if (waited >= maxMs) throw new Error(`still waiting after ${String(maxMs)} ms`);
      await advance(100);
    }
    return promise;
  };
  const untilTrue = async (
    check: () => boolean | Promise<boolean>,
    maxMs = 60_000,
  ): Promise<void> => {
    for (let waited = 0; !(await check()); waited += 100) {
      if (waited >= maxMs) throw new Error(`still not true after ${String(maxMs)} ms`);
      await advance(100);
    }
  };

  const makeNode = (name: string, i: number): TestNode => {
    let dead = false;
    const isDead = (): boolean => dead;
    const system = createActorSystem({
      name: 'node',
      scheduler,
      random: seededRandom(i + 1),
      logger: silentLogger,
    });
    const events: SystemEvent[] = [];
    system.events.subscribe((event) => events.push(event));
    const persistence: Persistence = {
      journal: gated<Journal>(journal.journal, isDead, `${name}'s journal`),
      snapshots: gated(journal.snapshots, isDead, `${name}'s snapshots`),
      offsets: journal.offsets,
    };
    const cluster = joinCluster(system, {
      name: 'steadfast',
      transport: lossy(network.transport(name), name, () => dropping),
      seeds: names,
      shards: gated<ShardStore>(store, isDead, `${name}'s shard store`),
      ...FAST,
    });
    const node: TestNode & { kill(): void } = {
      name,
      system,
      cluster,
      persistence,
      events,
      dead: isDead,
      kill() {
        dead = true;
      },
    };
    opts.setup?.(node);
    return node;
  };
  const nodes = names.map(makeNode);
  await until(Promise.all(nodes.map((n) => n.cluster.whenUp)));

  const node = (name: string): TestNode => {
    const found = nodes.find((n) => n.name === name);
    if (found === undefined) throw new RangeError(`no node ${name}`);
    return found;
  };
  return {
    scheduler,
    network,
    journal,
    store,
    nodes,
    node,
    drain,
    advance,
    until,
    untilTrue,
    async addNode(name) {
      const added = makeNode(name, nodes.length);
      nodes.push(added);
      await until(added.cluster.whenUp);
      return added;
    },
    kill(name) {
      const n = node(name) as TestNode & { kill(): void };
      n.kill();
      network.kill(name);
      // What's left of it in this process stops, and can reach nothing, as the process can't.
      void n.system.terminate();
    },
    drop(filter) {
      dropping = filter;
    },
    async shutdown() {
      const live = nodes.filter((n) => !n.dead());
      await until(Promise.all(live.map((n) => n.system.terminate())), 120_000);
    },
  };
}

/** The ids of the entities of `type` each node has spawned, from its events, in order. */
export function entitySpawns(n: TestNode, type: string): string[] {
  const pattern = new RegExp(`^/system/sharding/${type}/\\d+/([^/]+)$`);
  return n.events.flatMap((e) => {
    if (e.type !== 'spawned') return [];
    const id = pattern.exec(e.path)?.[1];
    return id === undefined ? [] : [id];
  });
}

/** Every path a node has spawned under the entity `id` of `type`, the entity's own included. */
export function treeSpawns(n: TestNode, type: string, id: string): string[] {
  const pattern = new RegExp(`^/system/sharding/${type}/\\d+/${id}(/|$)`);
  return n.events.flatMap((e) => (e.type === 'spawned' && pattern.test(e.path) ? [e.path] : []));
}
