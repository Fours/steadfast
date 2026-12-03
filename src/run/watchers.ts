// A sharded run's watches (decision 0021). A persistent actor's state is the fold of its journal,
// and refs can't be journaled, so the watches a run's incarnation holds live in this child, which
// the run uses as its own `reportTo` and `progressTo`. It passes on everything the run's tree tells
// it to each live watch, and forgets a watch nobody renews.

import { actor, type ActorContext, type ActorDef, type ActorRef } from '@kylewillett/troupe';
import type { RunProgress, RunReport, Watch } from './types.js';

/** The child's name under its run. No step's child can have it. */
export const WATCHERS = 'watchers';

/** What the watchers child takes. */
export type WatchersMsg =
  | RunProgress
  | RunReport
  | Watch
  /** The run has nothing left to do: stop, once what's ahead of this is passed on. */
  | { readonly type: 'close' }
  /** A watch's time is up. */
  | { readonly type: 'lapse'; readonly key: string };

interface Watching {
  readonly key: string;
  readonly reportTo?: ActorRef<RunReport>;
  readonly progressTo?: ActorRef<RunProgress>;
}

/** The live watches, and what a new one needs to hear first. */
interface WatchersState {
  readonly watches: readonly Watching[];
  /** The last `seq` told, for each run in the tree, in the order they were first heard. */
  readonly seqs: readonly (readonly [runId: string, seq: number])[];
  /** The root's report, once it has one. */
  readonly report?: RunReport;
}

function isRef(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { tell?: unknown }).tell === 'function' &&
    typeof (value as { path?: unknown }).path === 'string'
  );
}

/** What's wrong with a `watch`, which may come from a caller on another node, or nothing. */
export function watchProblem(msg: Watch): string | undefined {
  // Decoded from JSON on another node, so its type promises nothing.
  const raw: Record<string, unknown> = { ...msg };
  const { forMs, reportTo, progressTo } = raw;
  if (!(typeof forMs === 'number' && Number.isSafeInteger(forMs) && forMs > 0)) {
    return 'forMs must be a positive integer';
  }
  if (reportTo !== undefined && !isRef(reportTo)) return 'reportTo must be a ref';
  if (progressTo !== undefined && !isRef(progressTo)) return 'progressTo must be a ref';
  if (reportTo === undefined && progressTo === undefined) return 'give reportTo or progressTo';
  return undefined;
}

/** A watch's identity: its refs' paths, which name the node they're on. */
function keyOf(msg: Watch): string {
  return `${msg.reportTo?.path ?? ''} ${msg.progressTo?.path ?? ''}`;
}

/** Passes on a journaled event or a resume, and remembers how far each run in the tree has got. */
function progressed(
  state: WatchersState,
  msg: Extract<WatchersMsg, { readonly type: 'journaled' | 'resumed' }>,
): WatchersState {
  for (const w of state.watches) w.progressTo?.tell(msg);
  const known = state.seqs.some(([id]) => id === msg.runId);
  const seqs = known
    ? state.seqs.map(([id, s]) =>
        id === msg.runId ? ([id, Math.max(s, msg.seq)] as const) : ([id, s] as const),
      )
    : [...state.seqs, [msg.runId, msg.seq] as const];
  return { ...state, seqs };
}

/** Adds a watch, or renews one, and tells it where it joins and any report it missed. */
function watched(
  state: WatchersState,
  msg: Watch,
  ctx: ActorContext<WatchersMsg>,
  runId: string,
): WatchersState {
  const problem = watchProblem(msg);
  if (problem !== undefined) {
    ctx.log.warn(`${runId}: a watch was dropped: ${problem}`, { runId });
    return state;
  }
  const key = keyOf(msg);
  // A renewal, or the same caller's refs after a restart of this child, restarts the timer.
  ctx.timers.startSingle(key, { type: 'lapse', key }, msg.forMs);
  const known = state.watches.some((w) => w.key === key);
  if (!known) {
    // Where it joins: everything up to these is in the journal already.
    for (const [id, seq] of state.seqs) {
      msg.progressTo?.tell({ type: 'resumed', runId: id, seq });
    }
  }
  // Every watch hears a finished run's report, so a caller that missed it hears it again.
  if (state.report !== undefined) msg.reportTo?.tell(state.report);
  if (known) return state;
  const watching: Watching = {
    key,
    ...(msg.reportTo === undefined ? {} : { reportTo: msg.reportTo }),
    ...(msg.progressTo === undefined ? {} : { progressTo: msg.progressTo }),
  };
  return { ...state, watches: [...state.watches, watching] };
}

/** The watchers child for run `runId`. */
export function watchers(runId: string): ActorDef<WatchersMsg, WatchersState> {
  return actor<WatchersMsg, WatchersState>({
    initial: { watches: [], seqs: [] },
    receive: (state, msg, ctx) => {
      switch (msg.type) {
        case 'journaled':
        case 'resumed':
          return progressed(state, msg);
        case 'text':
          for (const w of state.watches) w.progressTo?.tell(msg);
          return state;
        case 'runFinished':
          // Only the root reports here: a sub-run reports to its parent.
          for (const w of state.watches) w.reportTo?.tell(msg);
          return { ...state, report: msg };
        case 'watch':
          return watched(state, msg, ctx, runId);
        case 'lapse':
          return { ...state, watches: state.watches.filter((w) => w.key !== msg.key) };
        case 'close':
          ctx.stop();
          return state;
        default:
          // Progress of a type this version doesn't know: a minor version can add types
          // (decision 0028), and only the ones above are passed on.
          return state;
      }
    },
  });
}
