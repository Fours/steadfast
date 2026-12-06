// Milestone 7, T5: a long run on the evals page. Incident 4318's recording, whose log analyst reads
// fourteen logs and compacts its transcript twice (decisions 0031 and 0033), opened in the run
// view as a seed's run is: a store of its own, read from the recording, with no model. Loaded
// only when it's asked for, since the recording is larger than the page's own.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RunSteps } from '../../../inspector/src/RunSteps.tsx';
import { RunTimeline } from '../../../inspector/src/RunTimeline.tsx';
import { RunTree } from '../../../inspector/src/RunTree.tsx';
import { createRunStore } from '../../../inspector/src/store/store.ts';
import type { RunView } from '../../../inspector/src/store/view.ts';
import { useRunStore } from '../../../inspector/src/useRunStore.ts';
import { whoIs } from '../../../examples/incident-triage/incident/narrate.ts';
import { foldRecording, recordedAgents } from '../../../src/evals/fold-recording.ts';
import type { Recording } from '../../../src/evals/recording.ts';

const nameOf = (run: RunView): string => whoIs(run.runId);

/** The long case's recording, from its file in the example. */
async function loadRecording(): Promise<Recording> {
  const file =
    await import('../../../examples/incident-triage/evals/recordings/long-investigation.json');
  return file.default as unknown as Recording;
}

/** The tab's pane: what a compaction is, and a button that opens the long run. */
export function LongRunPanel() {
  const [recording, setRecording] = useState<Recording>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const open = () => {
    setLoading(true);
    loadRecording().then(setRecording, (e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    });
  };
  return (
    <>
      <h2>A long run</h2>
      <p className="explain">
        In incident 4318 the log analyst reads fourteen logs before it finds the cause, and every
        log it reads stays in what it sends the model next. So it’s set to compact: once the model’s
        last answer used 4,000 tokens, the run asks the model for a summary of the work so far,
        writes the summary down, and carries on from it. Nothing before the summary is sent again.
        It compacts twice. This is its recording, replayed with no model.
      </p>
      {recording === undefined ? (
        <button type="button" disabled={loading} onClick={open}>
          {loading ? 'Opening…' : 'Open incident 4318’s run'}
        </button>
      ) : (
        <LongRun recording={recording} />
      )}
      {error === undefined ? null : (
        <p role="alert" className="errors">
          {error}
        </p>
      )}
    </>
  );
}

/** The long run in the run view, the analyst selected. */
function LongRun({ recording }: { readonly recording: Recording }) {
  const agents = useMemo(() => recordedAgents(recording), [recording]);
  const store = useMemo(
    () =>
      createRunStore({
        agents,
        read: (_agent, id, upTo) => Promise.resolve(foldRecording(recording, id, upTo)),
      }),
    [agents, recording],
  );
  const analyst = recording.runs.find((r) => r.runId !== recording.root.runId)?.runId;
  useEffect(() => {
    const root = agents[0];
    if (root === undefined) return;
    store.add(root, recording.root.runId);
    store.select(recording.root.runId);
    let stale = false;
    // The analyst is the run that compacts, so it's the one shown, once the root has named it.
    void store.idle().then(() => {
      if (!stale && analyst !== undefined) store.select(analyst);
    });
    return () => {
      stale = true;
    };
  }, [store, agents, recording, analyst]);
  const model = useRunStore(store);
  const selected = model.selected;
  const live = model.runs.find((r) => r.runId === selected?.runId);
  const select = useCallback(
    (id: string) => {
      store.select(id);
    },
    [store],
  );
  const scrub = useCallback(
    (to: number | undefined) => {
      if (selected !== undefined) store.select(selected.runId, to);
    },
    [selected, store],
  );
  return (
    <>
      <p className="explain">
        Each compaction sits in the steps before the step it came before, with its summary, and is
        marked on the timeline. Pick one on the timeline to see the run as it was just after it.
      </p>
      <RunTree runs={model.runs} selected={selected?.runId} onSelect={select} nameOf={nameOf} />
      <div className="steps-layout">
        <div>
          <h3>Steps</h3>
          <RunSteps selected={selected} runs={model.runs} onSelect={select} nameOf={nameOf} />
        </div>
        <section className="timeline" aria-labelledby="title-long-timeline">
          <h3 id="title-long-timeline">Timeline</h3>
          <RunTimeline run={live} selected={selected} onScrub={scrub} />
        </section>
      </div>
    </>
  );
}
