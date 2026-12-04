// The run's state as a pure fold of its events. It runs again for every event on every recovery,
// and `readRun` folds the same events the same way, so it reads nothing but its arguments, never
// mutates them, and never throws for an event it has accepted (Troupe's 0012).

import type { ModelResponse, StopReason, ToolResult, Turn, Usage } from '../model.js';
import { VERSION } from '../version.js';
import { summaryTurn } from './compaction.js';
import { attemptKey, compactionKey, type Outcome, type RunEvent, type RunState } from './types.js';

const initial: RunState = {
  phase: 'new',
  input: '',
  startedAt: 0,
  limits: {},
  transcript: [],
  step: 0,
  usage: { inputTokens: 0, outputTokens: 0 },
  treeUsage: { inputTokens: 0, outputTokens: 0 },
  pending: { kind: 'none' },
  stepResults: [],
  approvals: {},
  attempts: {},
  unfinished: [],
};
/** The state before any event. */
export const initialState: RunState = Object.freeze(initial);

/** Two optional counts added up: missing only when both are. */
function addCount(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

/** Two usages added up. Cache counts appear once either usage has them. */
export function addUsage(a: Usage, b: Usage): Usage {
  const cacheReadTokens = addCount(a.cacheReadTokens, b.cacheReadTokens);
  const cacheWriteTokens = addCount(a.cacheWriteTokens, b.cacheWriteTokens);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
}

/** Whether a response asks for tools the run should now call. */
export function wantsTools(response: ModelResponse): boolean {
  return response.stop === 'toolUse' && response.toolCalls.length > 0;
}

/**
 * Whether the run goes on after a response: to its tool calls, or to the model again after a
 * pause. A response that does neither ends the run.
 */
export function continues(response: ModelResponse): boolean {
  return wantsTools(response) || response.stop === 'paused';
}

/** How a run ends on a response that doesn't ask for tools. */
export function outcomeOf(stop: StopReason): Outcome {
  switch (stop) {
    case 'endTurn':
      return 'completed';
    case 'maxOutputTokens':
      return 'maxOutputTokens';
    case 'refusal':
      return 'refused';
    case 'toolUse':
      // `toolUse` with no tool calls: the model said it would call something, and didn't.
      return 'failed';
    case 'paused':
      // Never asked: a paused response continues the run. Here so the switch stays exhaustive.
      return 'failed';
  }
}

/** The text a run finishes with after `response`. */
export function finalText(response: ModelResponse): string {
  if (response.stop === 'toolUse') return 'The model stopped to use a tool, but called none.';
  return response.text;
}

/** Applies one event. Pure. */
export function onEvent(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case 'runStarted':
      return runStarted(state, event);
    case 'modelResponded':
      return modelResponded(state, event);
    case 'approvalRequested':
      return approvalRequested(state, event);
    case 'approvalDecided':
      return approvalDecided(state, event);
    case 'toolFinished': {
      const next = toolFinished(state, event.callId, event.result);
      // A sub-run's usage counts once its delegation is in. An older journal's events have none.
      if (next === state || event.usage === undefined) return next;
      return { ...next, treeUsage: addUsage(next.treeUsage, event.usage) };
    }
    case 'attemptFailed': {
      const key =
        event.compacting === true
          ? compactionKey(event.step)
          : attemptKey(event.step, event.target);
      return { ...state, attempts: { ...state.attempts, [key]: (state.attempts[key] ?? 0) + 1 } };
    }
    case 'runFinished':
      return runFinished(state, event);
    case 'subRunClosed':
      return subRunClosed(state, event);
    case 'transcriptCompacted':
      return transcriptCompacted(state, event);
    default:
      // An event this version has never accepted, so throwing breaks no promise (Troupe's 0012).
      // Skipping it would resume the run in the wrong place, so the fold refuses (decision 0027).
      throw new Error(unknownEvent(state, event));
  }
}

/** One type of event. */
type EventOf<T extends RunEvent['type']> = Extract<RunEvent, { readonly type: T }>;

function runStarted(state: RunState, event: EventOf<'runStarted'>): RunState {
  return {
    ...state,
    phase: 'running',
    input: event.input,
    startedAt: event.startedAt,
    ...(event.version === undefined ? {} : { version: event.version }),
    // A journal from before limits existed has none.
    limits: event.limits ?? {},
    transcript: [{ role: 'user', text: event.input }],
    pending: { kind: 'model' },
  };
}

function modelResponded(state: RunState, event: EventOf<'modelResponded'>): RunState {
  const { response } = event;
  return {
    ...state,
    step: event.step,
    transcript: [...state.transcript, { role: 'assistant', response }],
    usage: addUsage(state.usage, response.usage),
    treeUsage: addUsage(state.treeUsage, response.usage),
    // A paused turn goes straight back to the model, with nothing added: the provider resumes
    // from the response itself. Its stop reason wins over any tool calls in it.
    pending:
      response.stop === 'paused'
        ? { kind: 'model' }
        : wantsTools(response)
          ? { kind: 'tools', callIds: response.toolCalls.map((c) => c.id) }
          : { kind: 'none' },
    stepResults: [],
    approvals: {},
  };
}

function approvalRequested(state: RunState, event: EventOf<'approvalRequested'>): RunState {
  // Only the current step's calls are asked about, in the write of the response that made them.
  if (event.step !== state.step) return state;
  const approval = {
    status: 'waiting' as const,
    requestedAt: event.requestedAt,
    ...(event.timeoutMs === undefined ? {} : { timeoutMs: event.timeoutMs }),
  };
  return { ...state, approvals: { ...state.approvals, [event.callId]: approval } };
}

function approvalDecided(state: RunState, event: EventOf<'approvalDecided'>): RunState {
  const approval = state.approvals[event.callId];
  if (event.step !== state.step || approval === undefined) return state;
  const status = event.approved ? ('approved' as const) : ('denied' as const);
  return {
    ...state,
    approvals: { ...state.approvals, [event.callId]: { ...approval, status } },
  };
}

function runFinished(state: RunState, event: EventOf<'runFinished'>): RunState {
  return {
    ...state,
    phase: 'finished',
    pending: { kind: 'none' },
    // Kept, so a finished run can close whatever sub-runs they had started (decision 0008).
    unfinished: state.pending.kind === 'tools' ? state.pending.callIds : [],
    outcome: event.outcome,
    text: event.text,
  };
}

function transcriptCompacted(state: RunState, event: EventOf<'transcriptCompacted'>): RunState {
  const { usage } = event.response;
  return {
    ...state,
    // Everything before is replaced, thinking and all: the summary is what the run goes on with.
    transcript: [summaryTurn(state.input, event.summary)],
    usage: addUsage(state.usage, usage),
    treeUsage: addUsage(state.treeUsage, usage),
    compactions: (state.compactions ?? 0) + 1,
  };
}

function subRunClosed(state: RunState, event: EventOf<'subRunClosed'>): RunState {
  // `unfinished` is filled only as `runFinished` folds, so this also covers a run that hasn't
  // finished. The run only persists a report for a sub-run it's closing, so this is never true of
  // a journaled event, and a no-op rather than a throw, as for a tool's result.
  if (!state.unfinished.includes(event.callId)) return state;
  return {
    ...state,
    // Closed, so a run spawned again doesn't close it a second time.
    unfinished: state.unfinished.filter((id) => id !== event.callId),
    treeUsage: addUsage(state.treeUsage, event.usage),
  };
}

/** Why the fold refuses `event`: what it is, and which versions wrote and read it. */
function unknownEvent(state: RunState, event: never): string {
  // The journal is JSON from outside this version, so the event can be anything at all.
  const raw: unknown = event;
  const type = typeof raw === 'object' && raw !== null && 'type' in raw ? raw.type : undefined;
  const what = typeof type === 'string' ? `an event of type "${type}"` : 'an event with no type';
  const writer =
    state.version === undefined ? "a version that didn't record one" : `Steadfast ${state.version}`;
  return (
    `Steadfast ${VERSION} can't fold this run's journal: it has ${what}, which ${VERSION} ` +
    `doesn't know, in a run started by ${writer}. A journal from a newer version can't be read ` +
    `by an older one.`
  );
}

function toolFinished(state: RunState, callId: string, result: ToolResult): RunState {
  const { pending } = state;
  // The run only persists results it's waiting on, so this is never true of a journaled event.
  // It's a no-op rather than a throw, since onEvent must never throw for an accepted event.
  if (pending.kind !== 'tools' || !pending.callIds.includes(callId)) return state;
  const stepResults = [...state.stepResults, { callId, result }];
  const callIds = pending.callIds.filter((id) => id !== callId);
  if (callIds.length > 0) return { ...state, pending: { kind: 'tools', callIds }, stepResults };
  // Every call of the step is in: they go to the model as one turn, in the order it called them,
  // whichever order they finished in.
  const turn: Turn = { role: 'toolResults', results: inCallOrder(state.transcript, stepResults) };
  return {
    ...state,
    transcript: [...state.transcript, turn],
    pending: { kind: 'model' },
    stepResults: [],
  };
}

function inCallOrder(
  transcript: readonly Turn[],
  results: RunState['stepResults'],
): RunState['stepResults'] {
  // While tools are pending, the last turn is the response that called them.
  const last = transcript.at(-1);
  const order = last?.role === 'assistant' ? last.response.toolCalls.map((c) => c.id) : [];
  return [...results].sort((a, b) => order.indexOf(a.callId) - order.indexOf(b.callId));
}
