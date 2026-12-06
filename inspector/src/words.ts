// The run view's words: what a run is doing, what each event did, and when, in sentences anyone
// can read (milestone 3's "Words first"). Plain functions of the view model, so they're tested
// without a page.

import type {
  Outcome,
  RunEvent,
  StopReason,
  TimelineStep,
  ToolResult,
  Usage,
} from '@kylewillett/steadfast';
import type { RunView } from './store/view.ts';

/** How each outcome reads. */
export const OUTCOME_WORDS: Readonly<Record<Outcome, string>> = {
  completed: 'Finished',
  refused: 'Finished: the model refused',
  maxOutputTokens: 'Finished: the answer ran past its length limit',
  stepsExceeded: 'Stopped: it ran out of steps',
  tokensExceeded: 'Stopped: it ran out of tokens',
  deadlineExceeded: 'Stopped: it ran out of time',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

/** Why the model stopped, in words. */
export const STOP_WORDS: Readonly<Record<StopReason, string>> = {
  endTurn: 'it had finished',
  toolUse: 'it wants to use tools',
  maxOutputTokens: 'it reached its length limit',
  refusal: 'it refused',
  paused: 'the provider paused the turn, to be continued',
};

/** What the run is doing now, in a few words. */
export function statusOf(run: RunView): string {
  const { state } = run;
  switch (run.activity) {
    case 'starting':
      return 'Starting';
    case 'thinking':
      return 'Thinking';
    case 'retrying':
      return 'Backing off, to ask the model again';
    case 'compacting':
      return 'Summarizing its work so far';
    case 'waitingForPerson':
      return 'Waiting for a person';
    case 'callingTools': {
      const pending = state.pending.kind === 'tools' ? state.pending.callIds : [];
      const step = run.steps.find((s) => s.step === state.step);
      const retrying = step?.tools.some(
        (call) =>
          pending.includes(call.callId) && call.result === undefined && call.attempts.length > 0,
      );
      return retrying === true ? 'Backing off, to try a tool again' : 'Calling tools';
    }
    case 'finished':
      return state.outcome === undefined ? 'Finished' : OUTCOME_WORDS[state.outcome];
  }
}

/** Token counts, short. */
export function tokensOf(usage: Usage): string {
  const total = usage.inputTokens + usage.outputTokens;
  return `${total.toLocaleString('en')} tokens`;
}

/** A wall-clock time on the agents' clock, as hh:mm:ss UTC. */
export function timeOf(ms: number): string {
  return new Date(ms).toISOString().slice(11, 19);
}

/** The time an event carries, on the agents' clock, if it carries one. */
export function eventTime(event: RunEvent): number | undefined {
  switch (event.type) {
    case 'runStarted':
      return event.startedAt;
    case 'approvalRequested':
      return event.requestedAt;
    case 'approvalDecided':
      return event.decidedAt;
    default:
      return undefined;
  }
}

/** What one event changed: the step and call it's about, and a sentence that says what it did. */
export interface Change {
  readonly step?: number;
  readonly callId?: string;
  /** Set when it's about the compaction before `step`, not the step's own model call. */
  readonly compaction?: true;
  readonly words: string;
}

/** A tool call's name in its step, or its id when the step doesn't have it. */
function callName(steps: readonly TimelineStep[], step: number, callId: string): string {
  return steps.find((s) => s.step === step)?.tools.find((c) => c.callId === callId)?.name ?? callId;
}

/** What a tool's result says, short. */
export function resultWords(result: ToolResult): string {
  if (result.ok) return 'returned';
  if (result.interrupted === true) return 'may or may not have run';
  return 'failed';
}

/**
 * What `event` changed, with the run's steps after it, for the timeline and for marking the step
 * a scrubbed view shows changed.
 */
export function changeOf(event: RunEvent, steps: readonly TimelineStep[]): Change {
  switch (event.type) {
    case 'runStarted':
      return { words: 'The run started' };
    case 'modelResponded': {
      const { response } = event;
      const calls = response.toolCalls.map((c) => c.name);
      return {
        step: event.step,
        words:
          calls.length === 0
            ? `The model answered step ${String(event.step)}`
            : `The model answered step ${String(event.step)}, and asked for ${calls.join(', ')}`,
      };
    }
    case 'toolFinished':
      return {
        step: event.step,
        callId: event.callId,
        words: `${callName(steps, event.step, event.callId)} ${resultWords(event.result)}`,
      };
    case 'transcriptCompacted':
      return {
        step: event.step,
        compaction: true,
        words: `The transcript was compacted before step ${String(event.step)}: a summary replaced ${String(event.replaced)} ${event.replaced === 1 ? 'turn' : 'turns'}`,
      };
    case 'attemptFailed':
      if (event.compacting === true) {
        return {
          step: event.step,
          compaction: true,
          words: 'The summary failed, and will be asked for again',
        };
      }
      return event.target.kind === 'model'
        ? { step: event.step, words: `The model call failed, and will be tried again` }
        : {
            step: event.step,
            callId: event.target.callId,
            words: `${callName(steps, event.step, event.target.callId)} failed, and will be tried again`,
          };
    case 'approvalRequested':
      return {
        step: event.step,
        callId: event.callId,
        words: `A person is asked to approve ${event.tool}`,
      };
    case 'approvalDecided':
      return {
        step: event.step,
        callId: event.callId,
        words: event.timedOut
          ? `Nobody decided on ${callName(steps, event.step, event.callId)} in time`
          : `${event.by} ${event.approved ? 'approved' : 'denied'} ${callName(steps, event.step, event.callId)}`,
      };
    case 'runFinished':
      return { words: OUTCOME_WORDS[event.outcome] };
    case 'subRunClosed':
      return { words: `A sub-run it stopped reported, having used ${tokensOf(event.usage)}` };
    default:
      // A later version can add events (decision 0028). The store never folds one it doesn't
      // know, but a view can still be handed one.
      return { words: 'Something this view doesn’t know about' };
  }
}
