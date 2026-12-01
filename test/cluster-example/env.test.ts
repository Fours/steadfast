import { describe, expect, it } from 'vitest';
import { dispatcherEnv, nodeEnv, runIdOf } from '../../examples/cluster/env.ts';

describe("the cluster example's environment", () => {
  it('needs a secret, and defaults the rest', () => {
    expect(() => nodeEnv({})).toThrow('CLUSTER_SECRET must be set');
    const env = nodeEnv({ CLUSTER_SECRET: 's' });
    expect(env).toMatchObject({
      port: 2552,
      advertise: '127.0.0.1:2552',
      seeds: ['127.0.0.1:2552'],
      schema: 'steadfast',
      shardCount: 64,
      pace: 1,
      clusterTimings: {},
      runsTimings: {},
    });
  });

  it("splits TIMINGS between joinCluster and shardRuns, and refuses a key it doesn't know", () => {
    const env = nodeEnv({
      CLUSTER_SECRET: 's',
      TIMINGS: JSON.stringify({ heartbeatMs: 100, watchMs: 3_000, handoffMs: 3_000 }),
    });
    expect(env.clusterTimings).toEqual({ heartbeatMs: 100 });
    expect(env.runsTimings).toEqual({ watchMs: 3_000, handoffMs: 3_000 });
    expect(() => nodeEnv({ CLUSTER_SECRET: 's', TIMINGS: '{"rebalanceMs":1}' })).toThrow(
      'unknown key: rebalanceMs',
    );
    expect(() => nodeEnv({ CLUSTER_SECRET: 's', TIMINGS: '[]' })).toThrow('JSON object');
  });

  it('refuses a schema it would have to quote, and a pace that is not positive', () => {
    expect(() => nodeEnv({ CLUSTER_SECRET: 's', TROUPE_SCHEMA: 'a"; DROP' })).toThrow(
      'TROUPE_SCHEMA',
    );
    expect(() => nodeEnv({ CLUSTER_SECRET: 's', PACE: '0' })).toThrow('PACE');
    expect(() => nodeEnv({ CLUSTER_SECRET: 's', SHARD_COUNT: '-1' })).toThrow('SHARD_COUNT');
  });

  it("reads the dispatcher's runs, rate and approvals", () => {
    expect(dispatcherEnv({ CLUSTER_SECRET: 's' })).toMatchObject({
      runs: 1_000,
      firstRun: 1,
      startRate: 0,
      approveMs: 1_000,
      exitWhenDone: false,
    });
    expect(
      dispatcherEnv({ CLUSTER_SECRET: 's', RUNS: '30', START_RATE: '20', EXIT_WHEN_DONE: '1' }),
    ).toMatchObject({ runs: 30, startRate: 20, exitWhenDone: true });
    expect(() => dispatcherEnv({ CLUSTER_SECRET: 's', RUNS: '0' })).toThrow('RUNS');
    expect(runIdOf(42)).toBe('incident-42');
  });
});
