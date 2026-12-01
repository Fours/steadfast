// The /cluster entry point (milestone 5): an agent's runs as sharded entities on Troupe's cluster.
// Runtime-agnostic, as Troupe's own /cluster is: the transport and the stores come from Troupe.
export { shardRuns, type ShardedRuns, type ShardRunsOptions } from './shard-runs.js';
