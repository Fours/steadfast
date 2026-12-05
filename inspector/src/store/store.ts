// The run view's store: progress and journal reads in, a view model out, with no React and no
// clock of its own (decision 0012). Each run's events are kept by `seq`, and the view shows only
// the unbroken stretch from 1, so it never shows a run with an event missing or one twice. Where
// progress was lost, it reads the journal (decision 0009). Its time is the journal's and
// progress's, so the same inputs give the same view, and a paused system freezes it.

import {
  foldRun,
  type Agent,
  type RunEvent,
  type RunFold,
  type RunProgress,
  type RunTimeline,
} from '@kylewillett/steadfast';
import { matchStream, type RunRef } from './streams.ts';
import {
  runViewOf,
  type JournaledEvent,
  type ParentLink,
  type Preview,
  type RunView,
} from './view.ts';

/**
 * Every type of event this version folds. A record, so a type added to `RunEvent` has to be added
 * here too.
 */
const KNOWN: Readonly<Record<RunEvent['type'], true>> = {
  runStarted: true,
  modelResponded: true,
  toolFinished: true,
  attemptFailed: true,
  approvalRequested: true,
  approvalDecided: true,
  runFinished: true,
  subRunClosed: true,
  transcriptCompacted: true,
};

/**
 * How many of `events`' first `upTo` the fold can take: those before the first of a type this
 * version doesn't know. A minor version can add types (decision 0028), and the fold refuses one it
 * doesn't know (0027), so the view folds what comes before it and says why it stops there.
 */
function foldable(events: readonly (RunEvent | undefined)[], upTo: number): number {
  for (let i = 0; i < upTo; i++) {
    const event = events[i];
    if (event === undefined || !Object.hasOwn(KNOWN, event.type)) return i;
  }
  return upTo;
}

/** What the view says of a run it shows only up to an event of a type it doesn't know. */
function unknownNotice(run: Run): string | undefined {
  const at = foldable(run.events, run.contiguous);
  if (at === run.contiguous) return undefined;
  const type = run.events[at]?.type ?? 'unknown';
  return (
    `Event ${String(at + 1)} is of type "${type}", which this view doesn't know, so it's from a ` +
    `later version of Steadfast. The run is shown as of event ${String(at)}.`
  );
}

/** What the store reads from and shows. */
export interface RunStoreInputs {
  /** The agents whose runs it shows: roots, and every agent they delegate to. */
  readonly agents: readonly Agent[];
  /**
   * Reads a run back, up to `upTo` events or all of them. The demo passes `readRun`. A later
   * server can carry it as JSON, and the store won't change.
   */
  readonly read: (agent: Agent, runId: string, upTo?: number) => Promise<RunTimeline>;
}

/** The selected run, live or as it was at one `seq`. */
export interface SelectedView {
  readonly runId: string;
  /** Missing when it's live. */
  readonly seq?: number;
  /** Missing while the store reads it, or when it doesn't know the run. */
  readonly run?: RunView;
  /** The event that took the run to `seq`, so the view can mark what it changed. */
  readonly at?: JournaledEvent;
}

/** Everything the run view shows. */
export interface RunViewModel {
  /** Every run the store knows of, roots first, each followed by the sub-runs under it. */
  readonly runs: readonly RunView[];
  readonly selected?: SelectedView;
}

/** The store: fed progress and selections, read through {@link RunStore.view}. */
export interface RunStore {
  /** Shows a root run, such as one the page started. Its sub-runs come from its journal. */
  add(agent: Agent, runId: string): void;
  /** Every progress message of every run in the tree, through one `onProgress`. */
  progress(message: RunProgress): void;
  /** Selects a run: live with no `seq`, or as it was after event `seq`. `undefined` clears it. */
  select(runId: string | undefined, seq?: number): void;
  /** The current view model. The same object until something changes. */
  view(): RunViewModel;
  /** Calls `listener` after every change. Returns a function that stops it. */
  subscribe(listener: () => void): () => void;
  /** The run a Backstage stream id names, so selecting its actor can select the run. */
  runForStream(streamId: string): { readonly agent: string; readonly runId: string } | undefined;
  /** Resolves once no read is in flight. */
  idle(): Promise<void>;
}

/** One run the store knows of. Mutable: the view is built from it when something changes. */
interface Run {
  readonly agent: Agent;
  readonly runId: string;
  readonly parent?: ParentLink;
  readonly depth: number;
  /** `events[seq - 1]`, with holes where progress was lost. */
  readonly events: (RunEvent | undefined)[];
  /** The events 1 to `contiguous` are all here. */
  contiguous: number;
  /** The highest `seq` the store has heard of, from `journaled` or `resumed`. */
  heard: number;
  /** The `upTo` of the furthest read in flight, `Infinity` for a whole read, or 0. */
  reading: number;
  /**
   * Why whole reads were asked for, each with the `contiguous` it was asked at, so the same reason
   * never asks twice with the same events. A new reason may: it's news the last read couldn't have.
   */
  readonly wholeReads: Set<string>;
  /** The fold of events 1 to `contiguous`, or to the first of a type this version doesn't know. */
  fold: RunFold;
  foldAt: number;
  /** By step. */
  readonly previews: Map<number, Preview>;
  /** Sub-runs, in the order the run's journal started them. */
  readonly children: string[];
  /** Folds of earlier points, by `seq`, for scrubbing. History doesn't change. */
  readonly scrubs: Map<number, { events: readonly JournaledEvent[]; fold: RunFold }>;
  /** The `seq`s being read for scrubbing. */
  readonly scrubReads: Set<number>;
  error?: string;
  /** `heard` when a read last failed, so a gap isn't read again until there's more to read. */
  failedAt?: number;
  view?: { readonly version: number; readonly view: RunView };
  /** Goes up whenever the run's view may have changed. */
  version: number;
}

/**
 * A store for the run view. It reads runs only through `inputs.read`, and takes progress as plain
 * values, so it works the same for a run in this page, on a server, or recorded.
 * @throws TypeError at once for bad inputs.
 */
export function createRunStore(inputs: RunStoreInputs): RunStore {
  const { agents, read } = checkInputs(inputs);
  const byName = new Map(agents.map((a) => [a.name, a]));
  const runs = new Map<string, Run>();
  const roots: string[] = [];
  /** Progress for runs the store doesn't know yet, kept until a parent's journal names them. */
  const orphans = new Map<string, RunProgress[]>();
  const listeners = new Set<() => void>();
  let selection: { runId: string; seq?: number } | undefined;
  let version = 0;
  let built: { version: number; view: RunViewModel } | undefined;
  let reads = 0;
  let waiters: (() => void)[] = [];

  const changed = (run?: Run): void => {
    if (run !== undefined) run.version++;
    version++;
    for (const listener of [...listeners]) listener();
  };

  const newRun = (
    agent: Agent,
    runId: string,
    placement: { parent?: ParentLink; depth: number },
  ) => {
    const run: Run = {
      agent,
      runId,
      ...(placement.parent === undefined ? {} : { parent: placement.parent }),
      depth: placement.depth,
      events: [],
      contiguous: 0,
      heard: 0,
      reading: 0,
      wholeReads: new Set(),
      fold: foldRun(agent, runId, []),
      foldAt: 0,
      previews: new Map(),
      children: [],
      scrubs: new Map(),
      scrubReads: new Set(),
      version: 0,
    };
    runs.set(runId, run);
    const waiting = orphans.get(runId);
    if (waiting !== undefined) {
      orphans.delete(runId);
      for (const message of waiting) apply(run, message);
    }
    settle(run);
    return run;
  };

  const startRead = (run: Run, upTo: number): void => {
    run.reading = Math.max(run.reading, upTo);
    reads++;
    read(run.agent, run.runId, upTo === Infinity ? undefined : upTo)
      .then(
        (timeline) => {
          for (const { seq, event } of timeline.events) {
            if (seq > run.contiguous && run.events[seq - 1] === undefined) {
              run.events[seq - 1] = event;
            }
          }
          delete run.error;
          delete run.failedAt;
        },
        (error: unknown) => {
          run.error = error instanceof Error ? error.message : String(error);
          run.failedAt = run.heard;
        },
      )
      .finally(() => {
        if (run.reading === upTo) run.reading = 0;
        settle(run);
        changed(run);
        reads--;
        if (reads === 0) {
          const done = waiters;
          waiters = [];
          for (const resolve of done) resolve();
        }
      });
  };

  /** Reads the whole run, unless it already has for `reason` with the events it has now. */
  const readWhole = (run: Run, reason: 'finishing' | 'finished' | 'orphan' | 'selected'): void => {
    const key = `${reason}@${String(run.contiguous)}`;
    if (run.reading === Infinity || run.wholeReads.has(key)) return;
    run.wholeReads.add(key);
    startRead(run, Infinity);
  };

  /**
   * Brings a run up to date with what it has: its unbroken events, their fold, its previews and
   * sub-runs. Then reads whatever it can tell it's missing.
   */
  const settle = (run: Run): void => {
    while (run.events[run.contiguous] !== undefined) run.contiguous++;
    const upTo = foldable(run.events, run.contiguous);
    if (run.foldAt !== upTo) {
      run.fold = foldRun(run.agent, run.runId, run.events.slice(0, upTo) as RunEvent[]);
      run.foldAt = upTo;
    }
    for (const step of run.fold.steps) {
      if (step.response !== undefined) run.previews.delete(step.step);
    }
    findSubRuns(run);
    // A gap: an event was told that the store hasn't the ones before.
    if (run.heard > run.contiguous) {
      if (run.reading < run.heard && run.failedAt !== run.heard) startRead(run, run.heard);
      return;
    }
    // Running but waiting on nothing never lasts past the write it's in, since the final
    // response and `runFinished` are journaled together, so the rest is in the journal.
    const { state } = run.fold;
    if (state.phase === 'running' && state.pending.kind === 'none') readWhole(run, 'finishing');
  };

  /** Adds the sub-runs the run's journal started, and reads any whose result is in but not its end. */
  const findSubRuns = (run: Run): void => {
    for (const step of run.fold.steps) {
      for (const call of step.tools) {
        if (call.subRun === undefined) continue;
        const agent = byName.get(call.subRun.agent);
        // An agent the store wasn't given can't be read, so its runs aren't shown.
        if (agent === undefined) continue;
        let child = runs.get(call.subRun.runId);
        if (child === undefined) {
          run.children.push(call.subRun.runId);
          const parent = { runId: run.runId, step: step.step, callId: call.callId };
          child = newRun(agent, call.subRun.runId, { parent, depth: run.depth + 1 });
        }
        // The delegation's result means the sub-run has finished, so its end is in its journal.
        if (call.result !== undefined && child.fold.state.phase !== 'finished')
          readWhole(child, 'finished');
      }
    }
  };

  const apply = (run: Run, message: RunProgress): void => {
    switch (message.type) {
      case 'resumed':
        // A new incarnation streams its attempts afresh, so what the last one streamed goes.
        run.previews.clear();
        run.heard = Math.max(run.heard, message.seq);
        break;
      case 'journaled':
        run.heard = Math.max(run.heard, message.seq);
        if (message.seq > run.contiguous && run.events[message.seq - 1] === undefined) {
          run.events[message.seq - 1] = message.event;
        }
        break;
      case 'text': {
        const step = run.fold.steps.find((s) => s.step === message.step);
        if (step?.response !== undefined) return;
        // Text from an attempt the journal says failed is kept, but never shown (previewFor), since
        // the store may hear the text before it hears of the failure.
        const current = run.previews.get(message.step);
        if (current === undefined || current.attempt < message.attempt) {
          run.previews.set(message.step, { attempt: message.attempt, text: message.text });
        } else if (current.attempt === message.attempt) {
          run.previews.set(message.step, { ...current, text: current.text + message.text });
        }
        return;
      }
      default:
        // Progress of a type this view doesn't know: a minor version can add types (decision
        // 0028), and the view shows what it does know.
        return;
    }
    settle(run);
  };

  const scrub = (run: Run, seq: number): void => {
    if (run.scrubs.has(seq) || run.scrubReads.has(seq)) return;
    if (seq <= run.contiguous) {
      const events = run.events.slice(0, seq) as RunEvent[];
      run.scrubs.set(seq, {
        events: events.map((event, i) => ({ seq: i + 1, event })),
        fold: foldRun(run.agent, run.runId, events.slice(0, foldable(events, events.length))),
      });
      return;
    }
    run.scrubReads.add(seq);
    reads++;
    read(run.agent, run.runId, seq)
      .then(
        (timeline) => {
          run.scrubs.set(seq, {
            events: timeline.events.map(({ seq: s, event }) => ({ seq: s, event })),
            fold: {
              state: timeline.state,
              steps: timeline.steps,
              compactions: timeline.compactions,
            },
          });
        },
        (error: unknown) => {
          run.error = error instanceof Error ? error.message : String(error);
        },
      )
      .finally(() => {
        run.scrubReads.delete(seq);
        changed(run);
        reads--;
        if (reads === 0) {
          const done = waiters;
          waiters = [];
          for (const resolve of done) resolve();
        }
      });
  };

  const viewOf = (run: Run): RunView => {
    if (run.view?.version === run.version) return run.view.view;
    const events = run.events
      .slice(0, run.contiguous)
      .map((event, i) => ({ seq: i + 1, event: event as RunEvent }));
    const { agent, runId, fold, previews, error } = run;
    const view = runViewOf(agent, runId, events, fold, previews, run, error, unknownNotice(run));
    run.view = { version: run.version, view };
    return view;
  };

  const selectedView = (): SelectedView | undefined => {
    if (selection === undefined) return undefined;
    const { runId, seq } = selection;
    const run = runs.get(runId);
    if (run === undefined) return seq === undefined ? { runId } : { runId, seq };
    if (seq === undefined) return { runId, run: viewOf(run) };
    const scrubbed = run.scrubs.get(seq);
    if (scrubbed === undefined) return { runId, seq };
    const at = scrubbed.events[seq - 1];
    return {
      runId,
      seq,
      // History has no previews: they're never journaled.
      run: runViewOf(run.agent, runId, scrubbed.events, scrubbed.fold, new Map(), run),
      ...(at === undefined ? {} : { at }),
    };
  };

  const inTreeOrder = (): RunView[] => {
    const out: RunView[] = [];
    const visit = (runId: string): void => {
      const run = runs.get(runId);
      if (run === undefined) return;
      out.push(viewOf(run));
      for (const child of run.children) visit(child);
    };
    for (const root of roots) visit(root);
    return out;
  };

  return {
    add(agent, runId) {
      if (!agents.includes(agent)) {
        throw new TypeError('RunStore.add: agent must be one of the agents the store was given');
      }
      checkRunId(runId, 'RunStore.add');
      if (runs.has(runId)) return;
      roots.push(runId);
      newRun(agent, runId, { depth: 0 });
      changed();
    },

    progress(message) {
      const run = runs.get(message.runId);
      if (run === undefined) {
        const waiting = orphans.get(message.runId) ?? [];
        waiting.push(message);
        orphans.set(message.runId, waiting);
        // A sub-run the store hasn't heard of means its parent's delegation was lost, so the
        // nearest run it knows above it reads its journal.
        const above = [...runs.values()]
          .filter((r) => message.runId.startsWith(`${r.runId}/`))
          .sort((a, b) => b.runId.length - a.runId.length)[0];
        if (above !== undefined) readWhole(above, 'orphan');
        return;
      }
      apply(run, message);
      changed(run);
    },

    select(runId, seq) {
      if (runId !== undefined) checkRunId(runId, 'RunStore.select');
      if (seq !== undefined && !(Number.isSafeInteger(seq) && seq >= 0)) {
        throw new TypeError(
          `RunStore.select: seq must be a non-negative integer, got ${String(seq)}`,
        );
      }
      selection = runId === undefined ? undefined : seq === undefined ? { runId } : { runId, seq };
      const run = runId === undefined ? undefined : runs.get(runId);
      if (run !== undefined) {
        if (seq !== undefined) scrub(run, seq);
        // A run known only from its parent's journal is read when it's first looked at.
        else if (run.heard === 0 && run.contiguous === 0) readWhole(run, 'selected');
      }
      changed();
    },

    view() {
      if (built?.version === version) return built.view;
      const selected = selectedView();
      const view: RunViewModel = {
        runs: inTreeOrder(),
        ...(selected === undefined ? {} : { selected }),
      };
      built = { version, view };
      return view;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    runForStream(streamId) {
      const known = (ref: RunRef): boolean => runs.get(ref.runId)?.agent === ref.agent;
      const ref = matchStream(agents, streamId, known);
      return ref === undefined ? undefined : { agent: ref.agent.name, runId: ref.runId };
    },

    idle() {
      if (reads === 0) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

function checkInputs(inputs: unknown): RunStoreInputs {
  if (typeof inputs !== 'object' || inputs === null) {
    throw new TypeError('createRunStore: inputs must be an object');
  }
  const { agents, read } = inputs as { agents?: unknown; read?: unknown };
  if (!Array.isArray(agents) || agents.length === 0) {
    throw new TypeError('createRunStore: agents must be a non-empty array');
  }
  const names = new Set<string>();
  for (const a of agents as Agent[]) {
    if (names.has(a.name)) throw new TypeError(`createRunStore: two agents are named "${a.name}"`);
    names.add(a.name);
  }
  if (typeof read !== 'function') throw new TypeError('createRunStore: read must be a function');
  return inputs as RunStoreInputs;
}

function checkRunId(runId: unknown, where: string): void {
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError(`${where}: runId must be a non-empty string`);
  }
}
