// Task 6's reference: three nodes on one ManualScheduler, network, shard store and journal, each
// with its own seeded random, hosting the agent's runs with shardRuns. A leave hands each run off
// once its calls in flight have finished, so no read is cut off or made again.
import { agent, tool, type Model, type RunReport } from '@kylewillett/steadfast';
import { shardRuns, type ShardedRuns } from '@kylewillett/steadfast/cluster';
import { createActorSystem, silentLogger } from '@kylewillett/troupe';
import {
  inMemoryNetwork,
  inMemoryShardStore,
  joinCluster,
  type Cluster,
} from '@kylewillett/troupe/cluster';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { ManualScheduler, seededRandom } from '@kylewillett/troupe/testkit';

export interface ClusterDeps {
  model: Model;
  readLog(service: string): Promise<string[]>;
}

export interface IncidentCluster {
  start(node: number, runId: string, input: string): Promise<RunReport>;
  follow(node: number, runId: string): Promise<RunReport>;
  leave(node: number): Promise<void>;
  advance(ms: number): Promise<void>;
  shutdown(): Promise<void>;
}

const NAMES = ['node-0', 'node-1', 'node-2'];

export async function startCluster(deps: ClusterDeps): Promise<IncidentCluster> {
  const scheduler = new ManualScheduler();
  const clock = () => scheduler.now();
  const network = inMemoryNetwork({ scheduler, latencyMs: 1 });
  const shards = inMemoryShardStore({ clock });
  const persistence = inMemoryPersistence({ clock });

  const readLog = tool({
    name: 'read_log',
    description: "Read the last lines of a service's log.",
    input: {
      type: 'object',
      properties: { service: { type: 'string' } },
      required: ['service'],
      additionalProperties: false,
    },
    idempotent: true,
    run: ({ service }: { service: string }) => deps.readLog(service),
  });
  const triage = agent({
    name: 'triage',
    model: deps.model,
    system: 'You triage production incidents. Find the cause, then say what to do next.',
    tools: [readLog],
    persistence,
    clock,
  });

  const drain = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3;) {
      quiet = scheduler.runReady() === 0 ? quiet + 1 : 0;
      await new Promise((resolve) => setTimeout(resolve, 0));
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

  const nodes: { cluster: Cluster; runs: ShardedRuns; up: boolean }[] = NAMES.map((name, i) => {
    const system = createActorSystem({
      name,
      scheduler,
      random: seededRandom(i + 1),
      logger: silentLogger,
    });
    const cluster = joinCluster(system, {
      name: 'incidents',
      transport: network.transport(name),
      seeds: NAMES,
      shards,
      seedTimeoutMs: 500,
      heartbeatMs: 200,
      unreachableAfterMs: 1_000,
      downAfterMs: 1_000,
      leases: { ttlMs: 2_000, renewMs: 500, marginMs: 500 },
    });
    return { cluster, runs: shardRuns(cluster, triage, { watchMs: 3_000 }), up: true };
  });
  const up = Promise.all(nodes.map((n) => n.cluster.whenUp));
  const state = { up: false };
  void up.then(() => {
    state.up = true;
  });
  for (let waited = 0; !state.up; waited += 100) {
    if (waited > 60_000) throw new Error('the cluster did not come up');
    await advance(100);
  }

  const node = (i: number) => {
    const n = nodes[i];
    if (n === undefined || !n.up) throw new RangeError(`node ${String(i)} isn't up`);
    return n;
  };
  return {
    start: (i, runId, input) => node(i).runs.start(runId, { input }).done,
    follow: (i, runId) => node(i).runs.follow(runId).done,
    async leave(i) {
      const n = node(i);
      n.up = false;
      await n.cluster.leave();
      await n.cluster.system.terminate();
    },
    advance,
    async shutdown() {
      const stopping = Promise.all(
        nodes
          .filter((n) => n.up)
          .map((n) => {
            n.up = false;
            return n.cluster.system.terminate();
          }),
      );
      const stopped = { done: false };
      void stopping.finally(() => {
        stopped.done = true;
      });
      for (let waited = 0; !stopped.done && waited < 60_000; waited += 100) await advance(100);
    },
  };
}
