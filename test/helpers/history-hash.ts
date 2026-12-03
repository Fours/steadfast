// What a run does, as a hash (milestone 6, T5): the histories of the example's rehearsal, seed by
// seed, on one node and on three. Recorded before the complex functions were split, so a split
// that changes what any seed's run does, down to one byte of its history, fails a test.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Scenario } from '@kylewillett/troupe/rehearsal';
import { CASES, type CaseName } from '../../examples/incident-triage/evals/cases.ts';
import { caseScenario, loadCase } from '../evals/rehearsal-helpers.ts';

/** One set of seeds of one case, on a number of nodes, whose histories are hashed together. */
export interface HistorySet {
  /** Its key in the fixture. */
  readonly key: string;
  /** The recorded case it rehearses. */
  readonly name: CaseName;
  /** How many nodes: 1 is milestone 4's scenario, 3 is `npm run rehearse -- --nodes 3`'s. */
  readonly nodes: 1 | 3;
  /** The last seed, from seed 1. */
  readonly seeds: number;
}

/** Every case on one node, then on three, seeds 1 to 1,000 each. */
export const FULL_SETS: readonly HistorySet[] = ([1, 3] as const).flatMap((nodes) =>
  CASES.map((name) => ({
    key: `${name}, ${String(nodes)} node(s), 1-1000`,
    name,
    nodes,
    seeds: 1000,
  })),
);

/**
 * What `npm test` checks: every case on one node, which takes seconds, and the approved case's
 * first 25 seeds on three. Three nodes take about 0.1 s a seed on a laptop, the timed-out case
 * three times that, and more than ten times as long under coverage on CI's runners, where 100
 * seeds passed 100 s. So the rest of them is `npm run test:histories`, a job of its own in CI.
 */
export const QUICK_SETS: readonly HistorySet[] = [
  ...FULL_SETS.filter((s) => s.nodes === 1),
  { key: '4211-approved, 3 node(s), 1-25', name: '4211-approved', nodes: 3, seeds: 25 },
];

/** The scenario a set's seeds run in: the case's recording, rehearsed as `npm run rehearse` does. */
export function setScenario(set: HistorySet): Scenario {
  return caseScenario(loadCase(set.name), set.nodes === 1 ? {} : { nodes: set.nodes });
}

/**
 * A SHA-256 of the histories `s` runs for seeds 1 to `seeds`, each as its JSON on a line of its
 * own. A history is the same byte for byte from the same seed (Troupe's `Run.history`), so any
 * change to what any seed's run did changes it.
 */
export async function hashHistories(s: Scenario, seeds: number): Promise<string> {
  const hash = createHash('sha256');
  for (let seed = 1; seed <= seeds; seed++) {
    const run = await s.run({ seed });
    hash.update(`${JSON.stringify(run.history)}\n`);
  }
  return hash.digest('hex');
}

const FIXTURE = fileURLToPath(new URL('../fixtures/histories.json', import.meta.url));

/** The recorded hashes, by set. */
export function recordedHashes(): Readonly<Record<string, string>> {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, string>;
}

/** Writes the hashes, by set, in the order given. */
export function writeHashes(hashes: Readonly<Record<string, string>>): void {
  writeFileSync(FIXTURE, `${JSON.stringify(hashes, null, 2)}\n`);
}
