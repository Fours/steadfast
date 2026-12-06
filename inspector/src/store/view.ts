// The run view's model: what one run looks like, built from its events alone (decision 0012).
// Everything here is a pure function of a run's events, its fold and its previews, so a run read
// from the journal and one heard as progress give equal views.

import type {
  Agent,
  RunEvent,
  RunFold,
  RunState,
  TimelineCompaction,
  TimelineStep,
} from '@kylewillett/steadfast';

/** One event of a run, at its place in the run's stream. */
export interface JournaledEvent {
  /** 1, 2, 3, ... */
  readonly seq: number;
  readonly event: RunEvent;
}

/** What a run is doing, for the words the view shows. */
export type Activity =
  /** No events yet, or none the store has. */
  | 'starting'
  /** Waiting on the model, with no failed attempt at this step. */
  | 'thinking'
  /** Waiting on the model after a failed attempt at this step. */
  | 'retrying'
  /** Waiting on the model for a summary of the work so far, before the next step (decision 0031). */
  | 'compacting'
  /** Waiting on tools, none of them for a person. */
  | 'callingTools'
  /** Waiting on at least one call a person must approve. */
  | 'waitingForPerson'
  /** Done: the state's `outcome` says how. */
  | 'finished';

/** The text a live model call has streamed so far. Never journaled: the response replaces it. */
export interface Preview {
  /** The attempt it's from, from 1. */
  readonly attempt: number;
  readonly text: string;
}

/** A step, with what its model call has streamed while it's live. */
export interface StepView extends TimelineStep {
  /** Missing once the response is journaled, and for a step with nothing streamed. */
  readonly preview?: Preview;
}

/** The delegation in a parent run that started a sub-run. */
export interface ParentLink {
  readonly runId: string;
  readonly step: number;
  readonly callId: string;
}

/** One run, as the view shows it. A new object whenever anything in it changes. */
export interface RunView {
  readonly runId: string;
  /** Its agent's name. */
  readonly agent: string;
  /** Its journal stream, which is also its actor's persistence id in Backstage. */
  readonly streamId: string;
  /** Missing for a root. */
  readonly parent?: ParentLink;
  /** 0 for a root, 1 for its sub-runs, and so on. */
  readonly depth: number;
  /** Its events, in `seq` order, with none missing and none twice. */
  readonly events: readonly JournaledEvent[];
  /** The fold of `events`: the same state a recovering run has. */
  readonly state: RunState;
  readonly steps: readonly StepView[];
  /** Its compactions, in order, ending with the one in flight if there is one. */
  readonly compactions: readonly TimelineCompaction[];
  readonly activity: Activity;
  /** Why the store last failed to read the run, if it did. */
  readonly error?: string;
  /**
   * Why `state` and `steps` stop short of `events`, when one is of a type this version doesn't
   * know: it's from a later version, and the fold can't take it (decisions 0027 and 0028).
   */
  readonly newer?: string;
}

/** What the run is doing, from its state, steps and compactions. */
export function activityOf(
  state: RunState,
  steps: readonly TimelineStep[],
  compactions: readonly TimelineCompaction[] = [],
): Activity {
  if (state.phase === 'new') return 'starting';
  if (state.phase === 'finished') return 'finished';
  const { pending } = state;
  if (pending.kind === 'model') {
    // The fold lists a compaction in flight last, with no summary yet.
    const last = compactions.at(-1);
    if (last !== undefined && last.summary === undefined) return 'compacting';
    const current = steps.find((s) => s.step === state.step + 1);
    return current !== undefined && current.attempts.length > 0 ? 'retrying' : 'thinking';
  }
  if (pending.kind === 'tools') {
    const waiting = pending.callIds.some((id) => state.approvals[id]?.status === 'waiting');
    return waiting ? 'waitingForPerson' : 'callingTools';
  }
  // Running and waiting on nothing lasts no longer than the write it's in: the final response and
  // `runFinished` are journaled together. It reads as thinking until the rest is in.
  return 'thinking';
}

/**
 * A step's preview, if it should show: only while the step has no response, and only from an
 * attempt after every one that's known to have failed.
 */
export function previewFor(step: TimelineStep, preview: Preview | undefined): Preview | undefined {
  if (preview === undefined || step.response !== undefined) return undefined;
  return preview.attempt > step.attempts.length ? preview : undefined;
}

/** Where a run sits in its tree. */
export interface Placement {
  readonly parent?: ParentLink;
  readonly depth: number;
}

/** One run's view, from its events and their fold. */
export function runViewOf(
  agent: Agent,
  runId: string,
  events: readonly JournaledEvent[],
  fold: RunFold,
  previews: ReadonlyMap<number, Preview>,
  placement: Placement,
  error?: string,
  newer?: string,
): RunView {
  const steps = fold.steps.map((step): StepView => {
    const preview = previewFor(step, previews.get(step.step));
    return preview === undefined ? step : { ...step, preview };
  });
  return {
    runId,
    agent: agent.name,
    streamId: agent.persistenceId(runId),
    ...(placement.parent === undefined ? {} : { parent: placement.parent }),
    depth: placement.depth,
    events,
    state: fold.state,
    steps,
    compactions: fold.compactions,
    activity: activityOf(fold.state, fold.steps, fold.compactions),
    ...(error === undefined ? {} : { error }),
    ...(newer === undefined ? {} : { newer }),
  };
}
