// Reading a run back from its journal, with no model and no actor. It folds the events through the
// run's own `onEvent`, so what it shows is exactly what a recovering run would see (decision 0005).
// It's the base for the example's `--show`, milestone 3's run view and milestone 4's replays.
// `foldRun` is the same fold over events a caller already has, such as the run view's, which hears
// them as progress (decision 0012).

import type { Agent } from './agent.js';
import type { JsonValue } from './json.js';
import type { ModelRequest, ModelResponse, ToolResult, Turn } from './model.js';
import { depthLeftOf } from './run/budget.js';
import { compactionDue } from './run/compaction.js';
import { compactionRequestOf, requestOf, toolSpecsOf } from './run/request.js';
import { initialState, onEvent } from './run/state.js';
import { isDelegation, planSubRun } from './run/sub-run.js';
import type { RunEvent, RunState, StepError } from './run/types.js';

/** What {@link readRun} takes. */
export interface ReadRunOptions {
  /** Read only the first `upTo` events, to see the run as it was then. Default: every event. */
  readonly upTo?: number;
}

/** One journaled event, where it sits in the run's stream, and when it was written. */
export interface TimelineEvent {
  /** Its place in the run's stream: 1, 2, 3, ... */
  readonly seq: number;
  /** The journal's wall-clock ms when it was appended. For people, never for ordering. */
  readonly timestamp: number;
  /** The event, as it was journaled. The entry around it adds `seq` and `timestamp`. */
  readonly event: RunEvent;
}

/** A failed attempt, and the event that journaled it. */
export interface TimelineAttempt {
  /** The `seq` of the `attemptFailed` event. */
  readonly seq: number;
  /** Why the attempt failed. */
  readonly error: StepError;
  /**
   * When the run heard of the failure, in ms on the agent's clock. Missing in a journal from
   * before 0.2.0.
   */
  readonly failedAt?: number;
}

/** The sub-run a delegation started: its agent's name and its run id. */
export interface TimelineSubRun {
  /** The sub-agent's name. Its `Agent` is the delegation tool's `delegatesTo`. */
  readonly agent: string;
  /** Pass it to `readRun` with the sub-agent to read the sub-run. */
  readonly runId: string;
}

/** A call's approval: the request, and the decision once there is one (decision 0007). */
export interface TimelineApproval {
  /** The `seq` of the `approvalRequested` event. */
  readonly requestedSeq: number;
  /** When the run asked, in ms on the agent's clock. */
  readonly requestedAt: number;
  /** How long the call could wait, from `requestedAt`. Missing when it waited for good. */
  readonly timeoutMs?: number;
  /** Missing while the call waits. */
  readonly decision?: {
    readonly seq: number;
    readonly approved: boolean;
    readonly by: string;
    readonly note?: string;
    readonly decidedAt: number;
    readonly timedOut?: true;
  };
}

/** One tool call of a step: what the model asked for, the failed attempts, and the result. */
export interface TimelineToolCall {
  /** The model's id for the call. */
  readonly callId: string;
  /** The name of the tool the model called. */
  readonly name: string;
  /** The input the model gave it. */
  readonly input: JsonValue;
  /** Failed attempts at the call, in order. */
  readonly attempts: readonly TimelineAttempt[];
  /** Missing while the call hasn't finished. */
  readonly result?: ToolResult;
  /** The `seq` of the event that journaled `result`. */
  readonly resultSeq?: number;
  /**
   * For a call to a delegation, the sub-run it started, derived as the run derives it. Missing for
   * other tools, and for a delegation that couldn't start, such as one with no depth left.
   */
  readonly subRun?: TimelineSubRun;
  /** Missing for a call nobody was asked about. */
  readonly approval?: TimelineApproval;
}

/**
 * One step: a model call, and the tool calls its response asked for. The step a run is waiting on
 * the model for is one too, before anything about it is journaled.
 */
export interface TimelineStep {
  /** From 1: the step's model call is the run's `step`-th. */
  readonly step: number;
  /**
   * What the step's model call was asked: the agent's system prompt and tools, and the transcript
   * as it was when the call started. Every attempt at the call was asked the same. Derived, never
   * journaled: `system` and `tools` come from the agent passed to `readRun`, as it is now, which
   * may not be what the run was given.
   */
  readonly request: ModelRequest;
  /** Failed attempts at the step's model call, in order. */
  readonly attempts: readonly TimelineAttempt[];
  /** Missing while the model hasn't answered, or if the run ended before it did. */
  readonly response?: ModelResponse;
  /** The `seq` of the event that journaled `response`. */
  readonly responseSeq?: number;
  /** In the order the model called them. */
  readonly tools: readonly TimelineToolCall[];
}

/**
 * A compaction of the run's transcript (decision 0031): the summarizing call before `step`, its
 * failed attempts, and the summary once it's journaled. A compaction the run is waiting on is one
 * too, before anything about it is journaled.
 */
export interface TimelineCompaction {
  /** The step the compaction came before: the run had taken `step - 1` steps. */
  readonly step: number;
  /**
   * What the summarizing call was asked: the agent's system prompt and tools, the transcript as it
   * was, and the turn asking for the summary. Derived, never journaled, as a step's request is.
   */
  readonly request: ModelRequest;
  /** Failed attempts at the summarizing call, in order. */
  readonly attempts: readonly TimelineAttempt[];
  /** The summarizing call's response, verbatim. Missing until it's journaled. */
  readonly response?: ModelResponse;
  /** The `seq` of the `transcriptCompacted` event. Missing until it's journaled. */
  readonly responseSeq?: number;
  /** The summary's text, which the run carries on from. Missing until it's journaled. */
  readonly summary?: string;
  /** How many turns of the transcript the summary replaced. Missing until it's journaled. */
  readonly replaced?: number;
}

/** A run's events folded, from {@link foldRun}. */
export interface RunFold {
  /** The run's state after the last event: the same fold a recovering run makes. */
  readonly state: RunState;
  /**
   * The events grouped by step, in step order, ending with the step in flight if there is one. A
   * step whose model call waits on a compaction isn't in flight yet: the compaction is.
   */
  readonly steps: readonly TimelineStep[];
  /**
   * The run's compactions, in order, ending with the one in flight if there is one. Empty for a
   * run whose agent has no `context` (decision 0031).
   */
  readonly compactions: readonly TimelineCompaction[];
}

/** A run as its journal tells it, from {@link readRun}. */
export interface RunTimeline extends RunFold {
  /** Every event read, in `seq` order. */
  readonly events: readonly TimelineEvent[];
}

/** Events per journal read. */
const PAGE = 256;
const KEYS = new Set(['upTo']);

/**
 * Reads a run back from `agent`'s journal: its state, its events and its steps. It never calls
 * the model or a tool, and needs no actor system, so it works on a run that's finished, one that's
 * running elsewhere, and one that crashed. Snapshots are skipped, so the state is exact at any
 * `upTo`.
 *
 * It reads what's journaled when it's called, so a run still going may have more to come. On
 * the testkit, settle or advance the kit first, and await `readRun` after. Code of yours that
 * awaits `readRun` before it calls `startRun` or `decide` hasn't reached the run when `settle`
 * returns: settle and advance until its promise has settled.
 * @example How a run ended
 * ```ts
 * import { readRun, type Agent } from '@kylewillett/steadfast';
 * declare const triage: Agent;
 *
 * const { state, events } = await readRun(triage, 'incident-4211');
 * if (state.phase === 'finished') {
 *   // `outcome` is a string, such as 'completed' or 'cancelled', and `text` says why.
 *   console.log(state.outcome, state.text, state.treeUsage);
 * }
 * // Each entry wraps a journaled event with its `seq` and `timestamp`.
 * const results = events.filter((e) => e.event.type === 'toolFinished').length;
 * ```
 * @throws TypeError at once for a bad `runId` or bad options.
 * @returns A promise that rejects with a RangeError when `upTo` is past the journal's end, and with
 * an Error when the journal has an event this version doesn't know, such as one a newer version
 * wrote, naming both versions (decision 0027).
 */
export function readRun(
  agent: Agent,
  runId: string,
  options: ReadRunOptions = {},
): Promise<RunTimeline> {
  const upTo = checkArgs(runId, options);
  return read(agent, runId, upTo);
}

function checkArgs(runId: unknown, options: unknown): number {
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError('readRun: runId must be a non-empty string');
  }
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('readRun: options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`readRun: unknown option "${key}"`);
  }
  const { upTo } = options as { upTo?: unknown };
  if (upTo === undefined) return Infinity;
  if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo) || upTo < 0) {
    throw new TypeError(
      `readRun: upTo must be a non-negative integer, got ${typeof upTo === 'number' ? String(upTo) : typeof upTo}`,
    );
  }
  return upTo;
}

async function read(agent: Agent, runId: string, upTo: number): Promise<RunTimeline> {
  const id = agent.persistenceId(runId);
  const events: TimelineEvent[] = [];
  let state = initialState;
  for (;;) {
    const want = Math.min(PAGE, upTo - events.length);
    if (want <= 0) break;
    const page = await agent.persistence.journal.read(id, events.length + 1, want);
    for (const stored of page) {
      const seq = events.length + 1;
      if (stored.seq !== seq) {
        throw new Error(
          `readRun: ${id} skips from event ${String(seq - 1)} to ${String(stored.seq)}`,
        );
      }
      // The run's events are its own and have no schema, as the run's recovery reads them.
      const event = stored.event as RunEvent;
      state = onEvent(state, event);
      events.push({ seq, timestamp: stored.timestamp, event });
    }
    if (page.length < want) break;
  }
  if (upTo !== Infinity && events.length < upTo) {
    throw new RangeError(
      `readRun: ${id} ends at event ${String(events.length)}, before ${String(upTo)}`,
    );
  }
  return {
    ...fold(
      agent,
      runId,
      events.map((e) => e.event),
    ),
    events,
  };
}

/**
 * Folds a run's events as {@link readRun} does, for a caller that already has them, such as one
 * that hears them as `journaled` progress. `events[i]` is the event at `seq` i + 1, and each `seq`
 * in the steps counts that way. Pure: it reads nothing but its arguments.
 * @throws TypeError at once for a bad `runId`, or when `events` isn't an array.
 * @throws Error when an event is one this version doesn't know, as {@link readRun} rejects.
 */
export function foldRun(agent: Agent, runId: string, events: readonly RunEvent[]): RunFold {
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError('foldRun: runId must be a non-empty string');
  }
  if (!Array.isArray(events)) throw new TypeError('foldRun: events must be an array');
  return fold(agent, runId, events);
}

function fold(agent: Agent, runId: string, events: readonly RunEvent[]): RunFold {
  let state = initialState;
  // The transcript each step's model call started with: the state's, whenever it's waiting on the
  // model, since nothing but that call's own response changes it until then.
  const transcripts = new Map<number, readonly Turn[]>();
  // The transcript each compaction summarized: the state's as its first event was folded.
  const summarized = new Map<number, readonly Turn[]>();
  for (const event of events) {
    if (isCompactionEvent(event) && !summarized.has(event.step)) {
      summarized.set(event.step, state.transcript);
    }
    state = onEvent(state, event);
    if (state.phase === 'running' && state.pending.kind === 'model') {
      transcripts.set(state.step + 1, state.transcript);
    }
  }
  const waiting = state.phase === 'running' && state.pending.kind === 'model';
  const { context } = agent;
  const compacting = waiting && context !== undefined && compactionDue(state, context.compactAt);
  if (compacting) summarized.set(state.step + 1, state.transcript);
  return {
    state,
    steps: stepsOf(events, agent, runId, transcripts, waiting && !compacting ? state.step + 1 : 0),
    compactions: compactionsOf(events, agent, summarized),
  };
}

/** Whether `event` is about a compaction: its summary, or a failed attempt at it. */
function isCompactionEvent(
  event: RunEvent,
): event is Extract<RunEvent, { readonly type: 'transcriptCompacted' | 'attemptFailed' }> {
  return (
    event.type === 'transcriptCompacted' ||
    (event.type === 'attemptFailed' && event.compacting === true)
  );
}

interface DraftCompaction {
  step: number;
  request: ModelRequest;
  attempts: TimelineAttempt[];
  response?: ModelResponse;
  responseSeq?: number;
  summary?: string;
  replaced?: number;
}

/**
 * The compactions, from their events, and the one in flight. `summarized` holds the transcript
 * each one was asked with, by the step it came before.
 */
function compactionsOf(
  events: readonly RunEvent[],
  agent: Agent,
  summarized: ReadonlyMap<number, readonly Turn[]>,
): TimelineCompaction[] {
  const specs = toolSpecsOf(agent);
  const drafts = new Map<number, DraftCompaction>();
  for (const [step, transcript] of summarized) {
    const request = compactionRequestOf(agent, specs, transcript);
    drafts.set(step, { step, request, attempts: [] });
  }
  events.forEach((event, index) => {
    if (!isCompactionEvent(event)) return;
    // Every compaction event's step has its transcript, set as the event was folded.
    const draft = drafts.get(event.step) as DraftCompaction;
    const seq = index + 1;
    if (event.type === 'attemptFailed') {
      draft.attempts.push({
        seq,
        error: event.error,
        ...(event.failedAt === undefined ? {} : { failedAt: event.failedAt }),
      });
      return;
    }
    draft.response = event.response;
    draft.responseSeq = seq;
    draft.summary = event.summary;
    draft.replaced = event.replaced;
  });
  return [...drafts.values()].sort((a, b) => a.step - b.step);
}

interface DraftTool {
  callId: string;
  name: string;
  input: JsonValue;
  attempts: TimelineAttempt[];
  result?: ToolResult;
  resultSeq?: number;
  subRun?: TimelineSubRun;
  approval?: TimelineApproval;
}

interface DraftStep {
  step: number;
  request: ModelRequest;
  attempts: TimelineAttempt[];
  response?: ModelResponse;
  responseSeq?: number;
  tools: DraftTool[];
}

/**
 * Groups events by step. Every event but `runStarted` and `runFinished` names its step. `inFlight`
 * is the step the run is waiting on the model for, or 0, and it's a step even with no events yet.
 */
function stepsOf(
  events: readonly RunEvent[],
  agent: Agent,
  runId: string,
  transcripts: ReadonlyMap<number, readonly Turn[]>,
  inFlight: number,
): TimelineStep[] {
  const tools = new Map(agent.tools.map((t) => [t.name, t]));
  const specs = toolSpecsOf(agent);
  let depthLeft = depthLeftOf(agent.budget, {});
  const steps = new Map<number, DraftStep>();
  const stepFor = (step: number): DraftStep => {
    let draft = steps.get(step);
    if (draft === undefined) {
      // A step's events come only after the run waited on the model for it, but a reader shouldn't
      // throw on a journal it didn't write, so a step it never waited for was asked nothing.
      const request = requestOf(agent, specs, transcripts.get(step) ?? []);
      draft = { step, request, attempts: [], tools: [] };
      steps.set(step, draft);
    }
    return draft;
  };
  // A tool event for a call the step's response didn't make can't be journaled by the run, but a
  // reader shouldn't throw on a journal it didn't write, so such a call is added by its id.
  const toolFor = (draft: DraftStep, callId: string): DraftTool => {
    let call = draft.tools.find((t) => t.callId === callId);
    if (call === undefined) {
      call = { callId, name: '', input: null, attempts: [] };
      draft.tools.push(call);
    }
    return call;
  };
  events.forEach((event, index) => {
    const seq = index + 1;
    switch (event.type) {
      case 'modelResponded': {
        const draft = stepFor(event.step);
        draft.response = event.response;
        draft.responseSeq = seq;
        event.response.toolCalls.forEach((call, index) => {
          const drafted: DraftTool = {
            callId: call.id,
            name: call.name,
            input: call.input,
            attempts: [],
          };
          const t = tools.get(call.name);
          // Only a toolUse response's calls run: a paused one's start nothing.
          if (t !== undefined && isDelegation(t) && event.response.stop === 'toolUse') {
            const plan = planSubRun(t, call, runId, event.step, index, depthLeft);
            if (plan.kind === 'start')
              drafted.subRun = { agent: plan.agent.name, runId: plan.runId };
          }
          draft.tools.push(drafted);
        });
        break;
      }
      case 'attemptFailed': {
        // The compaction before the step isn't the step's own call (decision 0031).
        if (event.compacting === true) break;
        const draft = stepFor(event.step);
        const attempt: TimelineAttempt = {
          seq,
          error: event.error,
          ...(event.failedAt === undefined ? {} : { failedAt: event.failedAt }),
        };
        if (event.target.kind === 'model') draft.attempts.push(attempt);
        else toolFor(draft, event.target.callId).attempts.push(attempt);
        break;
      }
      case 'approvalRequested':
        toolFor(stepFor(event.step), event.callId).approval = {
          requestedSeq: seq,
          requestedAt: event.requestedAt,
          ...(event.timeoutMs === undefined ? {} : { timeoutMs: event.timeoutMs }),
        };
        break;
      case 'approvalDecided': {
        const call = toolFor(stepFor(event.step), event.callId);
        // A decision is only journaled for a request, but a reader shouldn't throw on one without.
        if (call.approval === undefined) break;
        call.approval = {
          ...call.approval,
          decision: {
            seq,
            approved: event.approved,
            by: event.by,
            ...(event.note === undefined ? {} : { note: event.note }),
            decidedAt: event.decidedAt,
            ...(event.timedOut === undefined ? {} : { timedOut: event.timedOut }),
          },
        };
        break;
      }
      case 'toolFinished': {
        const call = toolFor(stepFor(event.step), event.callId);
        call.result = event.result;
        call.resultSeq = seq;
        break;
      }
      case 'runStarted':
        depthLeft = depthLeftOf(agent.budget, event.limits ?? {});
        break;
      default:
        // `runFinished` and `subRunClosed` name no step: a closed sub-run's usage is the state's,
        // in `treeUsage`. An event the fold doesn't know never gets here, since the fold has
        // refused it (decision 0027).
        break;
    }
  });
  if (inFlight > 0) stepFor(inFlight);
  return [...steps.values()].sort((a, b) => a.step - b.step);
}
