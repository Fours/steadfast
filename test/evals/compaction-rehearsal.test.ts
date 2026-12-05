// Milestone 7, T2: a tree that compacts, rehearsed under faults (decision 0034). Seeds 1 to 1,000
// keep every invariant, `compactsCleanly` among them, on one node and on three, and the plan's
// faults land on summaries too: a summary that fails an attempt is retried, and one a kill cuts
// off is asked again on recovery.
//
//   npm test                   one node's 1,000 seeds, and three nodes' first 25
//   npm run test:histories     three nodes' 1,000 too (CI's histories job)

import { rehearse, type History } from '@kylewillett/troupe/rehearsal';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Recording } from '../../src/evals/index.ts';
import { rehearseRun } from '../../src/evals/rehearse-run.ts';
import type { RunEvent } from '../../src/index.ts';
import { COMPACTING_RUN_ID, compactingAgents, compactingCase } from './compacting-case.ts';
import { journalOf, notesOf } from './rehearsal-helpers.ts';

const full = process.env.STEADFAST_HISTORIES !== undefined;
const ONE_NODE_SEEDS = 1_000;
const THREE_NODE_SEEDS = full ? 1_000 : 25;
const LEAD_STREAM = `run-lead-${COMPACTING_RUN_ID}`;

let recording: Recording;
beforeAll(async () => {
  recording = await compactingCase();
});

function scenario(nodes: number) {
  return rehearseRun({ recording, agents: compactingAgents().agents, nodes });
}

describe('a tree that compacts, rehearsed', () => {
  it(`holds on seeds 1 to ${String(ONE_NODE_SEEDS)} on one node`, async () => {
    const report = await rehearse(scenario(1), {
      seeds: { from: 1, count: ONE_NODE_SEEDS },
      maxShrinkRuns: 50,
    });
    expect(report.failures).toEqual([]);
    expect(report.failing).toEqual({});
    expect(report.seeds).toBe(ONE_NODE_SEEDS);
  }, 300_000);

  it(
    `holds on seeds 1 to ${String(THREE_NODE_SEEDS)} on three nodes`,
    async () => {
      const report = await rehearse(scenario(3), {
        seeds: { from: 1, count: THREE_NODE_SEEDS },
        maxShrinkRuns: 50,
      });
      expect(report.failures).toEqual([]);
      expect(report.failing).toEqual({});
      expect(report.seeds).toBe(THREE_NODE_SEEDS);
    },
    THREE_NODE_SEEDS * 10_000,
  );

  // A partition and a reset lost a copy's `approvalRequested` progress, which is told once, so the
  // dispatcher never decided it and the run waited for good. It now decides, every 10 s, the
  // recorded approvals of each copy it hasn't heard report (decision 0034).
  it('decides an approval whose request a partition lost: seed 973 on three nodes', async () => {
    const report = await rehearse(scenario(3), {
      seeds: { from: 973, count: 1 },
      maxShrinkRuns: 0,
    });
    expect(report.failing).toEqual({});
  });

  it('lands faults and kills on summaries, which are retried and asked again', async () => {
    const s = scenario(1);
    let failed = 0;
    let askedAgain = 0;
    let completed = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const { history } = await s.run({ seed });
      const events = journalOf(history, LEAD_STREAM);
      if (events.some((e) => e.type === 'attemptFailed' && e.compacting === true)) failed++;
      if (summaryAskedByTwoIncarnations(history)) askedAgain++;
      // A seed that ends as recorded compacts where the recording did. One whose restart was cut
      // off tells the model it may have run, and goes its own way from there (decision 0003).
      const finished = events.at(-1);
      if (finished?.type === 'runFinished' && finished.outcome === 'completed') {
        expect(compactedBefore(events), `seed ${String(seed)}`).toEqual([2, 3, 5]);
        completed++;
      }
    }
    expect(completed).toBeGreaterThan(150);
    expect(failed).toBeGreaterThan(0);
    expect(askedAgain).toBeGreaterThan(0);
  }, 120_000);
});

/** The steps the run compacted before, in order. */
function compactedBefore(events: readonly RunEvent[]): number[] {
  return events.flatMap((e) => (e.type === 'transcriptCompacted' ? [e.step] : []));
}

/** Whether one summary was asked for by two incarnations: a kill cut the first off. */
function summaryAskedByTwoIncarnations(history: History): boolean {
  const askedBy = new Map<string, Set<number>>();
  for (const n of notesOf(history, 'modelCall')) {
    const data = n.data as { runId: string; step: number; compacting?: true };
    if (data.compacting !== true) continue;
    const call = `${data.runId} ${String(data.step)}`;
    const incs = askedBy.get(call) ?? new Set<number>();
    incs.add(n.inc);
    askedBy.set(call, incs);
  }
  return [...askedBy.values()].some((incs) => incs.size > 1);
}
