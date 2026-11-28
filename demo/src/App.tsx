// The demo page: incident 4211's buttons and approval cards, the run view, and Backstage beside it
// showing the same system as Troupe sees it, with the selection linked both ways (decision 0012).
// On a phone, one panel shows at a time, picked with tabs (milestone 3's open question 5).

import { useCallback, useState, type ReactNode } from 'react';
import { RunSteps } from '../../inspector/src/RunSteps.tsx';
import { RunTimeline } from '../../inspector/src/RunTimeline.tsx';
import { RunTree } from '../../inspector/src/RunTree.tsx';
import type { RunView } from '../../inspector/src/store/view.ts';
import { useRunStore, useWatched } from '../../inspector/src/useRunStore.ts';
import { whoIs } from '../../examples/incident-triage/incident/narrate.ts';
import { Backstage } from './Backstage.tsx';
import { SPEEDS, type Speed } from './domain/clock.ts';
import { OUTAGE_CALLS, RETRY_AFTER_MS } from './domain/faults.ts';
import type { ApprovalCard, IncidentDemo } from './domain/incident-demo.ts';
import { useIncidentDemo, type PageState, type Running } from './useIncidentDemo.ts';

const SPEED_LABELS: Record<Speed, string> = { 0: 'Pause', 0.25: '¼×', 1: '1×', 4: '4×' };

/** The page's panels, in the order the phone's tabs show them. */
const PANELS = [
  { id: 'runs', label: 'Runs' },
  { id: 'steps', label: 'Steps' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'backstage', label: 'Backstage' },
  { id: 'log', label: 'Log' },
] as const;
type PanelId = (typeof PANELS)[number]['id'];

const nameOf = (run: RunView): string => whoIs(run.runId);

const BACKSTAGE_WORDS = {
  tree: "Each run is an actor. steadfast-run-… hosts it, and run is the run itself, which keeps its journal. Each step's model call and each tool call is a child of the run, so a failure restarts only that child, with backoff. The log analyst's run is a child of the triage run's.",
  timeline:
    "A run's journal, as Troupe stores it: the same events as the run view's timeline, with each one's encoded form.",
};

export function App() {
  const [speed, setSpeed] = useState<Speed>(1);
  const { running, page, press } = useIncidentDemo(speed);
  return (
    <main>
      <header>
        <h1>Steadfast: incident 4211</h1>
        <p className="lede">
          Checkout is returning 502s. A triage agent works the incident in your browser, on
          Steadfast: every model call and tool call is journaled, so you can break things and watch
          it carry on. The models are scripted, so no key is needed and nothing leaves the page.
        </p>
      </header>
      <Controls running={running} page={page} press={press} speed={speed} setSpeed={setSpeed} />
      <Approvals running={running} cards={page.cards} press={press} />
      {page.errors.map((error, i) => (
        <p key={i} role="alert" className="errors">
          {error}
        </p>
      ))}
      {running === undefined ? (
        <p>Opening the process…</p>
      ) : (
        <Stage running={running} page={page} />
      )}
    </main>
  );
}

interface ControlsProps {
  readonly running: Running | undefined;
  readonly page: PageState;
  readonly press: (task: () => Promise<unknown>) => void;
  readonly speed: Speed;
  readonly setSpeed: (speed: Speed) => void;
}

function Controls({ running, page, press, speed, setSpeed }: ControlsProps) {
  const ready = running !== undefined && page.up;
  // A button's press, on the demo once it's there.
  const act = (task: (demo: IncidentDemo) => Promise<unknown>) => () => {
    if (running !== undefined) press(() => task(running.demo));
  };
  const armed = [
    page.rateLimits > 0 ? 'the next model call will be rate limited' : '',
    page.outageCalls > 0
      ? `the next ${String(page.outageCalls)} metric or log reads will fail`
      : '',
  ].filter((s) => s !== '');
  const start = act(async (demo) => {
    if (running === undefined) return;
    const runId = await demo.start();
    running.store.add(demo.readers.triage, runId);
    running.store.select(runId);
  });
  return (
    <section aria-labelledby="controls-title" className="controls">
      <h2 id="controls-title" className="visually-hidden">
        Controls
      </h2>
      <div className="buttons">
        <button
          type="button"
          id="start"
          disabled={!ready || page.running !== undefined}
          onClick={start}
        >
          {page.everFinished ? 'New incident' : 'Start'}
        </button>
        <button type="button" disabled={!ready} onClick={act((d) => d.rateLimit())}>
          Rate limit
        </button>
        <button type="button" disabled={!ready} onClick={act((d) => d.toolOutage())}>
          Tool outage
        </button>
        <button type="button" disabled={!ready} onClick={act((d) => d.kill())}>
          Kill the process
        </button>
        <button
          type="button"
          disabled={!ready || page.running === undefined}
          onClick={act((d) => d.cancel())}
        >
          Cancel
        </button>
      </div>
      <fieldset className="speed">
        <legend>Speed</legend>
        {SPEEDS.map((s) => (
          <label key={s}>
            <input
              type="radio"
              name="speed"
              checked={speed === s}
              onChange={() => {
                setSpeed(s);
              }}
            />{' '}
            {SPEED_LABELS[s]}
          </label>
        ))}
      </fieldset>
      <p id="process" role="status">
        {page.up
          ? `The process is running${page.generation > 0 ? `, started again ${String(page.generation)} ${page.generation === 1 ? 'time' : 'times'}` : ''}.${page.running === undefined ? '' : ` Working on ${page.running}.`}`
          : 'The process is down. It starts again in 2 s, from the journal.'}
      </p>
      <p className="armed">{armed.length === 0 ? '' : `Armed: ${armed.join(', and ')}.`}</p>
      <p className="hint">
        <strong>Rate limit</strong> answers the next model call with a 429 and a{' '}
        {RETRY_AFTER_MS / 1000} s retry-after. <strong>Tool outage</strong> fails the next{' '}
        {OUTAGE_CALLS} metric or log reads. <strong>Kill the process</strong> stops everything at
        once, and a new process picks every run up from its journal.
      </p>
    </section>
  );
}

interface ApprovalsProps {
  readonly running: Running | undefined;
  readonly cards: readonly ApprovalCard[];
  readonly press: (task: () => Promise<unknown>) => void;
}

function Approvals({ running, cards, press }: ApprovalsProps) {
  return (
    <section aria-labelledby="approvals-title" className="approvals">
      <h2 id="approvals-title">Waiting for you</h2>
      <p className="explain">
        Paging someone wakes them up, so the agent asks first. The wait is in the journal, so it
        survives a kill.
      </p>
      {cards.length === 0 ? (
        <p className="quiet">Nothing is waiting for a decision.</p>
      ) : (
        <ul className="cards">
          {cards.map((card) => (
            <li key={`${card.runId} ${card.callId}`} className="card">
              <p className="question">{card.question}</p>
              <p className="quiet">
                {card.runId}, call {card.callId}: {JSON.stringify(card.input)}
              </p>
              {[true, false].map((approved) => (
                <button
                  key={String(approved)}
                  type="button"
                  onClick={() => {
                    if (running === undefined) return;
                    press(() => running.demo.decide(card.runId, card.callId, approved));
                  }}
                >
                  {approved ? 'Approve' : 'Deny'}
                </button>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The run view, Backstage and the log, with the selection linked between them. */
function Stage({ running, page }: { readonly running: Running; readonly page: PageState }) {
  const { store, client, actors } = running;
  const model = useRunStore(store);
  // Redraw when Backstage's actors change, so a run's actor is found once it has recovered.
  useWatched(actors, () => actors.version);
  const [tab, setTab] = useState<PanelId>('runs');
  // An actor picked in Backstage, with the run selected then. Selecting another run any other way
  // drops it, and Backstage then shows that run's actor.
  const [picked, setPicked] = useState<{ path: string; run: string | undefined }>();
  const selected = model.selected;
  const live = model.runs.find((r) => r.runId === selected?.runId);

  const selectRun = useCallback(
    (runId: string) => {
      setPicked(undefined);
      store.select(runId);
      setTab('steps');
    },
    [store],
  );
  const onPickActor = useCallback(
    (path: string) => {
      const stream = actors.streamOf(path);
      const ref = stream === undefined ? undefined : store.runForStream(stream);
      if (ref !== undefined) store.select(ref.runId);
      setPicked({ path, run: ref?.runId ?? store.view().selected?.runId });
    },
    [actors, store],
  );
  const scrub = useCallback(
    (seq: number | undefined) => {
      if (selected !== undefined) store.select(selected.runId, seq);
    },
    [selected, store],
  );
  const backstageSelected =
    picked !== undefined && picked.run === selected?.runId
      ? picked.path
      : live === undefined
        ? undefined
        : actors.pathOf(live.streamId);

  return (
    <>
      <div className="tabs" role="tablist" aria-label="Panels">
        {PANELS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            id={`tab-${p.id}`}
            aria-selected={tab === p.id}
            aria-controls={`panel-${p.id}`}
            onClick={() => {
              setTab(p.id);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="stage">
        <Panel id="runs" tab={tab} title="Runs">
          <p className="explain">
            Every run on this page: the triage agent's, and the log analyst's under the step that
            handed it the logs. Pick one to see its steps.
          </p>
          <RunTree
            runs={model.runs}
            selected={selected?.runId}
            onSelect={selectRun}
            nameOf={nameOf}
          />
        </Panel>
        <Panel id="steps" tab={tab} title={live === undefined ? 'Steps' : `Steps: ${nameOf(live)}`}>
          <p className="explain">
            Each step is one call to the model, and the tools it asked for. Retries, approvals and
            the text being written show as they happen. What the model was asked is a click away.
          </p>
          <RunSteps selected={selected} runs={model.runs} onSelect={selectRun} nameOf={nameOf} />
        </Panel>
        <Panel id="timeline" tab={tab} title="Timeline">
          <p className="explain">
            The run's journal, one event at a time. Drag the slider, or use the arrow keys, to see
            the steps as they were after any event. Live comes back to now.
          </p>
          <RunTimeline run={live} selected={selected} onScrub={scrub} />
        </Panel>
        <Panel id="backstage" tab={tab} title="Backstage">
          <p className="explain">
            The same system as Troupe sees it: the actors under each run, their mailboxes, and every
            restart with its backoff. Picking a run selects its actor here, and picking an actor
            selects its run.
          </p>
          <Backstage
            client={client}
            selected={backstageSelected}
            onSelect={onPickActor}
            explain={BACKSTAGE_WORDS}
          />
        </Panel>
        <Panel id="log" tab={tab} title="What's happening">
          <p className="explain">
            Each line is something a run journaled, told in words, newest first. Open one to see it
            as the journal has it. The log analyst's lines are indented, because it's a sub-agent:
            the triage agent hands it the logs to read, and waits for its report.
          </p>
          <ol className="lines" aria-label="What's happening">
            {page.lines.map((line) => (
              <li key={line.id} className={line.runId.includes('/') ? 'sub' : undefined}>
                {line.detail.length === 0 ? (
                  line.words
                ) : (
                  <details>
                    <summary>{line.words}</summary>
                    <pre>{[line.runId, ...line.detail].join('\n')}</pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </>
  );
}

interface PanelProps {
  readonly id: PanelId;
  readonly tab: PanelId;
  readonly title: string;
  readonly children: ReactNode;
}

function Panel({ id, tab, title, children }: PanelProps) {
  return (
    <section
      id={`panel-${id}`}
      className={`panel panel-${id}`}
      role="tabpanel"
      aria-labelledby={`title-${id}`}
      data-active={tab === id ? '' : undefined}
    >
      <h2 id={`title-${id}`}>{title}</h2>
      {children}
    </section>
  );
}
