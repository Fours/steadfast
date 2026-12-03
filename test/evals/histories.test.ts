// Milestone 6, T5: what a run does doesn't change when its code moves. The histories of the
// example's rehearsal, seeds 1 to 1,000 of each case, on one node and on three, hash to what was
// recorded in test/fixtures/histories.json before the complex functions were split.
//
//   npm test                     every case on one node, and the approved case's seeds 1 to 25 on three
//   npm run test:histories       every set, three nodes' 1,000 seeds included (CI's histories job)
//   npm run histories:record     every set, written to the fixture
//
// A change that means to change what a run does, such as when it journals an event, records the
// hashes again in the commit that makes it, and says why.

import { describe, expect, it } from 'vitest';
import {
  FULL_SETS,
  hashHistories,
  QUICK_SETS,
  recordedHashes,
  setScenario,
  writeHashes,
  type HistorySet,
} from '../helpers/history-hash.ts';

const mode = process.env.STEADFAST_HISTORIES;

/** The sets this run checks or records: the full ones, then any quick one they don't cover. */
const sets: readonly HistorySet[] =
  mode === undefined
    ? QUICK_SETS
    : [...FULL_SETS, ...QUICK_SETS.filter((q) => !FULL_SETS.some((f) => f.key === q.key))];

// Three nodes run about 0.1 s a seed on a laptop, the timed-out case three times that, and more
// than ten times as long under coverage on CI's runners.
const timeout = (set: HistorySet): number => (set.nodes === 1 ? 120_000 : set.seeds * 10_000);

if (mode === 'record') {
  describe('recording the histories', () => {
    it(
      'hashes every set and writes them to the fixture',
      async () => {
        const hashes: Record<string, string> = {};
        for (const set of sets) hashes[set.key] = await hashHistories(setScenario(set), set.seeds);
        writeHashes(hashes);
      },
      sets.reduce((ms, set) => ms + timeout(set), 0),
    );
  });
} else {
  describe("the example's rehearsal, seed by seed", () => {
    const recorded = recordedHashes();
    for (const set of sets) {
      it(
        `${set.key}: the histories hash to what was recorded`,
        async () => {
          expect(recorded[set.key], 'recorded').toBeDefined();
          expect(await hashHistories(setScenario(set), set.seeds)).toBe(recorded[set.key]);
        },
        timeout(set),
      );
    }
  });
}
