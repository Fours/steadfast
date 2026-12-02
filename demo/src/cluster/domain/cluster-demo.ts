// The cluster page's story: incident runs spread over three nodes, all in one page. Every node is
// a whole actor system hosting the triage agent's runs through `shardRuns`, on one in-memory
// network, one journal and one shard store, all on one ManualScheduler (decision 0025), as nodes in
// a real cluster share Postgres. A fifth system, the dispatcher's, hosts nothing: it starts the
// runs, follows them, and approves their pages as the on-call bot. Built as Troupe's festival
// night is (`demo/src/festival/` in ../troupe), with leases and membership scaled down so a
// failover takes seconds at 1×.
import {
  createActorSystem,
  silentLogger,
  type ActorSystem,
  type Logger,
} from '@kylewillett/troupe';
import {
  inMemoryNetwork,
  inMemoryShardStore,
  joinCluster,
  type Cluster,
  type ShardStore,
} from '@kylewillett/troupe/cluster';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { ManualScheduler, seededRandom } from '@kylewillett/troupe/testkit';
import {
  readRun,
  type Agent,
  type DecideReply,
  type RunProgress,
  type RunTimeline,
} from '@kylewillett/steadfast';
import { shardRuns, type ShardedRuns } from '@kylewillett/steadfast/cluster';
import { tagWithNode } from '../../../../examples/cluster/journal-tap.ts';
import {
  ANALYST_AGENT,
  incidentAgents,
  INPUT,
  TRIAGE_AGENT,
  type IncidentAgents,
} from '../../../../examples/incident-triage/incident/agents.ts';
import { DrivenClock, type Speed } from '../../domain/clock.ts';
import { Ledger, type Cost, type Disruption, type Press } from './ledger.ts';
import { nodeModels, nodeTools } from './model.ts';

/** The cluster's name. */
export const CLUSTER = 'incidents';

/** The nodes that host runs at the start, which are also the seeds. */
export const SEEDS: readonly string[] = ['node-1', 'node-2', 'node-3'];

/** Every address a hosting node can have: *Add a node* takes the next unused one. */
export const HOSTS: readonly string[] = ['node-1', 'node-2', 'node-3', 'node-4', 'node-5'];

/** The dispatcher's node, which hosts no runs: it starts them, follows them and approves pages. */
export const DISPATCHER = 'dispatcher';

/** The runs' entity type. */
export const RUN_TYPE = 'incident-runs';

/**
 * How many shards the runs are spread over. Placement depends only on the type, the count and
 * the addresses (Troupe's 0030), and with these 60 puts the 300 runs 100, 101 and 99 on the three
 * nodes, so a kill takes about a third. With a handful of shards, which node a shard goes to is
 * luck: 30 put 172 of the runs on node 1.
 */
export const SHARD_COUNT = 60;

/**
 * Membership's timings, scaled down from Troupe's defaults as its festival page scales them: a node
 * that stops answering is unreachable after 1.5 s, and down 3 s after that.
 */
export const MEMBERSHIP = {
  heartbeatMs: 500,
  unreachableAfterMs: 1_500,
  downAfterMs: 3_000,
  seedTimeoutMs: 1_000,
} as const;

/**
 * Lease timings, scaled down too: a killed node's shards can be taken 4 s after its last renewal,
 * which is what a failover waits for (Troupe's 0031).
 */
export const LEASES = { ttlMs: 4_000, renewMs: 1_000, marginMs: 1_000 } as const;

/**
 * `shardRuns`'s timings, scaled with the leases: a caller renews its watch every 2 s, so it hears
 * a run again soon after it comes back (decision 0021); a start or a decision is asked again for
 * 10 s; and a handoff waits at most 10 s for the calls in flight, which take 4 s at most.
 */
export const RUNS_TIMINGS = { watchMs: 2_000, timeoutMs: 10_000, handoffMs: 10_000 } as const;

/** How many runs the page starts. */
export const RUNS = 300;
/** How many start at once. */
export const WAVE = 25;
/** How long between waves, in virtual ms: a wave every 5 s, so starting them all takes a minute. */
export const WAVE_MS = 5_000;

/** How long the on-call bot takes to approve a page, in virtual ms. */
export const BOT_MS = 3_000;
/** Who approves pages, for the journal. */
export const BOT = 'on-call bot';

/**
 * The agents' wall clock at virtual time 0: the incident's day, as on the demo page. Fixed, so the
 * same presses give the same journals.
 */
export const START_AT = Date.UTC(2026, 10, 28, 14, 18);

/** The run id of the `n`th run, from 1. */
export const runIdOf = (n: number): string => `incident-${String(n).padStart(3, '0')}`;

/** Where a node is in its life, as the page shows it. */
export type NodeState = 'joining' | 'up' | 'leaving' | 'left' | 'killed';

/**
 * What a run is doing, as its dot shows it: not started yet; waiting on the model, a tool or a
 * person; on a node that's leaving or has handed it off, and not yet back; on a killed node; or
 * finished.
 */
export type Spot = 'waiting' | 'model' | 'tool' | 'person' | 'moving' | 'lost' | 'finished';

/** A node, as the page shows it. */
export interface NodeView {
  readonly address: string;
  /** 1 for the address's first start, then one more for each restart. */
  readonly incarnation: number;
  readonly state: NodeState;
}

/** A run, as its dot shows it. */
export interface RunDot {
  readonly runId: string;
  readonly spot: Spot;
  /** The node it's on, or was last on. Missing before it starts anywhere. */
  readonly address?: string;
}

/** Everything the page draws. */
export interface ClusterView {
  /** Virtual ms. */
  readonly now: number;
  /** Every hosting address started so far, its latest incarnation, in address order. */
  readonly nodes: readonly NodeView[];
  /** Every run, in the order they start. */
  readonly runs: readonly RunDot[];
  readonly started: number;
  readonly finished: number;
  /** Calls started, by kind. */
  readonly calls: { readonly model: number; readonly tool: number };
  /** Pages sent, each key once. */
  readonly pages: number;
  /** What every press cost together. */
  readonly total: Cost;
  /** Every press, newest first. */
  readonly disruptions: readonly Disruption[];
}

/** Where an incarnation of a run wrote: from event `seq` on, node incarnation `node`. */
export interface Mark {
  readonly seq: number;
  /** `<address>#<incarnation>`. */
  readonly node: string;
}

/** Options for {@link clusterDemo}. */
export interface ClusterDemoOptions {
  /** Resolves after one turn of the event loop (see `DrivenClockOptions`). */
  readonly yieldToEventLoop: () => Promise<void>;
  /** The seed for the systems' chance. Default 1. */
  readonly seed?: number;
  /** How many runs to start. Default {@link RUNS}. */
  readonly runs?: number;
  /** The speed to start at. Default 1. */
  readonly speed?: Speed;
  /** Where the systems log. Default: nowhere. */
  readonly logger?: Logger;
}

/** The cluster, running. */
export interface ClusterDemo {
  readonly clock: DrivenClock;
  /** The journal every node shares, never cut off. */
  readonly persistence: Persistence;
  /** Resolves once the three nodes and the dispatcher are up. */
  readonly up: Promise<void>;
  /** The agents whose runs the run view reads: the dispatcher's, on the journal as it is. */
  readonly agents: IncidentAgents;
  /** What the page draws, now. */
  view(): ClusterView;
  /**
   * For run `root` and every sub-run under it, by run id: the node incarnation that wrote each
   * stretch of its journal, in order.
   */
  marks(root: string): Readonly<Record<string, readonly Mark[]>>;
  /** How many shards each node holds a lease on, by address. */
  shards(): Promise<Readonly<Record<string, number>>>;
  /** Reads a run back from the journal, as `readRun` does, for the run view. */
  read(agent: string, runId: string, upTo?: number): Promise<RunTimeline>;
  /** Calls `listener` with the progress of every run, as the dispatcher hears it. */
  onProgress(listener: (progress: RunProgress) => void): () => void;
  // The buttons. Each runs in the clock's next turn, and resolves once it has.
  /** Kills the node as `kill -9` would: it vanishes from the network, the store and the journal. */
  kill(address: string): Promise<void>;
  /** Starts a killed or departed node again, at the same address, as a new incarnation. */
  restart(address: string): Promise<void>;
  /** Starts the next unused hosting address. Resolves with it, or `undefined` past five. */
  add(): Promise<string | undefined>;
  /** Leaves gracefully: the node hands its runs off, then stops. Resolves once it has begun. */
  leave(address: string): Promise<void>;
  /** Stops every node at once, with no handoffs. */
  dispose(): Promise<void>;
}

interface NodeRecord {
  readonly address: string;
  readonly incarnation: number;
  /** `<address>#<incarnation>`. */
  readonly label: string;
  readonly hosts: boolean;
  readonly system: ActorSystem;
  readonly cluster: Cluster;
  readonly runs: ShardedRuns;
  readonly agents: IncidentAgents;
  state: NodeState;
  /** False from the moment it's killed: it reaches nothing and is heard by nobody. */
  alive: boolean;
}

interface RunRecord {
  readonly runId: string;
  started: boolean;
  /** The node incarnation it's on, or was last on. */
  node?: NodeRecord;
  /** Its actor's path there, to know its stop. */
  path?: string;
  /** Whether its actor is up on `node`. */
  live: boolean;
  finished: boolean;
  /** Calls in its tree waiting for a person. */
  readonly approvals: Set<string>;
}

// Every node and incarnation gets its own stream of chance, all from the one seed.
const streamSeed = (seed: number, node: number, incarnation: number): number =>
  seed * 10_000 + node * 100 + incarnation;

const TRIAGE_STREAM = `run-${TRIAGE_AGENT}-`;
const ANALYST_STREAM = `run-${ANALYST_AGENT}-`;

/** The run a journal stream is, or `undefined` for any other stream. */
function runOfStream(persistenceId: string): string | undefined {
  for (const prefix of [TRIAGE_STREAM, ANALYST_STREAM]) {
    if (persistenceId.startsWith(prefix)) return persistenceId.slice(prefix.length);
  }
  return undefined;
}

/**
 * Starts the cluster on a {@link ManualScheduler}: three hosting nodes and the dispatcher, which
 * starts {@link WAVE} runs every {@link WAVE_MS} once they're up. Nothing runs until the clock
 * moves.
 */
export function clusterDemo(opts: ClusterDemoOptions): ClusterDemo {
  const { seed = 1, logger = silentLogger } = opts;
  const total = opts.runs ?? RUNS;
  const scheduler = new ManualScheduler();
  const clock = new DrivenClock({
    scheduler,
    yieldToEventLoop: opts.yieldToEventLoop,
    speed: opts.speed ?? 1,
  });
  const now = () => scheduler.now();
  const wallClock = () => START_AT + scheduler.now();
  const network = inMemoryNetwork({ scheduler });
  const store = inMemoryShardStore({ clock: now });
  const persistence = inMemoryPersistence({ clock: now });
  const ledger = new Ledger();
  const nodes = new Map<string, NodeRecord>();
  const runs = new Map<string, RunRecord>();
  const marks = new Map<string, Mark[]>();
  const progressListeners = new Set<(progress: RunProgress) => void>();

  for (let n = 1; n <= total; n++) {
    const runId = runIdOf(n);
    runs.set(runId, { runId, started: false, live: false, finished: false, approvals: new Set() });
  }

  const written = (persistenceId: string, fromSeq: number, node: string): void => {
    const runId = runOfStream(persistenceId);
    if (runId === undefined) return;
    const list = marks.get(runId) ?? [];
    if (list.at(-1)?.node !== node) list.push({ seq: fromSeq, node });
    marks.set(runId, list);
  };

  // Where each run's actor is, from the hosting nodes' own events: a run is on a node once it has
  // recovered there, and leaves it when its actor stops.
  const listen = (record: NodeRecord): void => {
    const paths = new Map<string, RunRecord>();
    record.system.events.subscribe((event) => {
      if (!record.alive) return;
      if (event.type === 'recovered') {
        if (!event.persistenceId.startsWith(TRIAGE_STREAM)) return;
        const run = runs.get(event.persistenceId.slice(TRIAGE_STREAM.length));
        if (run === undefined) return;
        if (run.node !== undefined && run.node !== record) ledger.moved(run.node.label, event.at);
        run.node = record;
        run.path = event.path;
        run.live = true;
        paths.set(event.path, run);
      } else if (event.type === 'stopped') {
        const run = paths.get(event.path);
        if (run === undefined) return;
        paths.delete(event.path);
        if (run.node === record && run.path === event.path) run.live = false;
      }
    });
  };

  const start = (address: string): NodeRecord => {
    const hosts = address !== DISPATCHER;
    const incarnation = (nodes.get(address)?.incarnation ?? 0) + 1;
    const label = `${address}#${String(incarnation)}`;
    const system = createActorSystem({
      name: address,
      scheduler,
      random: seededRandom(streamSeed(seed, HOSTS.indexOf(address) + 1, incarnation)),
      logger,
    });
    // Filled in below. The record exists first, so the gates can read it from the start.
    const record = {
      address,
      incarnation,
      label,
      hosts,
      system,
      state: 'joining' as NodeState,
      alive: true,
    };
    const alive = () => record.alive;
    const calls = { scheduler, ledger, node: label, alive };
    // The dispatcher's agents only read: they stand on the journal as it is.
    const journal = hosts
      ? gatePersistence(tap(tagWithNode(persistence, label), label, written), alive)
      : persistence;
    const agents = incidentAgents({
      models: nodeModels(calls),
      tools: nodeTools(calls),
      persistence: journal,
      clock: wallClock,
    });
    const cluster = joinCluster(system, {
      name: CLUSTER,
      transport: network.transport(address),
      seeds: SEEDS,
      ...MEMBERSHIP,
      shards: gateStore(store, alive),
      leases: LEASES,
    });
    const sharded = shardRuns(cluster, agents.triage, {
      type: RUN_TYPE,
      shardCount: SHARD_COUNT,
      host: hosts,
      ...RUNS_TIMINGS,
    });
    const full: NodeRecord = Object.assign(record, { cluster, runs: sharded, agents });
    nodes.set(address, full);
    if (hosts) listen(full);
    cluster.whenUp.then(
      () => {
        if (full.state === 'joining') full.state = 'up';
      },
      () => undefined,
    );
    return full;
  };

  const dispatcher = start(DISPATCHER);
  for (const address of SEEDS) start(address);

  const heard = (progress: RunProgress): void => {
    for (const listener of progressListeners) listener(progress);
    if (progress.type !== 'journaled') return;
    const run = runs.get(rootOfRun(progress.runId));
    if (run === undefined) return;
    const { event } = progress;
    if (event.type === 'approvalRequested') {
      run.approvals.add(event.callId);
      approveLater(run, event.runId, event.callId);
    } else if (event.type === 'approvalDecided') {
      run.approvals.delete(event.callId);
    } else if (event.type === 'runFinished' && progress.runId === run.runId) {
      run.finished = true;
    }
  };

  // The on-call bot approves each page a few seconds after it's asked, and asks again if the run
  // was moving and the decision went unanswered.
  const approveLater = (run: RunRecord, runId: string, callId: string): void => {
    scheduler.setTimer(() => {
      if (run.finished || !run.approvals.has(callId)) return;
      dispatcher.runs
        .decide({ runId, callId, approved: true, by: BOT, note: 'Approved by the on-call bot.' })
        .then(
          (reply: DecideReply) => {
            // A sub-run that isn't live yet, after a failover, is asked again.
            if (reply.ok || reply.reason === 'notWaiting') run.approvals.delete(callId);
            else approveLater(run, runId, callId);
          },
          () => {
            approveLater(run, runId, callId);
          },
        );
    }, BOT_MS);
  };

  const startRun = (run: RunRecord): void => {
    run.started = true;
    const handle = dispatcher.runs.start(run.runId, { input: INPUT, onProgress: heard });
    handle.done.then(
      () => {
        run.finished = true;
      },
      () => {
        // Unanswered for its timeout, during a failover: starting is safe to repeat.
        if (dispatcher.alive) startRun(run);
      },
    );
  };

  const order = [...runs.values()];
  const wave = (from: number): void => {
    for (const run of order.slice(from, from + WAVE)) startRun(run);
    if (from + WAVE < order.length) {
      scheduler.setTimer(() => {
        wave(from + WAVE);
      }, WAVE_MS);
    }
  };

  // The first wave waits until every node sees every other up. A run sent sooner has its shard
  // taken by whichever node the dispatcher knew of, and the rest move later, a few at a time.
  const everyoneUp = (): boolean =>
    [...nodes.values()].every((record) => {
      const up = record.cluster.members().filter((m) => m.status === 'up');
      return SEEDS.every((a) => up.some((m) => m.address === a)) && up.length === nodes.size;
    });
  const up = new Promise<void>((resolve) => {
    const check = (): void => {
      if (everyoneUp()) resolve();
      else scheduler.setTimer(check, 100);
    };
    check();
  }).then(() => {
    wave(0);
  });

  const press = <T>(task: () => T): Promise<T> => clock.run(() => Promise.resolve(task()));
  const live = (address: string): NodeRecord | undefined => {
    const record = nodes.get(address);
    return record?.hosts === true && (record.state === 'joining' || record.state === 'up')
      ? record
      : undefined;
  };
  const liveHosts = (): NodeRecord[] => HOSTS.flatMap((a) => live(a) ?? []);
  const runsOn = (record: NodeRecord): number =>
    [...runs.values()].filter((r) => r.node === record && r.live && !r.finished).length;

  const killNode = (record: NodeRecord): void => {
    ledger.killed(record.label);
    record.alive = false;
    network.kill(record.address);
    record.state = 'killed';
    for (const run of runs.values()) {
      if (run.node === record) run.live = false;
    }
    // Its actors stop in the background. It can't reach the store, the journal or the network, so
    // it can't release a lease or hand anything off: the others wait for its leases to expire.
    record.system.terminate().catch(() => undefined);
  };

  const spotOf = (run: RunRecord): Spot => {
    if (run.finished) return 'finished';
    if (run.node === undefined) return 'waiting';
    if (!run.live) return run.node.state === 'killed' ? 'lost' : 'moving';
    if (run.approvals.size > 0) return 'person';
    return ledger.inFlight(run.runId).tool > 0 ? 'tool' : 'model';
  };

  return {
    clock,
    persistence,
    up,
    agents: dispatcher.agents,
    view() {
      const dots = order.map((run): RunDot => {
        const spot = spotOf(run);
        return run.node === undefined
          ? { runId: run.runId, spot }
          : { runId: run.runId, spot, address: run.node.address };
      });
      return {
        now: now(),
        nodes: HOSTS.flatMap((a) => {
          const record = nodes.get(a);
          return record === undefined
            ? []
            : [{ address: a, incarnation: record.incarnation, state: record.state }];
        }),
        runs: dots,
        started: order.filter((r) => r.started).length,
        finished: order.filter((r) => r.finished).length,
        calls: ledger.calls,
        pages: ledger.pages,
        total: ledger.total,
        disruptions: [...ledger.disruptions()].reverse(),
      };
    },
    marks(root) {
      const tree: Record<string, readonly Mark[]> = {};
      for (const [runId, list] of marks) {
        if (rootOfRun(runId) === root) tree[runId] = [...list];
      }
      return tree;
    },
    async shards() {
      const counts: Record<string, number> = {};
      for (const { holder } of await store.holders(`${RUN_TYPE}/`)) {
        const address = holder.slice(0, holder.indexOf('#'));
        counts[address] = (counts[address] ?? 0) + 1;
      }
      return counts;
    },
    read(agent, runId, upTo) {
      const { triage, analyst } = dispatcher.agents;
      const reader: Agent = agent === analyst.name ? analyst : triage;
      return readRun(reader, runId, upTo === undefined ? {} : { upTo });
    },
    onProgress(listener) {
      progressListeners.add(listener);
      return () => {
        progressListeners.delete(listener);
      };
    },
    kill: (address) =>
      press(() => {
        const record = live(address);
        if (record === undefined) return;
        ledger.press(now(), 'kill', address, [record.label], runsOn(record));
        killNode(record);
      }),
    restart: (address) =>
      press(() => {
        const record = nodes.get(address);
        if (record?.hosts !== true || (record.state !== 'killed' && record.state !== 'left')) {
          return;
        }
        moveTo('restart', address);
      }),
    add: () =>
      press(() => {
        const address = HOSTS.find((a) => !nodes.has(a));
        if (address === undefined) return undefined;
        moveTo('add', address);
        return address;
      }),
    leave: (address) =>
      press(() => {
        const record = live(address);
        if (record === undefined) return;
        ledger.press(now(), 'leave', address, [record.label], runsOn(record));
        record.state = 'leaving';
        const left = () => {
          record.state = 'left';
        };
        record.cluster
          .leave()
          .then(() => record.system.terminate())
          .then(left, left);
      }),
    dispose: () =>
      clock.run(() => {
        for (const record of nodes.values()) {
          if (record.state !== 'killed' && record.state !== 'left') killNode(record);
        }
        progressListeners.clear();
        return Promise.resolve();
      }),
  };

  /** A node starting: every other live node hands it the shards that are now its own. */
  function moveTo(what: Extract<Press, 'restart' | 'add'>, address: string): void {
    const from = liveHosts().map((r) => r.label);
    ledger.press(now(), what, address, from, 0);
    start(address);
  }
}

/** A root run's id: a sub-run's id up to its first `/`. */
function rootOfRun(runId: string): string {
  const slash = runId.indexOf('/');
  return slash === -1 ? runId : runId.slice(0, slash);
}

/** `persistence`, calling `written` after each append succeeds, with its first `seq`. */
function tap(
  persistence: Persistence,
  node: string,
  written: (persistenceId: string, fromSeq: number, node: string) => void,
): Persistence {
  const { journal } = persistence;
  return {
    ...persistence,
    journal: {
      append: async (persistenceId, expectedSeq, events) => {
        await journal.append(persistenceId, expectedSeq, events);
        written(persistenceId, expectedSeq + 1, node);
      },
      read: (persistenceId, fromSeq, limit) => journal.read(persistenceId, fromSeq, limit),
      readByTag: (tag, afterOffset, limit) => journal.readByTag(tag, afterOffset, limit),
    },
  };
}

/** `persistence`'s journal as one node reaches it: every call fails once it's dead. */
function gatePersistence(persistence: Persistence, alive: () => boolean): Persistence {
  const { journal } = persistence;
  const dead = () => Promise.reject(new Error('this node cannot reach the journal'));
  return {
    ...persistence,
    journal: {
      append: (id, expected, events) => (alive() ? journal.append(id, expected, events) : dead()),
      read: (id, fromSeq, limit) => (alive() ? journal.read(id, fromSeq, limit) : dead()),
      readByTag: (tag, after, limit) => (alive() ? journal.readByTag(tag, after, limit) : dead()),
    },
  };
}

/** `store`, as one node reaches it: every call fails once it's dead. */
function gateStore(store: ShardStore, alive: () => boolean): ShardStore {
  const cut =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    (...args: A): Promise<R> =>
      alive() ? call(...args) : Promise.reject(new Error('this node cannot reach the store'));
  return {
    acquire: cut(store.acquire.bind(store)),
    renewAll: cut(store.renewAll.bind(store)),
    release: cut(store.release.bind(store)),
    holders: cut(store.holders.bind(store)),
    remember: cut(store.remember.bind(store)),
    forget: cut(store.forget.bind(store)),
    remembered: cut(store.remembered.bind(store)),
  };
}
