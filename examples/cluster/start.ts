// Starts one process in the cluster: a node that hosts incident runs, or the dispatcher, which only
// routes to them. Both stand on Postgres, for the journal, the shard leases and the example's own
// tables, and talk TCP. Every node calls shardRuns for the triage agent, with the same options.
import pg from 'pg';
import { createActorSystem, type ActorSystem } from '@kylewillett/troupe';
import { joinCluster, type Cluster, type ClusterOptions } from '@kylewillett/troupe/cluster';
import { postgresShardStore } from '@kylewillett/troupe/cluster/postgres';
import { tcpTransport } from '@kylewillett/troupe/cluster/tcp';
import type { Persistence } from '@kylewillett/troupe/persistence';
import { postgresPersistence } from '@kylewillett/troupe/persistence/postgres';
import { shardRuns, type ShardedRuns, type ShardRunsOptions } from '@kylewillett/steadfast/cluster';
import { incidentAgents } from '../incident-triage/incident/agents.ts';
import { incidentTools } from '../incident-triage/incident/tools.ts';
import type { NodeEnv } from './env.ts';
import { tagWithNode } from './journal-tap.ts';
import { describeError, emit, emitEvents, jsonLogger } from './log.ts';
import { pacedModels } from './model.ts';
import { recordCall, rootOf, sendPage, setupTables } from './tables.ts';

/** A process in the cluster. */
export interface IncidentNode {
  readonly system: ActorSystem;
  readonly cluster: Cluster;
  readonly runs: ShardedRuns;
  readonly pool: pg.Pool;
  /** The journal, untagged, for projections. */
  readonly persistence: Persistence;
  /** This incarnation, `<address>#<uid>`. */
  readonly node: string;
  /** Leaves the cluster gracefully, handing off its runs, then closes the pool. */
  readonly stop: () => Promise<void>;
}

/** Joins the cluster, and resolves once this process is in it. */
export async function startNode(env: NodeEnv, opts: { host: boolean }): Promise<IncidentNode> {
  const pool = new pg.Pool({ connectionString: env.postgresUrl, max: 20 });
  pool.on('error', (error) => {
    emit({ ev: 'log', level: 'error', msg: 'postgres pool error', error: describeError(error) });
  });
  const persistence = postgresPersistence({ pool, schema: env.schema });
  const shards = postgresShardStore({ pool, schema: env.schema });
  // All three are safe on every start, from every process at once.
  await persistence.setup();
  await shards.setup();
  await setupTables(pool, env.schema);

  const system = createActorSystem({ name: env.clusterName, logger: jsonLogger });
  emitEvents(system);
  const cluster = joinCluster(system, {
    name: env.clusterName,
    transport: tcpTransport({
      port: env.port,
      host: env.host,
      advertise: env.advertise,
      secret: env.secret,
    }),
    seeds: env.seeds,
    shards,
    ...(env.clusterTimings as Partial<ClusterOptions>),
  });
  const node = `${cluster.self.address}#${String(cluster.self.uid)}`;

  const call = (kind: 'model' | 'tool', key: string, fields: Record<string, unknown>) =>
    recordCall(pool, env.schema, { key, kind, root: rootOf(key), node }).then(() => {
      emit({ ev: 'call', kind, key, run: rootOf(key), node, ...fields });
    });
  const models = pacedModels({
    pace: env.pace,
    onStart: (c) => call('model', `${c.runId}:model:${String(c.step)}`, { agent: c.agent }),
    onAnswer: (c) => {
      emit({ ev: 'answered', key: `${c.runId}:model:${String(c.step)}`, node, ms: c.ms });
    },
  });
  const tools = incidentTools({
    before: (name, _signal, key) => call('tool', key, { tool: name }),
    sendPage: async (page) => {
      await sendPage(pool, env.schema, { ...page, node });
      emit({ ev: 'page', key: page.idempotencyKey, run: rootOf(page.idempotencyKey), node });
    },
  });
  const { triage } = incidentAgents({
    models,
    tools,
    persistence: tagWithNode(persistence, node),
  });
  const runs = shardRuns(cluster, triage, {
    shardCount: env.shardCount,
    host: opts.host,
    ...(env.runsTimings as Partial<ShardRunsOptions>),
  });

  // A node that learns it was downed, or downs itself on the smaller side of a partition, has
  // already left (Troupe's decisions 0028 and 0042). It can only come back as a new incarnation,
  // so the process ends, and whatever runs it starts it again.
  system.events.subscribe((event) => {
    if (
      event.type === 'memberDown' &&
      event.address === cluster.self.address &&
      event.uid === cluster.self.uid
    ) {
      emit({ ev: 'downed', node });
      void system.terminate().finally(() => process.exit(1));
    }
  });

  await cluster.whenUp;
  emit({ ev: 'up', node, host: opts.host });

  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      emit({ ev: 'leaving', node });
      // Leaves the cluster first, handing every shard off, each run once its calls have finished
      // (decision 0022).
      await system.terminate();
      await pool.end();
      emit({ ev: 'left', node });
    })());
  return { system, cluster, runs, pool, persistence, node, stop };
}

/** Stops gracefully on SIGTERM or SIGINT, then exits. */
export function stopOnSignals(stop: () => Promise<void>): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stop().then(
        () => process.exit(0),
        (error: unknown) => {
          emit({ ev: 'log', level: 'error', msg: 'stop failed', error: describeError(error) });
          process.exit(1);
        },
      );
    });
  }
}
