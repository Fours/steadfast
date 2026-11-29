// The example's recorded cases (milestone 4, T4): the committed recordings are what the scripted
// models make today, so a change to the script, the tools or the run shows up as a stale file, and
// each replays against the example's agents to a match.

import { describe, expect, it } from 'vitest';
import {
  caseAgents,
  CASES,
  modelMs,
  recordCase,
  TOOL_MS,
} from '../../examples/incident-triage/evals/cases.ts';
import { foldRecording, replay } from '../../src/evals/index.ts';
import { loadCase } from '../evals/rehearsal-helpers.ts';

const ENDINGS = {
  '4211-approved': /Payments on-call is paged/,
  '4211-denied': /the page was denied/,
  '4211-timed-out': /the page was denied/,
} as const;

describe.each(CASES)('%s', (name) => {
  it('is committed as the scripted models record it now (npm run example:record)', async () => {
    expect(loadCase(name)).toEqual(await recordCase(name));
  });

  it('ends as the case says, with its model calls and tools taking time', () => {
    const recording = loadCase(name);
    const root = foldRecording(recording, recording.root.runId);
    expect(root.state.outcome).toBe('completed');
    expect(root.state.text).toMatch(ENDINGS[name]);
    const [first] = root.steps;
    const started = root.events[0]?.timestamp ?? 0;
    const answered = root.events[(first?.responseSeq ?? 1) - 1]?.timestamp ?? 0;
    expect(answered - started).toBe(modelMs(first?.response?.usage.outputTokens ?? 0));
    const metrics = first?.tools[0];
    const result = root.events[(metrics?.resultSeq ?? 1) - 1]?.timestamp ?? 0;
    expect(result - answered).toBe(TOOL_MS.query_metrics);
  });

  it('replays against the example’s agents to a match', async () => {
    const result = await replay(loadCase(name), caseAgents());
    expect(result.kind).toBe('matched');
  });
});
