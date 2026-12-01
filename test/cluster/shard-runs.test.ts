// Milestone 5, T2: shardRuns checks what it's given at once (AGENTS.md: invalid options throw
// when they're passed in), and registers the type it says. A cluster that records `sharding.init`
// stands in for Troupe's, since what's checked here happens before Troupe is asked anything.

import type { ActorRef } from '@kylewillett/troupe';
import type { Cluster, EntityTypeOptions } from '@kylewillett/troupe/cluster';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { shardRuns, type ShardedRuns } from '../../src/cluster/index.ts';
import { agent, type RunMsg } from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';

const triage = agent({
  name: 'triage',
  model: scriptedModel([]),
  system: 'You triage production incidents.',
  persistence: inMemoryPersistence({ clock: () => 0 }),
});

function fakeCluster(): { cluster: Cluster; inits: EntityTypeOptions<unknown, unknown>[] } {
  const inits: EntityTypeOptions<unknown, unknown>[] = [];
  const cluster = {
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
  return { cluster, inits };
}

describe('shardRuns', () => {
  it('registers a remembered type named for the agent, with the run’s backoff', () => {
    const { cluster, inits } = fakeCluster();
    const runs = shardRuns(cluster, triage);
    expect(runs.type).toBe('run-triage');
    expect(inits).toHaveLength(1);
    expect(inits[0]).toMatchObject({ type: 'run-triage', remember: true });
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
    bad(() => shardRuns(cluster, triage, { host: 'yes' as never })).toThrow(
      /host must be a boolean/,
    );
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
