// Milestone 4, T4: each planted bug is found by the invariant named for it, within 500 seeds, as
// Troupe's 0040 finds its own. A bug counts as found by what it breaks: the hunt fails seeds only
// on the bug's invariant, and the same seed, plan and end without the bug keeps it. The shrunk
// plan replays from its line and breaks the same invariant again.

import { rehearse, replay } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { recordCase } from '../../examples/incident-triage/evals/cases.ts';
import type { Recording } from '../../src/evals/index.ts';
import { INVARIANTS } from '../../src/evals/invariants.ts';
import { PLANTS, type Plant } from '../../src/internal/plants.ts';
import type { Agent } from '../../src/index.ts';
import { compactingAgents, compactingCase } from './compacting-case.ts';
import { caseScenario, loadCase } from './rehearsal-helpers.ts';

const SEEDS = 500;
/** `ignore-deadline` needs a deadline that fires: two minutes, with nobody deciding the page. */
const DEADLINE_MS = 120_000;

interface PlantCase {
  readonly recording: Recording;
  readonly deadlineMs?: number;
  /** The agents to rehearse, in place of the example's. */
  readonly agents?: readonly Agent[];
}

async function caseFor(plant: Plant): Promise<PlantCase> {
  // Compacting mid-round needs a tree that compacts (decision 0034).
  if (plant === 'compact-mid-round') {
    return { recording: await compactingCase(), agents: compactingAgents().agents };
  }
  if (plant !== 'ignore-deadline') return { recording: loadCase('4211-approved') };
  return {
    recording: await recordCase('4211-timed-out', { deadlineMs: DEADLINE_MS }),
    deadlineMs: DEADLINE_MS,
  };
}

describe('planted bugs', () => {
  it.each(Object.entries(PLANTS) as [Plant, string][])(
    '%s is found by %s, and its shrunk line replays it',
    async (plant, invariant) => {
      const { recording, deadlineMs, agents } = await caseFor(plant);
      const options = {
        nodes: 1,
        ...(deadlineMs === undefined ? {} : { deadlineMs }),
        ...(agents === undefined ? {} : { agents }),
      };
      const planted = caseScenario(recording, { ...options, plant });
      const report = await rehearse(planted, {
        seeds: { from: 1, count: SEEDS },
        ignore: INVARIANTS.filter((i) => i !== invariant),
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

      // Without the bug, the same seed, plan and end keep the invariant.
      const baseline = await caseScenario(recording, options).run({
        seed: failure.seed,
        plan: failure.shrunk.plan,
        untilMs: failure.shrunk.untilMs,
      });
      expect(baseline.violations.filter((v) => v.invariant === invariant)).toEqual([]);
    },
    60_000,
  );
});
