// The cluster page: 300 incident runs on three nodes in the page, each run a dot on the node it's
// on, buttons that kill, restart, add and drain nodes, what each press cost, and any run opened in
// milestone 3's run view, with each incarnation's node marked on its timeline.
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { RunSteps } from '../../../inspector/src/RunSteps.tsx';
import { RunTimeline } from '../../../inspector/src/RunTimeline.tsx';
import { RunTree } from '../../../inspector/src/RunTree.tsx';
import type { RunStore } from '../../../inspector/src/store/store.ts';
import type { RunView } from '../../../inspector/src/store/view.ts';
import { useRunStore } from '../../../inspector/src/useRunStore.ts';
import { whoIs } from '../../../examples/incident-triage/incident/narrate.ts';
import { SPEEDS, type Speed } from '../domain/clock.ts';
import { SiteBar } from '../site/SiteBar.tsx';
import {
  HOSTS,
  type ClusterView,
  type Mark,
  type NodeView,
  type RunDot,
  type Spot,
} from './domain/cluster-demo.ts';
import {
  costWords,
  incarnationWords,
  nodeName,
  pressWords,
  SPOT_WORDS,
  STATE_WORDS,
} from './domain/words.ts';
import { useCluster, type PressMsg } from './useCluster.ts';

const TABS = [
  { id: 'nodes', label: 'Nodes' },
  { id: 'cost', label: 'What it cost' },
  { id: 'run', label: 'Run' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** Wide enough for the nodes to sit beside the pane. The same width as cluster.css's. */
const WIDE = '(min-width: 60rem)';

const SPEED_LABELS: Record<Speed, string> = { 0: 'Pause', 0.25: '¼×', 1: '1×', 4: '4×' };

/** The legend's order: what a live run waits on, then where runs go. */
const LEGEND: readonly Spot[] = ['model', 'tool', 'person', 'moving', 'lost', 'finished'];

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

const clockOf = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
};

const nameOf = (run: RunView): string => `${whoIs(run.runId)}, ${run.runId.split('/')[0] ?? ''}`;

export function App() {
  const [speed, setSpeed] = useState<Speed>(1);
  const [selected, setSelected] = useState<string>();
  const { page, press, store } = useCluster(speed, selected);
  const wide = useWide();
  const [tab, setTab] = useState<TabId>('nodes');
  // Wide, the nodes have no tab, so the cost shows in its place.
  const shown: TabId = wide && tab === 'nodes' ? 'cost' : tab;
  const tabs = TABS.filter((t) => !(wide && t.id === 'nodes'));
  const { view } = page;

  const open = useCallback((runId: string) => {
    setSelected(runId);
    setTab('run');
  }, []);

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
      <SiteBar page="cluster" />
      <main>
        <header>
          <h1>Steadfast: many runs across nodes</h1>
          <p className="lede">
            Three hundred AI agents are each working on an incident, shared out among three
            computers, called <em>nodes</em>, that run here in your browser. Each dot is one agent’s
            run, on the node it’s on, coloured by what it’s waiting for.
          </p>
          <p className="lede">
            Kill a node, as if its machine lost power. Its runs go grey, and a few seconds later
            they come back on the other nodes and carry on from the step they were on, because each
            run writes down everything it learns as it goes. Or let a node leave gracefully, as it
            would for an update: its runs finish what they’re doing, then move, and nothing is done
            twice.
          </p>
          <p className="explain">
            No real model is called: the models follow a script, at the pace of real ones, and
            everything stays in your browser.
          </p>
        </header>
        <Controls view={view} speed={speed} onSpeed={setSpeed} onPress={press} />
        {page.error === undefined ? null : (
          <p role="alert" className="errors">
            {page.error}
          </p>
        )}
        <div className="cluster-stage">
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
            id="panel-nodes"
            className="panel panel-nodes"
            role={wide ? 'region' : 'tabpanel'}
            aria-labelledby={wide ? 'title-nodes' : 'tab-nodes'}
            hidden={!wide && shown !== 'nodes'}
          >
            <h2 id="title-nodes">Nodes</h2>
            <Nodes view={view} selected={selected} onOpen={open} onPress={press} />
          </section>
          <Panel id="cost" shown={shown}>
            <Cost view={view} />
          </Panel>
          <Panel id="run" shown={shown}>
            {store === undefined || selected === undefined ? (
              <>
                <h2>A run</h2>
                <p className="explain">Pick any dot to see that run here, step by step.</p>
              </>
            ) : (
              <RunPane
                key={selected}
                store={store}
                runId={selected}
                dot={view?.runs.find((r) => r.runId === selected)}
                marks={page.marks}
              />
            )}
          </Panel>
        </div>
      </main>
    </>
  );
}

function Panel({
  id,
  shown,
  children,
}: {
  readonly id: TabId;
  readonly shown: TabId;
  readonly children: ReactNode;
}) {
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

interface ControlsProps {
  readonly view: ClusterView | undefined;
  readonly speed: Speed;
  readonly onSpeed: (speed: Speed) => void;
  readonly onPress: (press: PressMsg) => void;
}

function Controls({ view, speed, onSpeed, onPress }: ControlsProps) {
  const status =
    view === undefined
      ? 'Starting the nodes…'
      : view.started === 0
        ? `The nodes are joining up. ${clockOf(view.now)}`
        : `${String(view.finished)} of ${String(view.runs.length)} runs finished, ${String(
            view.started - view.finished,
          )} running, ${String(view.runs.length - view.started)} still to start. ${clockOf(view.now)}`;
  const full = view !== undefined && view.nodes.length >= HOSTS.length;
  return (
    <section aria-labelledby="controls-title" className="controls">
      <h2 id="controls-title" className="visually-hidden">
        Controls
      </h2>
      <div className="toolbar">
        <div className="buttons">
          <button
            type="button"
            disabled={view === undefined || full}
            onClick={() => {
              onPress({ press: 'add' });
            }}
          >
            Add a node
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
                  onSpeed(s);
                }}
              />{' '}
              {SPEED_LABELS[s]}
            </label>
          ))}
        </fieldset>
      </div>
      <p id="cluster-status" role="status" className="status-line">
        {status}
      </p>
    </section>
  );
}

interface NodesProps {
  readonly view: ClusterView | undefined;
  readonly selected: string | undefined;
  readonly onOpen: (runId: string) => void;
  readonly onPress: (press: PressMsg) => void;
}

function Nodes({ view, selected, onOpen, onPress }: NodesProps) {
  if (view === undefined) return <p className="explain">Starting the nodes…</p>;
  const finished = view.runs.filter((r) => r.spot === 'finished');
  const waiting = view.runs.filter((r) => r.spot === 'waiting').length;
  return (
    <>
      <ul className="legend" aria-label="What the colours mean">
        {LEGEND.map((s) => (
          <li key={s}>
            <span className={`swatch spot-${s}`} /> {SPOT_WORDS[s]}
          </li>
        ))}
      </ul>
      <div className="nodes">
        {view.nodes.map((node) => (
          <NodeCard
            key={node.address}
            node={node}
            runs={view.runs.filter(
              (r) => r.address === node.address && r.spot !== 'finished' && r.spot !== 'waiting',
            )}
            selected={selected}
            onOpen={onOpen}
            onPress={onPress}
          />
        ))}
      </div>
      <section className="tray" aria-labelledby="title-finished">
        <h3 id="title-finished">
          Finished: {finished.length}
          {waiting === 0 ? '' : `. Still to start: ${String(waiting)}`}
        </h3>
        <Dots runs={finished} label="Finished runs" selected={selected} onOpen={onOpen} />
      </section>
    </>
  );
}

interface NodeCardProps {
  readonly node: NodeView;
  readonly runs: readonly RunDot[];
  readonly selected: string | undefined;
  readonly onOpen: (runId: string) => void;
  readonly onPress: (press: PressMsg) => void;
}

function NodeCard({ node, runs, selected, onOpen, onPress }: NodeCardProps) {
  const name = nodeName(node.address);
  const { address, state } = node;
  return (
    <section className="node" data-state={state} aria-labelledby={`title-${address}`}>
      <header className="node-head">
        <h3 id={`title-${address}`}>{name}</h3>
        <span className="node-state">
          {STATE_WORDS[state]}
          {node.incarnation > 1 && state !== 'killed' && state !== 'left' ? ', started again' : ''}
        </span>
        <span className="node-count">
          {runs.length === 1 ? '1 run' : `${String(runs.length)} runs`}
        </span>
      </header>
      <div className="node-buttons">
        {state === 'up' ? (
          <>
            <button
              type="button"
              aria-label={`Kill ${name}`}
              onClick={() => {
                onPress({ press: 'kill', address });
              }}
            >
              Kill
            </button>
            <button
              type="button"
              aria-label={`Leave gracefully: ${name}`}
              onClick={() => {
                onPress({ press: 'leave', address });
              }}
            >
              Leave gracefully
            </button>
          </>
        ) : state === 'killed' || state === 'left' ? (
          <button
            type="button"
            aria-label={`Restart ${name}`}
            onClick={() => {
              onPress({ press: 'restart', address });
            }}
          >
            Restart
          </button>
        ) : null}
      </div>
      <Dots runs={runs} label={`Runs on ${name}`} selected={selected} onOpen={onOpen} />
    </section>
  );
}

interface DotsProps {
  readonly runs: readonly RunDot[];
  readonly label: string;
  readonly selected: string | undefined;
  readonly onOpen: (runId: string) => void;
}

function Dots({ runs, label, selected, onOpen }: DotsProps) {
  return (
    <ul className="dots" aria-label={label}>
      {runs.map((r) => (
        <li key={r.runId}>
          <button
            type="button"
            className={`dot spot-${r.spot}`}
            aria-label={`${r.runId}: ${SPOT_WORDS[r.spot].toLowerCase()}`}
            aria-pressed={r.runId === selected}
            title={`${r.runId}: ${SPOT_WORDS[r.spot].toLowerCase()}`}
            onClick={() => {
              onOpen(r.runId);
            }}
          />
        </li>
      ))}
    </ul>
  );
}

function Cost({ view }: { readonly view: ClusterView | undefined }) {
  return (
    <>
      <h2>What moving runs cost</h2>
      <p className="explain">
        A killed node can’t finish what it was doing, so the model calls it had in flight are made
        again on another node. A tool that isn’t safe to repeat, such as paging someone, is never
        run twice: the agent is told it may have run, and decides what to say. A node that leaves
        gracefully finishes its calls first, so it costs nothing.
      </p>
      {view === undefined ? null : (
        <>
          <p className="cost-total" aria-label="In all">
            <strong>In all:</strong> {costWords(view.total)} {String(view.calls.model)} model calls,{' '}
            {String(view.calls.tool)} tool calls and {String(view.pages)} pages so far.
          </p>
          {view.disruptions.length === 0 ? (
            <p className="explain">Nothing pressed yet. Kill a node to see what it costs.</p>
          ) : (
            <ol className="presses" aria-label="Presses, newest first">
              {view.disruptions.map((d) => (
                <li key={d.id} data-press={d.press}>
                  <span className="press-at">{clockOf(d.at)}</span>
                  <p>{pressWords(d)}</p>
                  <p className="press-cost">{costWords(d.cost)}</p>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </>
  );
}

interface RunPaneProps {
  readonly store: RunStore;
  readonly runId: string;
  readonly dot: RunDot | undefined;
  readonly marks: Readonly<Record<string, readonly Mark[]>>;
}

/** The selected run in the run view, from its journal, wherever it is now. */
function RunPane({ store, runId, dot, marks }: RunPaneProps) {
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
  const shownMarks = useMemo(() => {
    const list = live === undefined ? undefined : marks[live.runId];
    return new Map((list ?? []).map((m) => [m.seq, `On ${incarnationWords(m.node)}`]));
  }, [live, marks]);
  const where =
    dot === undefined
      ? ''
      : dot.address === undefined
        ? SPOT_WORDS[dot.spot]
        : `${SPOT_WORDS[dot.spot]}, ${dot.spot === 'finished' ? 'last on' : 'on'} ${nodeName(dot.address)}`;
  return (
    <>
      <h2>{runId}</h2>
      <p className="explain">
        {where === '' ? '' : `${where}. `}
        Its journal, step by step, read from the storage every node shares, so it’s the same run
        wherever it is. Each time it came back on a node, the timeline says which.
      </p>
      <RunTree runs={model.runs} selected={selected?.runId} onSelect={select} nameOf={nameOf} />
      <div className="steps-layout">
        <div>
          <h3>Steps</h3>
          <RunSteps selected={selected} runs={model.runs} onSelect={select} nameOf={nameOf} />
        </div>
        <section className="timeline" aria-labelledby="title-timeline">
          <h3 id="title-timeline">Timeline</h3>
          <RunTimeline run={live} selected={selected} onScrub={scrub} marks={shownMarks} />
        </section>
      </div>
    </>
  );
}
