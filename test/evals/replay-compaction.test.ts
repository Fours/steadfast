// Milestone 7, T2: replay of runs that compact (decision 0034). A summary's call is answered from
// the recording's `transcriptCompacted`, as a step's call is from its `modelResponded`, so a
// compacted recording replays to its end with no model calls. An agent whose `context` would now
// compact elsewhere leaves with a `compaction` divergence, and `assume: ['compaction']` replays it
// compacting where the recording did.

import { beforeAll, describe, expect, it } from 'vitest';
import {
  foldRecording,
  replay,
  type Divergence,
  type Recording,
  type ReplayResult,
} from '../../src/evals/index.ts';
import type { RunEvent } from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';
import {
  COMPACTING_RUN_ID,
  compactingAgents,
  compactingCase,
  LEAD_COMPACT_AT,
  recordCompactingCase,
  type CaseContext,
} from './compacting-case.ts';

const SUB_RUN = `${COMPACTING_RUN_ID}/2.0`;

let recording: Recording;
beforeAll(async () => {
  recording = await compactingCase();
});

/** Replays `rec` against the case's agents with `context`, and checks nothing called a model. */
async function replayWith(
  rec: Recording,
  context?: CaseContext,
  assume?: Parameters<typeof replay>[2],
): Promise<ReplayResult> {
  const { agents, models } = compactingAgents(context);
  const result = await replay(rec, agents, assume);
  for (const model of models) expect(model.requests).toEqual([]);
  return result;
}

function divergenceOf(result: ReplayResult): Divergence {
  if (result.kind !== 'diverged') throw new Error(`expected a divergence, got ${result.kind}`);
  return result.reason;
}

/** A run's events of `type`, from a recording. */
function eventsOf(rec: Recording, runId: string, type: RunEvent['type']): RunEvent[] {
  const run = rec.runs.find((r) => r.runId === runId);
  return (run?.events ?? []).map((e) => e.event).filter((e) => e.type === type);
}

/** A recording's journals without their timestamps, which a replay may space differently. */
function journals(rec: Recording): unknown {
  return rec.runs.map((r) => ({ runId: r.runId, events: r.events.map((e) => e.event) }));
}

describe('replaying a compacted recording', () => {
  it('keeps each agent’s context in the recording', () => {
    expect(recording.agents.map((a) => [a.name, a.context])).toEqual([
      ['lead', { compactAt: LEAD_COMPACT_AT }],
      ['digger', { compactAt: 1_500 }],
    ]);
    const timeline = foldRecording(recording, COMPACTING_RUN_ID);
    expect(timeline.compactions.map((c) => [c.step, c.replaced])).toEqual([
      [2, 3],
      [3, 3],
      [5, 5],
    ]);
  });

  it('replays to the same end, compacting where the recording did, with no model calls', async () => {
    const result = await replayWith(recording);
    expect(result.kind).toBe('matched');
    if (result.kind !== 'matched') return;
    expect(result.assumed).toEqual([]);
    expect(result.report.outcome).toBe('completed');
    expect(result.timeline.compactions.map((c) => c.step)).toEqual([2, 3, 5]);
    expect(journals(result.recording)).toEqual(journals(recording));
  });

  it('replays a summary that failed an attempt, counting it apart from the step', async () => {
    const failing = await recordCompactingCase({ firstSummary: 'callsTool' });
    const failed = eventsOf(failing, COMPACTING_RUN_ID, 'attemptFailed');
    expect(failed).toEqual([
      expect.objectContaining({ step: 2, compacting: true, target: { kind: 'model' } }),
    ]);
    const result = await replayWith(failing);
    expect(result.kind).toBe('matched');
    if (result.kind !== 'matched') return;
    expect(journals(result.recording)).toEqual(journals(failing));
    expect(result.timeline.compactions[0]?.attempts).toHaveLength(1);
  });

  it('replays a run that a summary failed outright, to the same failure', async () => {
    const refused = await recordCompactingCase({ firstSummary: 'refused' });
    const ending = foldRecording(refused, COMPACTING_RUN_ID).state;
    expect(ending.text).toBe('The compaction before step 2 failed: No summaries');
    const result = await replayWith(refused);
    expect(result.kind).toBe('matched');
    if (result.kind !== 'matched') return;
    expect(result.report).toMatchObject({ outcome: 'failed', text: ending.text });
    expect(journals(result.recording)).toEqual(journals(refused));
  });
});

describe('an agent that compacts elsewhere', () => {
  it('leaves where the recording compacted and the run now doesn’t', async () => {
    const result = await replayWith(recording, { lead: { compactAt: 3_000 } });
    expect(result).toMatchObject({ kind: 'diverged', runId: COMPACTING_RUN_ID, step: 2, via: [] });
    expect(divergenceOf(result)).toEqual({
      kind: 'compaction',
      message: "the recording compacted before step 2, and the run now doesn't",
      recorded: 2,
    });
  });

  it('leaves where the run now compacts and the recording didn’t, naming its next one', async () => {
    // 900 tokens at step 3 now reach it, so the run compacts before step 4 too.
    const result = await replayWith(recording, { lead: { compactAt: 800 } });
    expect(result).toMatchObject({ kind: 'diverged', runId: COMPACTING_RUN_ID, step: 4 });
    expect(divergenceOf(result)).toEqual({
      kind: 'compaction',
      message: 'the run now compacts before step 4, and the recording compacted before step 5',
      recorded: 5,
      now: 4,
    });
  });

  it('leaves at the first compaction when the agent no longer has a context', async () => {
    const result = await replayWith(recording, { lead: null });
    expect(result).toMatchObject({ kind: 'diverged', step: 2 });
    expect(divergenceOf(result)).toMatchObject({ kind: 'compaction', recorded: 2 });
  });

  it('leaves in the sub-run when the sub-agent’s context changed', async () => {
    const result = await replayWith(recording, { digger: { compactAt: 1_900 } });
    expect(result).toMatchObject({
      kind: 'diverged',
      runId: SUB_RUN,
      step: 2,
      via: [{ runId: COMPACTING_RUN_ID, step: 2 }],
    });
    expect(divergenceOf(result)).toMatchObject({ kind: 'compaction', recorded: 2 });
  });

  it('leaves when an agent compacts and its recording never did', async () => {
    const plain = await recordCompactingCase({ context: { lead: null, digger: null } });
    expect(plain.agents.map((a) => a.context)).toEqual([undefined, undefined]);
    const result = await replayWith(plain);
    expect(result).toMatchObject({ kind: 'diverged', runId: COMPACTING_RUN_ID, step: 2 });
    expect(divergenceOf(result)).toEqual({
      kind: 'compaction',
      message: "the run now compacts before step 2, and the recording didn't compact there",
      now: 2,
    });
    const assumed = await replayWith(plain, undefined, { assume: ['compaction'] });
    expect(assumed).toMatchObject({ kind: 'matched', assumed: ['compaction'] });
    if (assumed.kind === 'matched') expect(assumed.timeline.compactions).toEqual([]);
  });

  it.each<[string, CaseContext]>([
    ['a higher compactAt', { lead: { compactAt: 3_000 } }],
    ['a lower compactAt', { lead: { compactAt: 800 } }],
    ['no context', { lead: null }],
    ['the sub-agent’s', { digger: { compactAt: 1_900 } }],
  ])('carries on past %s with assume, compacting where the recording did', async (_, context) => {
    const result = await replayWith(recording, context, { assume: ['compaction'] });
    expect(result).toMatchObject({ kind: 'matched', assumed: ['compaction'] });
    if (result.kind !== 'matched') return;
    expect(result.report.outcome).toBe('completed');
    expect(result.timeline.compactions.map((c) => c.step)).toEqual([2, 3, 5]);
    expect(journals(result.recording)).toEqual(journals(recording));
  });

  it('needs no assumption when only the agent’s own context is the same', async () => {
    const result = await replayWith(recording, undefined, { assume: ['compaction'] });
    expect(result).toMatchObject({ kind: 'matched', assumed: [] });
  });

  it('leaves as a changed model when the summarizer changed', async () => {
    const summarizer = scriptedModel([], { name: 'scripted-cheap' });
    const context = { lead: { compactAt: LEAD_COMPACT_AT, summarizer } };
    const result = await replayWith(recording, context);
    expect(result).toMatchObject({ kind: 'diverged', step: 2 });
    expect(divergenceOf(result)).toEqual({
      kind: 'model',
      message: 'the summarizer is now scripted-cheap, not scripted-lead',
      recorded: 'scripted-lead',
      now: 'scripted-cheap',
    });
    const assumed = await replayWith(recording, context, { assume: ['model'] });
    expect(assumed).toMatchObject({ kind: 'matched', assumed: ['model'] });
    expect(summarizer.requests).toEqual([]);
  });
});
