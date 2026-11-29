// The demo page: incident 4211's buttons, an approval banner while a run waits for a person, the
// runs, and one pane at a time behind tabs: the story in plain words, the selected run's steps with
// its timeline, and Backstage showing the same system as Troupe sees it, with the selection linked
// both ways (decision 0012). On a phone, the runs are a tab too (milestone 3's open question 5).

import {
  useCallback,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { RunSteps } from '../../inspector/src/RunSteps.tsx';
import { RunTimeline } from '../../inspector/src/RunTimeline.tsx';
import { RunTree } from '../../inspector/src/RunTree.tsx';
import type { RunView } from '../../inspector/src/store/view.ts';
import { useRunStore, useWatched } from '../../inspector/src/useRunStore.ts';
import { whoIs } from '../../examples/incident-triage/incident/narrate.ts';
import { Backstage } from './Backstage.tsx';
import { SiteBar } from './site/SiteBar.tsx';
import { SPEEDS, type Speed } from './domain/clock.ts';
import { OUTAGE_CALLS, RETRY_AFTER_MS } from './domain/faults.ts';
import type { ApprovalCard, IncidentDemo } from './domain/incident-demo.ts';
import { useIncidentDemo, type PageState, type Running } from './useIncidentDemo.ts';

const SPEED_LABELS: Record<Speed, string> = { 0: 'Pause', 0.25: '¼×', 1: '1×', 4: '4×' };

/** The tabs, in order. The runs have a tab only on a phone: wider, they're always beside the pane. */
const TABS = [
  { id: 'runs', label: 'Runs' },
  { id: 'story', label: 'Story' },
  { id: 'steps', label: 'Steps' },
  { id: 'backstage', label: 'Backstage' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Wide enough for the runs to sit beside the pane. The same width as styles.css's. */
const WIDE = '(min-width: 48rem)';

/** Whether the page is at least `WIDE`, kept up to date as the window changes. */
function useWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(WIDE);
      query.addEventListener('change', onChange);
      return () => {
        query.removeEventListener('change', onChange);
      };
    },
    () => matchMedia(WIDE).matches,
  );
}

const nameOf = (run: RunView): string => whoIs(run.runId);

const BACKSTAGE_WORDS = {
  tree: "Each run is an actor. steadfast-run-… hosts it, and run is the run itself, which keeps its journal. Each step's model call and each tool call is a child of the run, so a failure restarts only that child, with backoff. The log analyst's run is a child of the triage run's.",
  timeline:
    "A run's journal, as Troupe stores it: the same events as the Steps tab's timeline, with each one's encoded form.",
};

export function App() {
  const [speed, setSpeed] = useState<Speed>(1);
  const { running, page, press } = useIncidentDemo(speed);
  return (
    <>
      <SiteBar page="demo" />
      <main>
        <header>
          <h1>Steadfast: incident 4211</h1>
          <p className="lede">
            Checkout is returning 502s. A triage agent works the incident in your browser, on
            Steadfast: every model call and tool call is journaled, so you can break things and
            watch it carry on. The models are scripted, so no key is needed and nothing leaves the
            page.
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
    </>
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
      <div className="toolbar">
        <div className="buttons">
          <button
            type="button"
            id="start"
            disabled={!ready || page.running !== undefined}
            onClick={start}
          >
            {page.everFinished ? 'New incident' : 'Start'}
          </button>
          <button
            type="button"
            disabled={!ready || page.running === undefined}
            onClick={act((d) => d.cancel())}
            title="Stops the incident. Every run in it finishes cancelled."
          >
            Cancel
          </button>
        </div>
        <div className="buttons break" role="group" aria-labelledby="break-title">
          <span id="break-title" className="group-label">
            Break it
          </span>
          <button
            type="button"
            disabled={!ready}
            onClick={act((d) => d.rateLimit())}
            title={`Answers the next model call with a 429 and a ${String(RETRY_AFTER_MS / 1000)} s retry-after.`}
          >
            Rate limit
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={act((d) => d.toolOutage())}
            title={`Fails the next ${String(OUTAGE_CALLS)} metric or log reads.`}
          >
            Tool outage
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={act((d) => d.kill())}
            title="Stops everything at once. A new process picks every run up from its journal."
          >
            Kill the process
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
      </div>
      <div className="status">
        <p id="process" role="status" data-up={page.up ? '' : undefined}>
          {page.up
            ? `The process is running${page.generation > 0 ? `, started again ${String(page.generation)} ${page.generation === 1 ? 'time' : 'times'}` : ''}.${page.running === undefined ? '' : ` Working on ${page.running}.`}`
            : 'The process is down. It starts again in 2 s, from the journal.'}
        </p>
        <p className="armed">{armed.length === 0 ? '' : `Armed: ${armed.join(', and ')}.`}</p>
      </div>
    </section>
  );
}

interface ApprovalsProps {
  readonly running: Running | undefined;
  readonly cards: readonly ApprovalCard[];
  readonly press: (task: () => Promise<unknown>) => void;
}

/** A banner while a run waits for a person, and nothing otherwise. Announced as it appears. */
function Approvals({ running, cards, press }: ApprovalsProps) {
  return (
    <div aria-live="polite">
      {cards.length === 0 ? null : (
        <section aria-labelledby="approvals-title" className="approvals">
          <h2 id="approvals-title">Waiting for you</h2>
          <p className="explain">
            Paging someone wakes them up, so the agent asks first. The wait is in the journal, so it
            survives a kill.
          </p>
          <ul className="cards">
            {cards.map((card) => (
              <li key={`${card.runId} ${card.callId}`} className="card">
                <div>
                  <p className="question">{card.question}</p>
                  <p className="quiet">
                    {card.runId}, call {card.callId}: {JSON.stringify(card.input)}
                  </p>
                </div>
                <div className="decide">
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
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The runs, and the pane's tabs, with the selection linked between them. */
function Stage({ running, page }: { readonly running: Running; readonly page: PageState }) {
  const { store, client, actors } = running;
  const model = useRunStore(store);
  // Redraw when Backstage's actors change, so a run's actor is found once it has recovered.
  useWatched(actors, () => actors.version);
  const wide = useWide();
  const [tab, setTab] = useState<TabId>('story');
  // Wide, the runs have no tab, so a phone's Runs tab shows the story instead.
  const shown: TabId = wide && tab === 'runs' ? 'story' : tab;
  const tabs = TABS.filter((t) => !(wide && t.id === 'runs'));
  // An actor picked in Backstage, with the run selected then. Selecting another run any other way
  // drops it, and Backstage then shows that run's actor.
  const [picked, setPicked] = useState<{ path: string; run: string | undefined }>();
  const selected = model.selected;
  const live = model.runs.find((r) => r.runId === selected?.runId);

  const selectRun = useCallback(
    (runId: string) => {
      setPicked(undefined);
      store.select(runId);
      // Its steps, unless Backstage is showing, where picking a run picks its actor instead.
      setTab((at) => (at === 'backstage' ? at : 'steps'));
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

  // The arrow keys, Home and End move between tabs, as WAI-ARIA's tabs pattern has it.
  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === shown);
    const to =
      event.key === 'ArrowRight'
        ? (at + 1) % tabs.length
        : event.key === 'ArrowLeft'
          ? (at - 1 + tabs.length) % tabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? tabs.length - 1
              : undefined;
    const next = to === undefined ? undefined : tabs[to];
    if (next === undefined) return;
    event.preventDefault();
    setTab(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };

  return (
    <div className="stage">
      <div className="tabs" role="tablist" aria-label="Panels" onKeyDown={onTabKey}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={shown === t.id}
            aria-controls={`panel-${t.id}`}
            tabIndex={shown === t.id ? 0 : -1}
            onClick={() => {
              setTab(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <section
        id="panel-runs"
        className="panel panel-runs"
        role={wide ? 'region' : 'tabpanel'}
        aria-labelledby={wide ? 'title-runs' : 'tab-runs'}
        hidden={!wide && shown !== 'runs'}
      >
        <h2 id="title-runs">Runs</h2>
        <p className="explain">Pick a run to see its steps.</p>
        <RunTree
          runs={model.runs}
          selected={selected?.runId}
          onSelect={selectRun}
          nameOf={nameOf}
        />
      </section>
      <Panel id="story" shown={shown}>
        <p className="explain">
          What the runs journaled, in plain words, newest first. Open a line to see the event. The
          log analyst is a sub-agent the triage agent hands the logs to, so its lines are indented.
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
        {page.lines.length === 0 ? (
          <p className="quiet">Nothing yet. Press Start, and the story begins here.</p>
        ) : null}
      </Panel>
      <Panel id="steps" shown={shown}>
        <div className="steps-layout">
          <div>
            <h2 id="title-steps">{live === undefined ? 'Steps' : `Steps: ${nameOf(live)}`}</h2>
            <p className="explain">
              Each step is one call to the model, and the tools it asked for. What the model was
              asked is a click away.
            </p>
            <RunSteps selected={selected} runs={model.runs} onSelect={selectRun} nameOf={nameOf} />
          </div>
          <section className="timeline" aria-labelledby="title-timeline">
            <h3 id="title-timeline">Timeline</h3>
            <p className="explain">
              The run&apos;s journal. Drag the slider, or use the arrow keys, to see the steps as
              they were after any event.
            </p>
            <RunTimeline run={live} selected={selected} onScrub={scrub} />
          </section>
        </div>
      </Panel>
      <Panel id="backstage" shown={shown}>
        <p className="explain">
          The same runs as Troupe&apos;s actors: their mailboxes, and every restart with its
          backoff. Picking an actor picks its run.
        </p>
        <Backstage
          client={client}
          selected={backstageSelected}
          onSelect={onPickActor}
          explain={BACKSTAGE_WORDS}
        />
      </Panel>
    </div>
  );
}

interface PanelProps {
  readonly id: Exclude<TabId, 'runs'>;
  readonly shown: TabId;
  readonly children: ReactNode;
}

/** One tab's panel, named by its tab, and hidden while another tab is picked. */
function Panel({ id, shown, children }: PanelProps) {
  return (
    <section
      id={`panel-${id}`}
      className={`panel pane panel-${id}`}
      role="tabpanel"
      aria-labelledby={`tab-${id}`}
      hidden={shown !== id}
    >
      {children}
    </section>
  );
}
