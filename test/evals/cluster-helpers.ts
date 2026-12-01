// Shared setup for rehearsals on a cluster (milestone 5, T5, decision 0023): three nodes and 30
// copies of a recorded tree a seed, and the check each recorded case runs on its seeds. Each case
// has a file of its own, so the three run side by side. CI runs fewer seeds than the 200 a case
// that `npm run rehearse -- --nodes 3` runs, since 200 would add minutes to every push; 0023's
// Evidence records the full run.

import { rehearse } from '@kylewillett/troupe/rehearsal';
import { expect } from 'vitest';
import type { CaseName } from '../../examples/incident-triage/evals/cases.ts';
import { caseScenario, loadCase } from './rehearsal-helpers.ts';

/** The cluster each case is rehearsed on. */
export const CLUSTER = { nodes: 3, runs: 30 } as const;

/** How many seeds each case's plans are drawn from, to see every kind of fault drawn. */
export const CLUSTER_SEEDS = 200;

/**
 * How many seeds each case is rehearsed on in `npm test`, by its cost: timed-out waits ten
 * minutes for its approval, so a seed of it is three times as long.
 */
export const CI_SEEDS: Readonly<Record<CaseName, number>> = {
  '4211-approved': 50,
  '4211-denied': 50,
  '4211-timed-out': 20,
};

/** A case's scenario on the cluster. */
export function clusterCase(name: CaseName, options: Parameters<typeof caseScenario>[1] = {}) {
  return caseScenario(loadCase(name), { ...CLUSTER, ...options });
}

/** Checks a case holds on every seed, the same each time it's run. */
export async function holdsOnSeeds(name: CaseName): Promise<void> {
  const report = await rehearse(clusterCase(name), {
    seeds: { from: 1, count: CI_SEEDS[name] },
    determinismEvery: 10,
    maxShrinkRuns: 50,
  });
  expect(report.failures).toEqual([]);
  expect(report.failing).toEqual({});
  expect(report.nondeterministic).toEqual([]);
  expect(report.seeds).toBe(CI_SEEDS[name]);
}
