// Milestone 5, T2 and T3: shardRuns and its handle check what they're given at once (AGENTS.md:
// invalid options throw when they're passed in), and shardRuns registers the type it says. A
// cluster that records `sharding.init` and its system's spawns stands in for Troupe's, since what's
// checked here happens before Troupe is asked anything.

import type { ActorRef } from '@kylewillett/troupe';
import type { Cluster, EntityTypeOptions } from '@kylewillett/troupe/cluster';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  shardRuns,
  type ClusterRunHandle,
  type ClusterStartOptions,
  type ShardedRuns,
} from '../../src/cluster/index.ts';
import {
  agent,
  type DecideReply,
  type Decision,
  type RunMsg,
  type RunReport,
} from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';

const triage = agent({
  name: 'triage',
  model: scriptedModel([]),
  system: 'You triage production incidents.',
  persistence: inMemoryPersistence({ clock: () => 0 }),
});

function fakeCluster(): {
  cluster: Cluster;
  inits: EntityTypeOptions<unknown, unknown>[];
  spawns: () => number;
} {
  const inits: EntityTypeOptions<unknown, unknown>[] = [];
  let spawned = 0;
  const cluster = {
    system: {
      spawn() {
        spawned += 1;
        return { path: `/user/helper-${String(spawned)}` };
      },
    },
    sharding: {
      init(opts: EntityTypeOptions<unknown, unknown>) {
        inits.push(opts);
        return {
          type: opts.type,
          shardCount: opts.shardCount ?? 64,
          ref: (id: string) => ({ id }),
        };
      },
    },
  } as unknown as Cluster;
  return { cluster, inits, spawns: () => spawned };
}

describe('shardRuns', () => {
  it('registers a remembered type named for the agent, with the run’s backoff', () => {
    const { cluster, inits } = fakeCluster();
    const runs = shardRuns(cluster, triage);
    expect(runs.type).toBe('run-triage');
    expect(inits).toHaveLength(1);
    expect(inits[0]).toMatchObject({ type: 'run-triage', remember: true });
    // A handoff waits for the run to drain, 30 s, plus a margin for it to stop (decision 0022).
    expect(inits[0]?.handoff).toEqual({ message: { type: 'handoff' }, waitMs: 35_000 });
    expect(inits[0]?.supervision).toBeDefined();
    expect(inits[0]).not.toHaveProperty('shardCount');
    expect(inits[0]).not.toHaveProperty('host');
    expect(Object.isFrozen(runs)).toBe(true);
    expectTypeOf(runs).toEqualTypeOf<ShardedRuns>();
    expectTypeOf(runs.ref('a')).toEqualTypeOf<ActorRef<RunMsg>>();
  });

  it('passes on type, shardCount and host', () => {
    const { cluster, inits } = fakeCluster();
    const runs = shardRuns(cluster, triage, { type: 'incidents', shardCount: 12, host: false });
    expect(runs.type).toBe('incidents');
    expect(inits[0]).toMatchObject({ type: 'incidents', shardCount: 12, host: false });
  });

  it('waits a handoff for handoffMs plus a margin', () => {
    const { cluster, inits } = fakeCluster();
    shardRuns(cluster, triage, { handoffMs: 2_000 });
    expect(inits[0]?.handoff).toEqual({ message: { type: 'handoff' }, waitMs: 7_000 });
  });

  it('makes each entity the run with its id, waiting for a start', () => {
    const { cluster, inits } = fakeCluster();
    shardRuns(cluster, triage);
    const def = inits[0]?.entity('incident-4211');
    expect(def).toBeDefined();
  });

  it('refuses a run id that isn’t an actor name, a sub-run’s included', () => {
    const runs = shardRuns(fakeCluster().cluster, triage);
    expect(runs.ref('incident-4211')).toEqual({ id: 'incident-4211' });
    for (const id of ['incident-4211/1.call_d', '', '-x', 'a b', 'x'.repeat(65), 42]) {
      expect(() => runs.ref(id as string), String(id)).toThrow(TypeError);
    }
    expect(() => runs.ref('a/b')).toThrow(/a run id on a cluster must be an actor name/);
    expect(runs.ref('x'.repeat(64))).toEqual({ id: 'x'.repeat(64) });
  });

  it('throws at once for a bad cluster, agent or option', () => {
    const { cluster } = fakeCluster();
    const bad = (f: () => unknown) => expect(f);
    bad(() => shardRuns({} as Cluster, triage)).toThrow(/cluster must be a Troupe Cluster/);
    // A cluster from Troupe before 1.4.0 doesn't name its system.
    bad(() => shardRuns({ sharding: cluster.sharding } as Cluster, triage)).toThrow(
      /Troupe 1\.4\.0 or later/,
    );
    bad(() => shardRuns(undefined as unknown as Cluster, triage)).toThrow(TypeError);
    bad(() => shardRuns(cluster, { ...triage })).toThrow(/agent must be made by agent\(\)/);
    bad(() => shardRuns(cluster, triage, null as never)).toThrow(/options must be an object/);
    bad(() => shardRuns(cluster, triage, { shards: 3 } as never)).toThrow(
      /unknown option "shards"/,
    );
    bad(() => shardRuns(cluster, triage, { type: 'a/b' })).toThrow(/type must be an actor name/);
    bad(() => shardRuns(cluster, triage, { type: 7 as never })).toThrow(TypeError);
    bad(() => shardRuns(cluster, triage, { shardCount: 0 })).toThrow(RangeError);
    bad(() => shardRuns(cluster, triage, { shardCount: 1.5 })).toThrow(RangeError);
    bad(() => shardRuns(cluster, triage, { idleMs: -1 })).toThrow(/idleMs must be a positive/);
    bad(() => shardRuns(cluster, triage, { handoffMs: 0 })).toThrow(/handoffMs must be a positive/);
    bad(() => shardRuns(cluster, triage, { handoffMs: 2.5 })).toThrow(RangeError);
    bad(() => shardRuns(cluster, triage, { host: 'yes' as never })).toThrow(
      /host must be a boolean/,
    );
    bad(() => shardRuns(cluster, triage, { watchMs: 0 })).toThrow(/watchMs must be a positive/);
    bad(() => shardRuns(cluster, triage, { timeoutMs: 2.5 })).toThrow(
      /timeoutMs must be a positive/,
    );
  });

  it('its handle throws at once for a bad run id, option or decision, and starts nothing', () => {
    const { cluster, spawns } = fakeCluster();
    const runs = shardRuns(cluster, triage);
    const bad = (f: () => unknown) => expect(f);
    const decision: Decision = { runId: 'incident-4211/1.0', callId: 'c', approved: true, by: 'x' };
    bad(() => runs.start('a b', { input: 'x' })).toThrow(/must be an actor name/);
    bad(() => runs.start('incident-4211', null as never)).toThrow(/options must be an object/);
    bad(() => runs.start('incident-4211', { input: 3 as never })).toThrow(/input must be a string/);
    bad(() => runs.start('incident-4211', { input: 'x', when: 1 } as never)).toThrow(
      /unknown option "when"/,
    );
    bad(() => runs.start('incident-4211', { input: 'x', limits: { maxTokens: -1 } })).toThrow(
      /maxTokens/,
    );
    bad(() => runs.start('incident-4211', { input: 'x', onProgress: 'log' as never })).toThrow(
      /onProgress must be a function/,
    );
    bad(() => runs.follow('incident-4211/1.0')).toThrow(/must be an actor name/);
    bad(() => runs.follow('incident-4211', { input: 'x' } as never)).toThrow(
      /unknown option "input"/,
    );
    bad(() => runs.decide({ ...decision, approved: 'yes' as never })).toThrow(/approved/);
    bad(() => runs.decide({ ...decision, runId: '-bad/1.0' })).toThrow(/must be an actor name/);
    bad(() => runs.cancel(7 as never, 'x')).toThrow(/runId must be a string/);
    bad(() => runs.cancel('incident-4211', 7 as never)).toThrow(/reason must be a string/);
    bad(() => runs.cancel('/1.0', 'x')).toThrow(/must be an actor name/);
    expect(spawns()).toBe(0);

    const handle = runs.follow('incident-4211');
    expect(spawns()).toBe(1);
    bad(() => handle.cancel('x', 5 as never)).toThrow(/runId must be a string/);
    expect(spawns()).toBe(1);
  });

  it('types the handle', () => {
    expectTypeOf<ShardedRuns['start']>().parameters.toEqualTypeOf<[string, ClusterStartOptions]>();
    expectTypeOf<ShardedRuns['start']>().returns.toEqualTypeOf<ClusterRunHandle>();
    expectTypeOf<ShardedRuns['follow']>().returns.toEqualTypeOf<ClusterRunHandle>();
    expectTypeOf<ClusterRunHandle['done']>().toEqualTypeOf<Promise<RunReport>>();
    expectTypeOf<ShardedRuns['decide']>().parameter(0).toEqualTypeOf<Decision>();
    expectTypeOf<ShardedRuns['decide']>().returns.toEqualTypeOf<Promise<DecideReply>>();
    expectTypeOf<ShardedRuns['cancel']>().returns.toEqualTypeOf<Promise<void>>();
    expectTypeOf<ClusterRunHandle['cancel']>().returns.toEqualTypeOf<Promise<void>>();
  });

  it('asks for a type when the agent’s name is too long for the default', () => {
    const long = agent({
      name: 'a'.repeat(64),
      model: scriptedModel([]),
      system: '',
      persistence: inMemoryPersistence({ clock: () => 0 }),
    });
    expect(() => shardRuns(fakeCluster().cluster, long)).toThrow(/give a type/);
    expect(shardRuns(fakeCluster().cluster, long, { type: 'long' }).type).toBe('long');
  });
});
