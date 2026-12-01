// Milestone 5, T5: `forget-runs` is found by `failoverWithin` (decision 0023). It only shows when a
// kill strands a run whose handle's renewal comes late, so CI hunts it on plans of kills alone,
// which find it at seed 50 rather than seed 116 with every fault, at a fraction of the cost.
// `npm run rehearse -- --nodes 3 --plant forget-runs` hunts it with every fault.

import { describe, it } from 'vitest';
import { huntPlant } from './cluster-helpers.ts';

describe('planted bugs on a cluster', () => {
  it('forget-runs is found by failoverWithin on kills alone, and its shrunk line replays it', async () => {
    await huntPlant('forget-runs', { only: ['kill'], steps: false });
  }, 300_000);
});
