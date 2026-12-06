// Milestone 7, T5: the run view shows a compacted run. The store carries each run's compactions,
// a run waiting on its summary reads as summarizing, and the timeline's words say what each
// compaction replaced. On the long case's recording, which compacts twice (decision 0033).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createRunStore } from '../../inspector/src/store/store.ts';
import { activityOf } from '../../inspector/src/store/view.ts';
import { changeOf, statusOf } from '../../inspector/src/words.ts';
import { foldRecording, recordedAgents, type Recording } from '../../src/evals/index.ts';
import type { RunEvent } from '../../src/index.ts';

const LONG = new URL(
  '../../examples/incident-triage/evals/recordings/long-investigation.json',
  import.meta.url,
);
const ROOT = 'incident-4318';

function longRecording(): Recording {
  return JSON.parse(readFileSync(LONG, 'utf8')) as Recording;
}

/** The analyst's run: the one that compacts. */
function analystRun(recording: Recording): string {
  const run = recording.runs.find((r) => r.agent === 'log-analyst');
  if (run === undefined) throw new Error('the long case has no analyst run');
  return run.runId;
}

describe('the run view, on a compacted run', () => {
  it("carries the run's compactions, with their summaries, before the steps they came before", async () => {
    const recording = longRecording();
    const agents = recordedAgents(recording);
    const store = createRunStore({
      agents,
      read: (_agent, runId, upTo) => Promise.resolve(foldRecording(recording, runId, upTo)),
    });
    const [triage] = agents;
    if (triage === undefined) throw new Error('the recording has no agents');
    store.add(triage, ROOT);
    store.select(ROOT);
    await store.idle();
    const analyst = analystRun(recording);
    store.select(analyst);
    await store.idle();

    const run = store.view().runs.find((r) => r.runId === analyst);
    const recorded = foldRecording(recording, analyst);
    expect(run?.compactions).toEqual(recorded.compactions);
    expect(run?.compactions.map((c) => c.step)).toEqual([8, 15]);
    for (const compaction of run?.compactions ?? []) {
      expect(compaction.summary).toMatch(/\S/);
      expect(compaction.replaced).toBeGreaterThan(1);
    }
    // The root never compacts.
    expect(store.view().runs.find((r) => r.runId === ROOT)?.compactions).toEqual([]);
  });

  it('reads as summarizing while a compaction is in flight, and not once it is journaled', () => {
    const recording = longRecording();
    const analyst = analystRun(recording);
    const whole = foldRecording(recording, analyst);
    const at = whole.events.find((e) => e.event.type === 'transcriptCompacted')?.seq;
    if (at === undefined) throw new Error('the long case never compacts');

    const before = foldRecording(recording, analyst, at - 1);
    expect(before.compactions.at(-1)).toMatchObject({ step: 8 });
    expect(before.compactions.at(-1)?.summary).toBeUndefined();
    expect(activityOf(before.state, before.steps, before.compactions)).toBe('compacting');
    expect(statusOf({ activity: 'compacting' } as Parameters<typeof statusOf>[0])).toBe(
      'Summarizing its work so far',
    );

    const after = foldRecording(recording, analyst, at);
    expect(activityOf(after.state, after.steps, after.compactions)).toBe('thinking');
    // With no compactions given, as for an agent with no context, it's the model call's.
    expect(activityOf(before.state, before.steps)).toBe('thinking');
  });

  it("says what each compaction event did, and marks the compaction, not the step's call", () => {
    const compacted: RunEvent = {
      type: 'transcriptCompacted',
      step: 8,
      summary: 'Read seven logs.',
      response: {
        text: 'Read seven logs.',
        toolCalls: [],
        stop: 'endTurn',
        usage: { inputTokens: 10, outputTokens: 5 },
        model: 'scripted',
        raw: null,
      },
      replaced: 15,
    };
    expect(changeOf(compacted, [])).toEqual({
      step: 8,
      compaction: true,
      words: 'The transcript was compacted before step 8: a summary replaced 15 turns',
    });
    expect(changeOf({ ...compacted, replaced: 1 }, []).words).toMatch(/replaced 1 turn$/);
    const failed: RunEvent = {
      type: 'attemptFailed',
      step: 8,
      target: { kind: 'model' },
      error: { message: 'overloaded' },
      compacting: true,
    };
    expect(changeOf(failed, [])).toEqual({
      step: 8,
      compaction: true,
      words: 'The summary failed, and will be asked for again',
    });
  });
});
