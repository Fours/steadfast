// Milestone 4, T2: the run view's store shows a recorded run with no live system, as decision 0012
// planned. Its agents are the recording's stand-ins and its `read` is foldRecording, so nothing
// here has a journal, an actor system or a model.

import { createTestKit } from '@kylewillett/troupe/testkit';
import { describe, expect, it } from 'vitest';
import { createRunStore } from '../../inspector/src/store/store.ts';
import { foldRecording, record, recordedAgents, type Recording } from '../../src/evals/index.ts';
import { ANALYST_RUN, incident, RUN_ID } from '../evals/helpers.ts';

/** The incident's recording, as a file would hold it: made, written out, and read back. */
async function recordingOfIncident(): Promise<Recording> {
  const kit = createTestKit();
  const tree = await incident(kit);
  const recording = await record([tree.triage, tree.analyst], RUN_ID);
  await kit.shutdown();
  return JSON.parse(JSON.stringify(recording)) as Recording;
}

describe('the run view’s store, on a recording', () => {
  it('shows the recorded tree with foldRecording as its read, and no live system', async () => {
    const recording = await recordingOfIncident();
    const agents = recordedAgents(recording);
    const reads: string[] = [];
    const store = createRunStore({
      agents,
      read: (_agent, runId, upTo) => {
        reads.push(runId);
        return Promise.resolve(foldRecording(recording, runId, upTo));
      },
    });
    const [triage] = agents;
    if (triage === undefined) throw new Error('the recording has no agents');
    // A run is read when it's first looked at, and its sub-runs come from its journal.
    store.add(triage, RUN_ID);
    store.select(RUN_ID);
    await store.idle();
    store.select(ANALYST_RUN);
    await store.idle();

    const { runs } = store.view();
    expect(runs.map((r) => [r.runId, r.agent, r.depth, r.activity])).toEqual([
      [RUN_ID, 'triage', 0, 'finished'],
      [ANALYST_RUN, 'log-analyst', 1, 'finished'],
    ]);
    for (const run of runs) {
      const recorded = foldRecording(recording, run.runId);
      expect(run.error).toBeUndefined();
      expect(run.events.map((e) => e.seq)).toEqual(recorded.events.map((e) => e.seq));
      expect(run.state).toEqual(recorded.state);
    }
    expect(runs[1]?.parent).toMatchObject({ runId: RUN_ID });
    expect(reads).toContain(RUN_ID);
    expect(reads).toContain(ANALYST_RUN);

    // Scrubbing reads the recording as it was at a seq, as it would a journal.
    store.select(RUN_ID, 3);
    await store.idle();
    expect(store.view().selected?.run?.events).toHaveLength(3);
    expect(store.view().selected?.run?.state).toEqual(foldRecording(recording, RUN_ID, 3).state);
  });
});
