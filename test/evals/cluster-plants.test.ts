// Milestone 5, T5: each bug planted on a cluster is found by the invariant named for it, within 500
// seeds of three nodes and 30 runs (decision 0023), as milestone 4's are on one. The hunt fails
// seeds only on the bug's invariant, the shrunk plan replays from its line and breaks it again,
// and the same seed, plan and end without the bug keep it.

import { rehearse, replay } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { CLUSTER_INVARIANTS } from '../../src/evals/cluster-invariants.ts';
import { INVARIANTS } from '../../src/evals/invariants.ts';
import { CLUSTER_PLANTS, type ClusterPlant } from '../../src/internal/plants.ts';
import { clusterCase } from './cluster-helpers.ts';

const SEEDS = 500;
const ALL: readonly string[] = [...INVARIANTS, ...CLUSTER_INVARIANTS];

describe('planted bugs on a cluster', () => {
  it.each(Object.entries(CLUSTER_PLANTS) as [ClusterPlant, string][])(
    '%s is found by %s, and its shrunk line replays it',
    async (plant, invariant) => {
      const planted = clusterCase('4211-approved', { plant });
      const report = await rehearse(planted, {
        seeds: { from: 1, count: SEEDS },
        ignore: ALL.filter((i) => i !== invariant),
        maxFailures: 1,
      });
      const [failure] = report.failures;
      expect(failure, `${plant} wasn't found in ${String(SEEDS)} seeds`).toBeDefined();
      if (failure === undefined) return;
      expect(failure.invariant).toBe(invariant);
      expect(failure.shrunk.plan.length).toBeLessThanOrEqual(failure.plan.length);

      const again = await replay(planted, failure.replay);
      expect(again.reproduced, again.message).toBe(true);
      expect(again.found?.invariant).toBe(invariant);

      const baseline = await clusterCase('4211-approved').run({
        seed: failure.seed,
        plan: failure.shrunk.plan,
        untilMs: failure.shrunk.untilMs,
      });
      expect(baseline.violations.filter((v) => v.invariant === invariant)).toEqual([]);
    },
    120_000,
  );
});
