// The evals page's state, as its worker's messages build it, with no React (milestone 4, T6). The
// first seed that breaks what the page is hunting for is shrunk and opened in the run view on its
// own, so a visitor who plants a bug sees it found without knowing where to click.
import type { FromWorker, Pace, ToWorker } from './messages.ts';
import { invariantFor, type PagePlant } from './plants.ts';
import type { Found, Opened, SeedResult, ToolChange } from './rehearser.ts';

/** How many of the latest seeds the strip shows. */
export const RECENT = 24;
/** How many failing seeds the page lists: the first ones, which are the ones to look at. */
export const FAILING = 20;

/** Everything the page shows. */
export interface EvalsState {
  /** The current start, from 1. 0 before the first. */
  readonly session: number;
  readonly plant?: PagePlant;
  readonly pace: Pace;
  readonly running: boolean;
  /** Seeds run since the start, and how many of them broke something. */
  readonly runs: number;
  readonly broken: number;
  /** The latest seeds, newest first. */
  readonly recent: readonly SeedResult[];
  /** The first seeds that broke something, in order. */
  readonly failing: readonly SeedResult[];
  /** The seed being shrunk, and the last one shrunk. */
  readonly hunting?: number;
  readonly found?: Found;
  /** The seed being opened, and the last one opened. */
  readonly opening?: number;
  readonly opened?: Opened;
  readonly changing: boolean;
  readonly change?: ToolChange;
  readonly error?: string;
}

/** The page before anything has run. */
export const INITIAL: EvalsState = {
  session: 0,
  pace: 'steady',
  running: false,
  runs: 0,
  broken: 0,
  recent: [],
  failing: [],
  changing: false,
};

/** A new state, and what to ask the worker because of it. */
export interface Next {
  readonly state: EvalsState;
  readonly send: readonly ToWorker[];
}

/** Starts seeds from 1, with `plant` planted or none, dropping what the last start found. */
export function start(state: EvalsState, plant: PagePlant | undefined): Next {
  const session = state.session + 1;
  const { change, changing, pace } = state;
  const next: EvalsState = {
    ...INITIAL,
    session,
    pace,
    running: true,
    changing,
    ...(plant === undefined ? {} : { plant }),
    ...(change === undefined ? {} : { change }),
  };
  const message: ToWorker =
    plant === undefined
      ? { t: 'start', session, from: 1, pace }
      : { t: 'start', session, from: 1, pace, plant };
  return { state: next, send: [message] };
}

/** Stops the seeds, or carries on from the next one. */
export function pause(state: EvalsState): Next {
  if (state.running) return { state: { ...state, running: false }, send: [{ t: 'stop' }] };
  const session = state.session + 1;
  const from = (state.recent[0]?.seed ?? 0) + 1;
  const { plant, pace } = state;
  return {
    state: { ...state, session, running: true },
    send: [
      plant === undefined
        ? { t: 'start', session, from, pace }
        : { t: 'start', session, from, pace, plant },
    ],
  };
}

/** Changes the pace. */
export function setPace(state: EvalsState, pace: Pace): Next {
  return { state: { ...state, pace }, send: [{ t: 'pace', pace }] };
}

/** Opens `seed`'s run in the run view. */
export function open(state: EvalsState, seed: number): Next {
  const { plant } = state;
  return {
    state: { ...state, opening: seed },
    send: [plant === undefined ? { t: 'open', seed } : { t: 'open', seed, plant }],
  };
}

/** Replays the recording against the changed tool. */
export function changeTool(state: EvalsState): Next {
  if (state.changing) return { state, send: [] };
  return { state: { ...state, changing: true }, send: [{ t: 'change' }] };
}

/** Whether `seed` broke what the page is hunting: the plant's invariant, or anything. */
function hunted(state: EvalsState, seed: SeedResult): boolean {
  if (seed.broke === undefined) return false;
  return state.plant === undefined || seed.broke.invariant === invariantFor(state.plant);
}

/** Takes a message from the worker. */
export function received(state: EvalsState, message: FromWorker): Next {
  switch (message.t) {
    case 'seeds': {
      // Seeds from an earlier start, or with another plant, are for a page that's gone.
      if (message.session !== state.session) return { state, send: [] };
      const results = message.results;
      const broke = results.filter((r) => r.broke !== undefined);
      const recent = [...results].reverse().concat(state.recent).slice(0, RECENT);
      const failing = state.failing.concat(broke).slice(0, FAILING);
      let next: EvalsState = {
        ...state,
        running: state.running && message.running,
        runs: state.runs + results.length,
        broken: state.broken + broke.length,
        recent,
        failing,
      };
      const send: ToWorker[] = [];
      const first = broke.find((r) => hunted(state, r));
      if (first !== undefined && state.found === undefined && state.hunting === undefined) {
        const { plant } = state;
        const seed = first.seed;
        next = { ...next, hunting: seed, opening: seed };
        send.push(
          plant === undefined ? { t: 'hunt', seed } : { t: 'hunt', seed, plant },
          plant === undefined ? { t: 'open', seed } : { t: 'open', seed, plant },
        );
      }
      return { state: next, send };
    }
    case 'found': {
      if (message.found.plant !== state.plant) return { state, send: [] };
      return { state: { ...without(state, 'hunting'), found: message.found }, send: [] };
    }
    case 'opened': {
      if (message.opened.plant !== state.plant) return { state, send: [] };
      return { state: { ...without(state, 'opening'), opened: message.opened }, send: [] };
    }
    case 'changed':
      return { state: { ...state, changing: false, change: message.change }, send: [] };
    case 'failed':
      return { state: { ...state, error: message.message }, send: [] };
  }
}

/** `state` with an optional field taken away, since `exactOptionalPropertyTypes` won't take undefined. */
function without(state: EvalsState, key: 'hunting' | 'opening'): EvalsState {
  const copy = { ...state };
  if (key === 'hunting') delete copy.hunting;
  else delete copy.opening;
  return copy;
}
