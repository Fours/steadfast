// The evals page (milestone 4, T6): incident 4211's recording rehearsed seed after seed in a
// worker, a planted bug found and shrunk, the failing seed's run in the run view at the moment it
// broke, the recording replayed against a changed tool, and a long run that compacts (milestone 7,
// T5). Words first, as on the other pages.
// Wide, the seeds sit beside one pane at a time; on a phone, the seeds are a tab too.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { RunSteps } from '../../../inspector/src/RunSteps.tsx';
import { RunTimeline } from '../../../inspector/src/RunTimeline.tsx';
import { RunTree } from '../../../inspector/src/RunTree.tsx';
import { createRunStore } from '../../../inspector/src/store/store.ts';
import type { RunView } from '../../../inspector/src/store/view.ts';
import { useRunStore } from '../../../inspector/src/useRunStore.ts';
import { whoIs } from '../../../examples/incident-triage/incident/narrate.ts';
import { foldRecording, recordedAgents } from '../../../src/evals/fold-recording.ts';
import { SiteBar } from '../site/SiteBar.tsx';
import type { FaultGroup, FaultWords } from './domain/faults.ts';
import { STEADY_PER_SECOND, type Pace } from './domain/messages.ts';
import type { EvalsState } from './domain/page.ts';
import { invariantFor, PAGE_PLANTS, PLANT_WORDS, type PagePlant } from './domain/plants.ts';
import type { Happening } from './domain/happenings.ts';
import type { Found, Opened, SeedResult, ToolChange } from './domain/rehearser.ts';
import { CHECKS, invariantWords } from './domain/words.ts';
import { LongRunPanel } from './LongRun.tsx';
import { useEvals } from './useEvals.ts';

const TABS = [
  { id: 'seeds', label: 'Seeds' },
  { id: 'run', label: 'Run' },
  { id: 'change', label: 'Change a tool' },
  { id: 'long', label: 'A long run' },
  { id: 'checks', label: 'What’s checked' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Wide enough for the seeds to sit beside the pane. The same width as evals.css's. */
const WIDE = '(min-width: 60rem)';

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

const GROUP_WORDS: Readonly<Record<FaultGroup, string>> = {
  process: 'The process',
  journal: 'The journal',
  clock: 'The clock',
  model: 'The model',
  tool: 'A tool',
  other: 'Something else',
};

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const nameOf = (run: RunView): string => whoIs(run.runId);

export function App() {
  const evals = useEvals();
  const { state } = evals;
  const wide = useWide();
  const [tab, setTab] = useState<TabId>('seeds');
  // Wide, the seeds have no tab, so the Run pane shows in its place.
  const shown: TabId = wide && tab === 'seeds' ? 'run' : tab;
  const tabs = TABS.filter((t) => !(wide && t.id === 'seeds'));

  const openRun = useCallback(
    (seed: number) => {
      evals.open(seed);
      setTab('run');
    },
    [evals],
  );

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
    <>
      <SiteBar page="evals" />
      <main>
        <header>
          <h1>Steadfast: evals on replay</h1>
          <p className="lede">
            Incident 4211’s triage run was recorded once. Here it runs again and again in your
            browser, each time with things going wrong on purpose: the process killed, the journal
            failing, the model rate limited, a tool crashing. Each run is a <em>seed</em>, and each
            seed is checked for what must hold for an agent run, such as never paging someone twice.
            No model is called: every answer comes from the recording.
          </p>
          <p className="lede">
            Then plant a bug, and watch the checks find it, cut it down to the one fault that causes
            it, and give a line that replays it exactly.
          </p>
        </header>
        <Controls state={state} evals={evals} />
        {state.error === undefined ? null : (
          <p role="alert" className="errors">
            {state.error}
          </p>
        )}
        <div className="evals-stage">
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
            id="panel-seeds"
            className="panel panel-seeds"
            role={wide ? 'region' : 'tabpanel'}
            aria-labelledby={wide ? 'title-seeds' : 'tab-seeds'}
            hidden={!wide && shown !== 'seeds'}
          >
            <h2 id="title-seeds">Seeds</h2>
            <Seeds state={state} onOpen={openRun} />
          </section>
          <Panel id="run" shown={shown}>
            <RunPanel state={state} />
          </Panel>
          <Panel id="change" shown={shown}>
            <ChangePanel
              change={state.change}
              changing={state.changing}
              onChange={evals.changeTool}
            />
          </Panel>
          <Panel id="long" shown={shown}>
            <LongRunPanel />
          </Panel>
          <Panel id="checks" shown={shown}>
            <h2>What every seed is checked for</h2>
            <p className="explain">
              Each check reads only what the seed’s run left behind: its journal, when each event
              was written, and a note of every model call and every tool that did something.
            </p>
            <ul className="checks">
              {CHECKS.map((c) => (
                <li key={c.name}>
                  <code>{c.name}</code>
                  <span>{c.words}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </main>
    </>
  );
}

interface ControlsProps {
  readonly state: EvalsState;
  readonly evals: ReturnType<typeof useEvals>;
}

function Controls({ state, evals }: ControlsProps) {
  const latest = state.recent[0];
  const status =
    state.runs === 0
      ? 'Starting the first seed…'
      : `${String(state.runs)} ${state.runs === 1 ? 'seed' : 'seeds'} run${
          state.broken === 0
            ? ', and every one held'
            : `, and ${String(state.broken)} broke something`
        }${latest === undefined ? '' : `. Latest: seed ${String(latest.seed)}`}.`;
  return (
    <section aria-labelledby="controls-title" className="controls">
      <h2 id="controls-title" className="visually-hidden">
        Controls
      </h2>
      <div className="toolbar">
        <div className="buttons">
          <button type="button" id="pause" onClick={evals.pause}>
            {state.running ? 'Pause' : 'Run more seeds'}
          </button>
        </div>
        <fieldset className="speed">
          <legend>Speed</legend>
          {(['steady', 'flat'] as const satisfies readonly Pace[]).map((p) => (
            <label key={p}>
              <input
                type="radio"
                name="pace"
                checked={state.pace === p}
                onChange={() => {
                  evals.pace(p);
                }}
              />{' '}
              {p === 'steady' ? `${String(STEADY_PER_SECOND)} a second` : 'Flat out'}
            </label>
          ))}
        </fieldset>
      </div>
      <fieldset className="plants">
        <legend>Plant a bug</legend>
        <label>
          <input
            type="radio"
            name="plant"
            checked={state.plant === undefined}
            onChange={() => {
              evals.plant(undefined);
            }}
          />{' '}
          No bug
        </label>
        {PAGE_PLANTS.map((p) => (
          <label key={p}>
            <input
              type="radio"
              name="plant"
              checked={state.plant === p}
              onChange={() => {
                evals.plant(p);
              }}
            />{' '}
            {PLANT_WORDS[p].label}
          </label>
        ))}
      </fieldset>
      <p className="explain plant-words">
        {state.plant === undefined
          ? 'Steadfast as it ships. Picking a bug starts again from seed 1 with that mistake put back in.'
          : `${PLANT_WORDS[state.plant].mistake} The check that must catch it: ${invariantWords(invariantFor(state.plant))}`}
      </p>
      <p id="seed-status" role="status" className="status-line">
        {status}
      </p>
    </section>
  );
}

function Seeds({
  state,
  onOpen,
}: {
  readonly state: EvalsState;
  readonly onOpen: (seed: number) => void;
}) {
  const scale = Math.max(1, ...state.recent.map((s) => s.untilMs));
  return (
    <>
      <p className="explain">
        The latest seeds, newest first, below what the checks found. Each bar is one run, about{' '}
        {Math.round(scale / 60_000)} minutes of simulated time, with each fault it drew marked where
        it happened. Pick a seed to see its run.
      </p>
      {state.found === undefined && state.hunting === undefined ? null : (
        <FoundCard
          found={state.found}
          hunting={state.hunting}
          plant={state.plant}
          onOpen={onOpen}
        />
      )}
      <Legend />
      <ol className="strip" aria-label="Latest seeds">
        {state.recent.map((s) => (
          <li key={`${String(state.session)} ${String(s.seed)}`}>
            <SeedRow seed={s} scale={scale} onOpen={onOpen} />
          </li>
        ))}
      </ol>
      {state.failing.length === 0 ? null : (
        <section aria-labelledby="failing-title" className="failing">
          <h3 id="failing-title">Seeds that broke something</h3>
          <ul className="failing-list">
            {state.failing.map((s) => (
              <li key={s.seed}>
                <button
                  type="button"
                  onClick={() => {
                    onOpen(s.seed);
                  }}
                >
                  Seed {s.seed}
                </button>{' '}
                <code>{s.broke?.invariant}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Legend() {
  const groups: readonly FaultGroup[] = ['process', 'journal', 'clock', 'model', 'tool'];
  return (
    <ul className="legend" aria-label="Kinds of fault">
      {groups.map((g) => (
        <li key={g}>
          <span className={`swatch g-${g}`} aria-hidden="true" /> {GROUP_WORDS[g]}
        </li>
      ))}
    </ul>
  );
}

interface SeedRowProps {
  readonly seed: SeedResult;
  readonly scale: number;
  readonly onOpen: (seed: number) => void;
}

function SeedRow({ seed, scale, onOpen }: SeedRowProps) {
  const held = seed.broke === undefined;
  const pct = (ms: number) => `${String(Math.min(100, (ms / scale) * 100))}%`;
  const label = `Seed ${String(seed.seed)}: ${String(seed.faults.length)} faults, ${
    held ? 'held' : `broke ${seed.broke.invariant}`
  }`;
  return (
    <button
      type="button"
      className="seed"
      data-broke={held ? undefined : ''}
      aria-label={label}
      title={seed.faults.map((f) => `${seconds(f.at)}: ${f.words}`).join('\n')}
      onClick={() => {
        onOpen(seed.seed);
      }}
    >
      <span className="seed-n">{seed.seed}</span>
      <span className="track" aria-hidden="true">
        {seed.faults.map((f, i) => (
          <span
            key={i}
            className={`fault g-${f.group}`}
            style={{ left: pct(f.at), width: `max(3px, ${pct(f.ms)})` }}
          />
        ))}
      </span>
      <span className="verdict">{held ? 'held' : 'broke'}</span>
    </button>
  );
}

interface FoundCardProps {
  readonly found: Found | undefined;
  readonly hunting: number | undefined;
  readonly plant: PagePlant | undefined;
  readonly onOpen: (seed: number) => void;
}

function FoundCard({ found, hunting, plant, onOpen }: FoundCardProps) {
  if (found === undefined) {
    return (
      <section className="found" aria-live="polite">
        <p>
          Seed {hunting} broke something. Cutting it down to the fewest faults that still break it…
        </p>
      </section>
    );
  }
  const command = `npm run rehearse --${plant === undefined ? '' : ` --plant ${plant}`} --replay '${found.replay}'`;
  return (
    <section className="found" aria-labelledby="found-title" aria-live="polite">
      <h3 id="found-title">
        Found: seed {found.seed} breaks <code>{found.invariant}</code>
      </h3>
      <p>
        <strong>{invariantWords(found.invariant)}</strong> In seed {found.seed}’s run, it didn’t:{' '}
        {found.message}.
      </p>
      <p>
        Seed {found.seed} drew {found.drawn.length} faults. Rehearsal took them away, shortened them
        and moved them later, {found.runs} runs in all, until{' '}
        {found.shrunk.length === 1
          ? 'only this one was'
          : `only these ${String(found.shrunk.length)} were`}{' '}
        left, still breaking it:
      </p>
      <FaultList faults={found.shrunk} />
      <p>This line replays that run exactly, from a checkout of the repository:</p>
      <pre className="replay">
        <code>{command}</code>
      </pre>
      <button
        type="button"
        onClick={() => {
          onOpen(found.seed);
        }}
      >
        See seed {found.seed}’s run
      </button>
    </section>
  );
}

function FaultList({ faults }: { readonly faults: readonly FaultWords[] }) {
  return (
    <ul className="fault-list">
      {faults.map((f, i) => (
        <li key={i}>
          <span className={`swatch g-${f.group}`} aria-hidden="true" /> At {seconds(f.at)}:{' '}
          {f.words}.
        </li>
      ))}
    </ul>
  );
}

function RunPanel({ state }: { readonly state: EvalsState }) {
  const { opened, opening } = state;
  if (opened === undefined) {
    return (
      <>
        <h2>A seed’s run</h2>
        <p className="explain">
          {opening === undefined
            ? 'Pick a seed to see its run here, step by step. When a seed breaks something, its run opens here on its own, at the moment it broke.'
            : `Running seed ${String(opening)} again…`}
        </p>
      </>
    );
  }
  return (
    <OpenedRun
      key={`${String(opened.seed)} ${opened.plant ?? ''}`}
      opened={opened}
      opening={opening}
    />
  );
}

/** A seed's run in the run view: a store of its own, read from the seed's journals. */
function OpenedRun({
  opened,
  opening,
}: {
  readonly opened: Opened;
  readonly opening: number | undefined;
}) {
  const { recording, runId, seq } = opened.run;
  const store = useMemo(
    () =>
      createRunStore({
        agents: recordedAgents(recording),
        read: (_agent, id, upTo) => Promise.resolve(foldRecording(recording, id, upTo)),
      }),
    [recording],
  );
  useEffect(() => {
    const root = recordedAgents(recording)[0];
    if (root !== undefined) store.add(root, recording.root.runId);
    // Selected live first, so the store reads each run whole, as it does a run it hears no
    // progress from; then scrubbed back to where it broke.
    store.select(runId);
    let stale = false;
    void store.idle().then(() => {
      if (!stale) store.select(runId, seq);
    });
    return () => {
      stale = true;
    };
  }, [store, recording, runId, seq]);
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
      <h2>
        Seed {opened.seed}’s run
        {opened.broke === undefined ? '' : ', at the moment it broke'}
      </h2>
      <p className="explain">
        {opened.broke === undefined
          ? `Seed ${String(opened.seed)} held: every check passed. This is its run as its journal ended, with the faults it survived among its failed attempts.`
          : `${invariantWords(opened.broke.invariant)} Here it didn’t: ${opened.broke.message}.`}
        {opening === undefined ? '' : ` Running seed ${String(opening)} again…`}
      </p>
      <Happened
        happenings={opened.run.happenings}
        broke={opened.broke}
        at={selected?.runId === runId ? selected.seq : undefined}
        who={whoIs(runId)}
        onScrub={(to) => {
          store.select(runId, to);
        }}
      />
      <h3 className="journal-title">What it wrote down</h3>
      <p className="explain">
        The run’s journal, step by step: what it learned, and nothing else.
        {opened.broke === undefined
          ? ''
          : ` It opens at the last event written down when the run broke, at ${seconds(opened.run.time)}. Drag the timeline to see what came before and after.`}
      </p>
      <RunTree runs={model.runs} selected={selected?.runId} onSelect={select} nameOf={nameOf} />
      <div className="steps-layout">
        <div>
          <h3>Steps</h3>
          <RunSteps selected={selected} runs={model.runs} onSelect={select} nameOf={nameOf} />
        </div>
        <section className="timeline" aria-labelledby="title-timeline">
          <h3 id="title-timeline">Timeline</h3>
          <RunTimeline run={live} selected={selected} onScrub={scrub} />
        </section>
      </div>
    </>
  );
}

interface HappenedProps {
  readonly happenings: readonly Happening[];
  readonly broke: Opened['broke'];
  /** The event the run view shows, if it's scrubbed back. */
  readonly at: number | undefined;
  /** Whose run it is, in words. */
  readonly who: string;
  readonly onScrub: (seq: number) => void;
}

const KIND_WORDS: Readonly<Record<Happening['kind'], string>> = {
  written: 'Written down',
  model: 'Model call',
  tool: 'Tool',
  process: 'Process',
};

/**
 * What happened in the run, in order: what it wrote down, and what happened outside its journal,
 * which the steps can't show. Where it broke is marked, and scrolled into view in the list alone.
 */
function Happened({ happenings, broke, at, who, onScrub }: HappenedProps) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const ol = list.current;
    const mark = ol?.querySelector<HTMLElement>('[data-broke]');
    if (ol === null || mark === null || mark === undefined) return;
    // The list's own scroll, never the page's.
    ol.scrollTop = mark.offsetTop - ol.offsetTop - ol.clientHeight / 2;
  }, [happenings]);
  return (
    <section className="happened" aria-labelledby="happened-title">
      <h3 id="happened-title">What happened, in order</h3>
      <p className="explain">
        {who}’s run, with what happened outside its journal too: each call to the model, each tool
        doing its work, and the process stopping and starting. The checks read all of this. The
        steps further down show only what was written down.
        {broke === undefined ? '' : ' Where it broke is marked.'}
      </p>
      <ol className="happenings" ref={list} aria-label="What happened">
        {happenings.map((h, i) => (
          <li
            key={i}
            className={`happening h-${h.kind}`}
            data-broke={h.broke === true ? '' : undefined}
            aria-current={h.seq !== undefined && h.seq === at ? 'step' : undefined}
          >
            <span className="h-time">{seconds(h.time)}</span>
            <span className="h-kind">{KIND_WORDS[h.kind]}</span>
            <span className="h-words">
              {h.seq === undefined ? (
                h.words
              ) : (
                <button
                  type="button"
                  className="h-scrub"
                  title={`Show the steps as they were after event ${String(h.seq)}`}
                  onClick={() => {
                    onScrub(h.seq ?? 1);
                  }}
                >
                  {h.seq}. {h.words}
                </button>
              )}
              {h.broke === true && broke !== undefined ? (
                <strong className="h-broke">
                  {' '}
                  ← broke <code>{broke.invariant}</code>
                </strong>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

interface ChangePanelProps {
  readonly change: ToolChange | undefined;
  readonly changing: boolean;
  readonly onChange: () => void;
}

function ChangePanel({ change, changing, onChange }: ChangePanelProps) {
  return (
    <>
      <h2>Change a tool, and replay</h2>
      <p className="explain">
        Say someone changes <code>query_metrics</code> to round each value to two places. Replaying
        the recording against the changed tool, with no model, says whether the run would still go
        the same way, and if not, exactly where it leaves its recording and why. Nobody has to guess
        what the model would have said.
      </p>
      <button type="button" id="change-tool" disabled={changing} onClick={onChange}>
        {changing ? 'Replaying…' : 'Round query_metrics, and replay'}
      </button>
      {change === undefined ? null : (
        <div className="change-result" aria-live="polite">
          {change.kind === 'matched' ? (
            <p>{change.message}</p>
          ) : (
            <>
              <p className="left">
                {whoIs(change.runId ?? '')} left its recording at step {change.step}:{' '}
                {change.message}.
              </p>
              {change.recorded === undefined || change.now === undefined ? null : (
                <dl className="results">
                  <dt>The recording has</dt>
                  <dd>
                    <code>{change.recorded}</code>
                  </dd>
                  <dt>The changed tool returns</dt>
                  <dd>
                    <code>{change.now}</code>
                  </dd>
                </dl>
              )}
              <p className="explain">
                The model wrote step 2 having seen the old values. What it would say to the new ones
                isn’t in the recording, so the case needs recording again, on a real model, which
                only a person does.
              </p>
            </>
          )}
        </div>
      )}
    </>
  );
}

interface PanelProps {
  readonly id: Exclude<TabId, 'seeds'>;
  readonly shown: TabId;
  readonly children: ReactNode;
}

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
