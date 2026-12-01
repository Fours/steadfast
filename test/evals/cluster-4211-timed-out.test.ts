// Milestone 5, T5: incident 4211 timed-out on three nodes, 30 runs a seed, under every
// fault kind, Rehearsal's and Steadfast's (decision 0023). CI runs its count of seeds, and
// `npm run rehearse -- --nodes 3` runs 200. determinismEvery runs every tenth seed twice and
// compares the two histories.

import { describe, it } from 'vitest';
import { CI_SEEDS, holdsOnSeeds } from './cluster-helpers.ts';

describe('incident 4211 timed-out on three nodes', () => {
  it(`holds on ${String(CI_SEEDS['4211-timed-out'])} seeds of 30 runs, the same each time it’s run`, async () => {
    await holdsOnSeeds('4211-timed-out');
  }, 300_000);
});
