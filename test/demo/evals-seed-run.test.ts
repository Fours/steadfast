import type { History } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { seedRun } from '../../demo/src/evals/domain/seed-run.ts';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import { foldRecording } from '../../src/evals/index.ts';
import { loadCase } from '../evals/rehearsal-helpers.ts';

// Milestone 4, T6: a seed's history put back together as a recording for the run view. The real
// seed 142 is test/demo/evals-rehearser.test.ts's; these are the edges, on a history built from
// the recording itself, as a seed with no faults would write it.

const recording = loadCase('4211-approved');
const agents = caseAgents();

/** The recording's journals as a history: each event appended alone, at its timestamp. */
function historyOf(): History {
  const appends = recording.runs.flatMap((run) => {
    const agent = agents.find((a) => a.name === run.agent);
    const stream = agent?.persistenceId(run.runId) ?? '';
    return run.events.map((e) => ({
      kind: 'db' as const,
      time: e.timestamp,
      stream,
      seq: e.seq,
      event: e.event,
    }));
  });
  const sorted = [...appends].sort((a, b) => a.time - b.time);
  const end = Math.max(...sorted.map((a) => a.time)) + 1;
  return [
    ...sorted.map((a) => ({
      kind: 'db',
      time: a.time,
      node: 'node',
      inc: 0,
      op: 'journal.append',
      target: `${a.stream}@${String(a.seq - 1)}+1`,
      applied: true,
    })),
    {
      kind: 'journal',
      time: end,
      // Out of each stream's order, which seedRun puts back.
      events: [...sorted]
        .reverse()
        .map((a) => ({ persistenceId: a.stream, seq: a.seq, event: a.event })),
    },
  ] as unknown as History;
}

describe("a seed's run", () => {
  it('with no violation, is the root at its end, and folds as the recording does', () => {
    const run = seedRun(historyOf(), recording, agents);
    expect(run.runId).toBe(recording.root.runId);
    expect(run.recording.runs.map((r) => r.runId)).toEqual(recording.runs.map((r) => r.runId));
    const root = recording.runs[0];
    expect(run.seq).toBe(root?.events.length);
    expect(foldRecording(run.recording, run.runId)).toEqual(
      foldRecording(recording, recording.root.runId),
    );
  });

  it('opens the sub-run a violation names, at the last event written by then', () => {
    const sub = recording.runs[1];
    const at = sub?.events[2]?.timestamp ?? 0;
    const run = seedRun(historyOf(), recording, agents, {
      invariant: 'noRepeatedCalls',
      message: `run ${sub?.runId ?? ''} called the model for step 2 again`,
      time: at,
    });
    expect(run.runId).toBe(sub?.runId);
    expect(run.seq).toBe(3);
    expect(run.time).toBe(at);
  });

  it('opens at the first event for a violation before anything was written', () => {
    const run = seedRun(historyOf(), recording, agents, {
      invariant: 'finishes',
      message: 'the root never finished',
      time: -1,
    });
    expect(run).toMatchObject({ runId: recording.root.runId, seq: 1 });
  });

  it('has no runs for a history cut off before its journal', () => {
    const run = seedRun([], recording, agents);
    expect(run.recording.runs).toEqual([]);
    expect(run.seq).toBe(1);
  });
});
