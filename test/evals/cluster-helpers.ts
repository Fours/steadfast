// Shared setup for rehearsals on a cluster (milestone 5, T5, decision 0023): three nodes and 30
// copies of a recorded tree a seed, and the check each recorded case runs on its seeds. Each case
// has a file of its own, so the three run side by side. CI runs fewer seeds than the 200 a case
// that `npm run rehearse -- --nodes 3` runs, since 200 would add minutes to every push; 0023's
// Evidence records the full run.

import { rehearse, replay } from '@kylewillett/troupe/rehearsal';
import { expect } from 'vitest';
import type { CaseName } from '../../examples/incident-triage/evals/cases.ts';
import { CLUSTER_INVARIANTS } from '../../src/evals/cluster-invariants.ts';
import { INVARIANTS } from '../../src/evals/invariants.ts';
import type { RehearsalFaults } from '../../src/evals/rehearse-run.ts';
import { CLUSTER_PLANTS, type ClusterPlant } from '../../src/internal/plants.ts';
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
  '4211-approved': 25,
  '4211-denied': 25,
  '4211-timed-out': 10,
};

/** How many seeds a planted bug must be found within. */
export const PLANT_SEEDS = 500;

const ALL: readonly string[] = [...INVARIANTS, ...CLUSTER_INVARIANTS];

/**
 * Hunts a planted bug on the approved case, with `faults` in place of every kind if given, and
 * checks the invariant named for it finds it within {@link PLANT_SEEDS}, its shrunk line replays
 * it, and the same plan without the bug keeps that invariant.
 */
export async function huntPlant(plant: ClusterPlant, faults?: RehearsalFaults): Promise<void> {
  const invariant = CLUSTER_PLANTS[plant];
  const options = faults === undefined ? {} : { faults };
  const planted = clusterCase('4211-approved', { ...options, plant });
  const report = await rehearse(planted, {
    seeds: { from: 1, count: PLANT_SEEDS },
    ignore: ALL.filter((i) => i !== invariant),
    maxFailures: 1,
    // Shrinking reruns whole seeds of 30 runs. A few dozen show it shrinks and replays, and CI's
    // runners can't afford the hundreds a smallest plan can take.
    maxShrinkRuns: 30,
  });
  const [failure] = report.failures;
  expect(failure, `${plant} wasn't found in ${String(PLANT_SEEDS)} seeds`).toBeDefined();
  if (failure === undefined) return;
  expect(failure.invariant).toBe(invariant);
  expect(failure.shrunk.plan.length).toBeLessThanOrEqual(failure.plan.length);

  const again = await replay(planted, failure.replay);
  expect(again.reproduced, again.message).toBe(true);
  expect(again.found?.invariant).toBe(invariant);

  const baseline = await clusterCase('4211-approved', options).run({
    seed: failure.seed,
    plan: failure.shrunk.plan,
    untilMs: failure.shrunk.untilMs,
  });
  expect(baseline.violations.filter((v) => v.invariant === invariant)).toEqual([]);
}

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
