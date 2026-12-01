// Milestone 5, T5: each bug planted on a cluster is found by the invariant named for it, within 500
// seeds of three nodes and 30 runs (decision 0023), as milestone 4's are on one. The hunt fails
// seeds only on the bug's invariant, the shrunk plan replays from its line and breaks it again,
// and the same seed, plan and end without the bug keep it. `forget-runs` has a file of its own.

import { describe, it } from 'vitest';
import { CLUSTER_PLANTS, type ClusterPlant } from '../../src/internal/plants.ts';
import { huntPlant } from './cluster-helpers.ts';

const HERE: readonly ClusterPlant[] = ['no-renewal', 'start-again', 'drop-on-handoff'];

describe('planted bugs on a cluster', () => {
  it.each(HERE.map((p) => [p, CLUSTER_PLANTS[p]] as const))(
    '%s is found by %s, and its shrunk line replays it',
    async (plant) => {
      await huntPlant(plant);
    },
    300_000,
  );
});
