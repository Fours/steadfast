// What every rehearsed node shares, on one node or many (decisions 0017 and 0023): the recorded
// tree's agents rebuilt on the node's database and clock, with each model replaced by a replay
// model paced as the recording was, each tool really run, noted and faulted, and the recorded
// approval each wait is decided with. A copy of the recorded tree, as a cluster rehearses many, is
// answered from the recording by the id its copy was made from.

import type { JsonValue } from '@kylewillett/troupe';
import type { OwnFault, SetupContext } from '@kylewillett/troupe/rehearsal';
import { agent, type Agent, type ContextOptions } from '../agent.js';
import { delegate } from '../delegate.js';
import { plantIn, type Plant } from '../internal/plants.js';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from '../model.js';
import type { RunTimeline, TimelineCompaction, TimelineStep } from '../read-run.js';
import { finalText } from '../run/state.js';
import type { RunLimits } from '../run/types.js';
import { badRequest, overloaded, rateLimited, timedOut } from '../testkit/errors.js';
import { RetryableToolError, type Tool, type ToolContext } from '../tool.js';
import { departureDivergence, transcriptDeparture, type ReplayAssumption } from './compare.js';
import type { Recording } from './recording.js';
import {
  compactionDeparture,
  endedAsking,
  endingOf,
  eventAt,
  hang,
  pastRecording,
  recordedCompactions,
  replayContext,
  requestChanges,
  responseDeparture,
  waitUntil,
  type RecordedRunFold,
} from './replay-model.js';

/** The note made as each model call begins. */
export const MODEL_CALL = 'modelCall';
/** The note made as each tool call begins. */
export const TOOL_CALL = 'toolCall';
/** The note made once a tool has done what it does, before it returns. */
export const TOOL_EFFECT = 'toolEffect';
/** What a run that leaves its recording during a rehearsal is failed with, before the reason. */
export const LEFT = 'The run left its recording at step ';

const MODEL_FAULTS: ReadonlySet<string> = new Set([
  'rateLimited',
  'overloaded',
  'modelHang',
  'streamCut',
  'modelError',
]);
const TOOL_FAULTS: ReadonlySet<string> = new Set(['toolError', 'toolHang', 'toolCrash']);

/** The recorded tree, as each node rebuilds it. */
export interface RecordedWorld {
  readonly recording: Recording;
  readonly folds: ReadonlyMap<string, RecordedRunFold>;
  readonly root: Agent;
  readonly assume: ReadonlySet<ReplayAssumption>;
  readonly unsurvivable: boolean;
  /** The recorded run a run is a copy of, by its id: itself when nothing is copied. */
  readonly recordedIdOf: (runId: string) => string;
}

/** The tree's agents as one node incarnation runs them, by name, and its root. */
export interface RebuiltTree {
  readonly root: Agent;
  readonly rebuilt: ReadonlyMap<string, Agent>;
}

/**
 * Rebuilds the recorded tree's agents on this node incarnation: its database, its clock, its own
 * faults and its notes, with `plant` planted in every one if it's given.
 */
export function rebuildTree(
  ctx: SetupContext,
  world: RecordedWorld,
  plant: Plant | undefined,
): RebuiltTree {
  const { recording, folds, assume, unsurvivable, recordedIdOf } = world;
  const { scheduler, note } = ctx;
  const clock = () => scheduler.now();
  const persistence = ctx.db.persistence();
  const specs = new Map(recording.agents.map((s) => [s.name, s]));
  const rebuilt = new Map<string, Agent>();
  /** Each agent's own `context`, as it was given, before it's replayed with another. */
  const owns = new Map<string, ContextOptions>();
  /** The first of the scenario's own faults under way now, of one of `kinds`. */
  const active = (kinds: ReadonlySet<string>): OwnFault | undefined =>
    ctx.faults.active().find((f) => kinds.has(f.own));

  const answer = async (
    name: string,
    asked: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    onText: ((text: string) => void) | undefined,
    compacting: boolean,
  ): Promise<ModelResponse> => {
    // Only a summary's note says so, so a run that never compacts notes what it always did.
    note(MODEL_CALL, compacting ? { runId, step, compacting } : { runId, step });
    const fault = active(MODEL_FAULTS);
    if (fault !== undefined) await modelFault(fault, signal, onText);
    const request = asRecorded(asked, runId, recordedIdOf);
    const now = rebuilt.get(name) as Agent;
    const recorded = folds.get(recordedIdOf(runId));
    const spec = specs.get(name);
    const leave = (message: string): never => {
      throw new ModelError(`${LEFT}${String(step)}: ${message}`, { retryable: false });
    };
    const found = recordedCall(name, runId, recorded, step, request, compacting, leave);
    if (found.kind === 'summary') {
      return summary(name, request, signal, found.timeline, found.summarized, step, leave);
    }
    // No more awaits than before compaction, so a run that never compacts has the history it had.
    const { timeline, was } = found;
    const departure = transcriptDeparture(was.request.transcript, request.transcript);
    if (departure !== undefined) return leave(departureDivergence(departure).message);
    for (const [part, divergence] of requestChanges(was.request, request, now, spec)) {
      if (!assume.has(part)) return leave(divergence.message);
    }
    const { response } = was;
    if (response === undefined) {
      // The recorded run ended during this call: on the model's failure, which happens again, or
      // while the call waited, as it does here until the run stops it.
      const ending = endingOf(timeline);
      if (ending?.outcome === 'failed') throw badRequest(ending.text);
      return hang(signal);
    }
    const treated = await responseDeparture(was, response, now, spec);
    if (treated !== undefined) return leave(treated.message);
    await stream(response, latencyOf(timeline, was.responseSeq ?? 0), signal, onText);
    return response;
  };

  /**
   * What the recording has for a call of `name`'s run at `step`: the step, or for a summary, the
   * compaction before it. Leaves when it has neither, or when the agent as it is now would
   * compact where the recording didn't, or not where it did, unless that's assumed (decision 0034).
   */
  const recordedCall = (
    name: string,
    runId: string,
    recorded: RecordedRunFold | undefined,
    step: number,
    request: ModelRequest,
    compacting: boolean,
    leave: (message: string) => never,
  ):
    | { readonly kind: 'step'; readonly timeline: RunTimeline; readonly was: TimelineStep }
    | {
        readonly kind: 'summary';
        readonly timeline: RunTimeline;
        readonly summarized: TimelineCompaction;
      } => {
    const spec = specs.get(name);
    const mine = recorded?.agent === name ? recorded : undefined;
    const was =
      mine === undefined
        ? undefined
        : (mine.timeline.steps.find((s) => s.step === step) ??
          endedAsking(mine.timeline, step, spec));
    const compactions = mine === undefined ? [] : recordedCompactions(mine.timeline, spec);
    const summarized = compactions.find((c) => c.step === step);
    if (mine === undefined || (compacting ? (summarized ?? was) : was) === undefined) {
      return leave(pastRecording(recorded, name, runId, step).message);
    }
    const moved = compactionDeparture(step, request, compacting, compactions, owns.get(name));
    if (moved !== undefined && !assume.has('compaction')) return leave(moved.message);
    if (!compacting) return { kind: 'step', timeline: mine.timeline, was: was as TimelineStep };
    // Missing only where the run compacts and the recording didn't, which `assume` allowed.
    if (summarized === undefined) return leave('the recording has no compaction here');
    return { kind: 'summary', timeline: mine.timeline, summarized };
  };

  /**
   * A summarizing call, answered from the recorded compaction before `step` (decision 0034): its
   * recorded failures are the plan's to draw, so only its outright failure happens again.
   */
  const summary = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    timeline: RunTimeline,
    summarized: TimelineCompaction,
    step: number,
    leave: (message: string) => never,
  ): Promise<ModelResponse> => {
    const now = rebuilt.get(name) as Agent;
    const departure = transcriptDeparture(summarized.request.transcript, request.transcript);
    if (departure !== undefined) return leave(departureDivergence(departure).message);
    for (const [part, divergence] of requestChanges(
      summarized.request,
      request,
      now,
      specs.get(name),
      true,
    )) {
      if (!assume.has(part)) return leave(divergence.message);
    }
    const { response } = summarized;
    if (response === undefined) {
      const ending = endingOf(timeline);
      const failed = `The compaction before step ${String(step)} failed: `;
      if (ending?.outcome === 'failed' && ending.text.startsWith(failed)) {
        throw badRequest(ending.text.slice(failed.length));
      }
      return hang(signal);
    }
    await stream(response, latencyOf(timeline, summarized.responseSeq ?? 0), signal, undefined);
    return response;
  };

  /** Carries out a model fault: fails the call, after a hang or part of a stream if it has one. */
  const modelFault = async (
    fault: OwnFault,
    signal: AbortSignal,
    onText: ((text: string) => void) | undefined,
  ): Promise<void> => {
    const data = (fault.data ?? {}) as Record<string, JsonValue>;
    switch (fault.own) {
      case 'rateLimited':
        throw rateLimited({ retryAfterMs: data.retryAfterMs as number });
      case 'overloaded':
        throw overloaded();
      case 'modelHang':
        await waitUntil(scheduler, clock() + (data.timeoutMs as number), signal);
        throw timedOut();
      case 'streamCut':
        onText?.(`(${String(Number(data.percent))}% of an answer, then the stream was cut off)`);
        throw new ModelError('The stream was cut off part way through', { retryable: true });
      default:
        throw badRequest(`The request was refused (${fault.own})`);
    }
  };

  /**
   * Waits out a response's recorded time, streaming its text through it a word at a time, so a
   * kill or a cut can land mid-sentence.
   */
  const stream = async (
    response: ModelResponse,
    latencyMs: number,
    signal: AbortSignal,
    onText: ((text: string) => void) | undefined,
  ): Promise<void> => {
    const words = finalText(response).split(/(?<=\s)/);
    const start = clock();
    for (const [i, word] of words.entries()) {
      await waitUntil(scheduler, start + Math.floor((latencyMs * i) / words.length), signal);
      if (word !== '') onText?.(word);
    }
    await waitUntil(scheduler, start + latencyMs, signal);
  };

  /** A tool as it runs here: noted, faulted, and paced as its recorded call was. */
  const wrap = (t: Tool): Tool => ({
    ...t,
    run: async (input: JsonValue, tctx: ToolContext): Promise<JsonValue> => {
      const { runId, callId, idempotencyKey, signal } = tctx;
      const call = { runId, callId, tool: t.name };
      note(TOOL_CALL, { ...call, key: idempotencyKey });
      const fault = active(TOOL_FAULTS);
      if (fault?.own === 'toolError') {
        throw new RetryableToolError(`${t.name} failed before it did anything`);
      }
      if (fault?.own === 'toolHang') return hang(signal);
      const output = await t.run(input, tctx);
      note(TOOL_EFFECT, call);
      if (fault?.own === 'toolCrash' && (t.idempotent || unsurvivable)) {
        throw new Error(`${t.name} crashed after it ran, before it returned`);
      }
      await waitUntil(scheduler, clock() + toolTimeOf(folds, recordedIdOf(runId), callId), signal);
      return output;
    },
  });

  const build = (a: Agent): Agent => {
    const done = rebuilt.get(a.name);
    if (done !== undefined) return done;
    const tools = a.tools.map((t): Tool => {
      if (t.delegatesTo === undefined) return wrap(t);
      return delegate(build(t.delegatesTo), {
        name: t.name,
        description: t.description,
        needsApproval: t.needsApproval,
        ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
      });
    });
    const replayModel = (name: string): Model => ({
      name,
      call: (request, { signal, runId, step, onText, compacting }) => {
        if (runId === undefined || step === undefined) {
          return Promise.reject(
            new ModelError('A replay model is only called by a run, which names its run and step', {
              retryable: false,
            }),
          );
        }
        return answer(a.name, request, signal, runId, step, onText, compacting === true);
      },
    });
    if (a.context !== undefined) owns.set(a.name, a.context);
    const context = replayContext(a, specs.get(a.name), assume, replayModel);
    const made = agent({
      name: a.name,
      model: replayModel(a.model.name),
      system: a.system,
      tools,
      budget: a.budget,
      persistence,
      clock,
      ...(context === undefined ? {} : { context }),
    });
    rebuilt.set(a.name, made);
    if (plant !== undefined) plantIn(made, plant);
    return made;
  };
  return { root: build(world.root), rebuilt };
}

/**
 * A copy's request as the recorded run would have made it: with the copy's root id, wherever a
 * tool's result carries it, such as an idempotency key, written as the recorded root's. A copy is
 * the recorded tree under another id, and nothing else may differ. A run that isn't a copy's is
 * compared as it is.
 */
function asRecorded(
  request: ModelRequest,
  runId: string,
  recordedIdOf: (runId: string) => string,
): ModelRequest {
  const copy = runId.split('/')[0] ?? runId;
  const recorded = recordedIdOf(copy);
  if (recorded === copy) return request;
  // Not inside a longer id: `incident-4211-1` isn't in `incident-4211-10`.
  const escaped = copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const id = new RegExp(`${escaped}(?![0-9])`, 'g');
  return JSON.parse(JSON.stringify(request).replace(id, recorded)) as ModelRequest;
}

/** The recorded root's input and limits, which every copy of it starts with. */
export function recordedStart(world: RecordedWorld): {
  readonly input: string;
  readonly limits: RunLimits | undefined;
} {
  const rootId = world.recording.root.runId;
  const started = (world.folds.get(rootId) as RecordedRunFold).timeline.events[0]?.event;
  return started?.type === 'runStarted'
    ? { input: started.input, limits: started.limits }
    : { input: '', limits: undefined };
}

/** A recorded decision on a waiting call: how it went, by whom, and how long after the request. */
export interface RecordedDecision {
  readonly approved: boolean;
  readonly by: string;
  readonly note?: string;
  readonly waitMs: number;
}

/**
 * How the recording decided call `callId` of recorded run `recordedId`, or undefined for a call
 * nobody decided on, and one that timed out, which is the run's own to decide.
 */
export function recordedDecision(
  world: RecordedWorld,
  recordedId: string,
  callId: string,
): RecordedDecision | undefined {
  const approval = world.folds
    .get(recordedId)
    ?.timeline.steps.flatMap((s) => s.tools)
    .find((t) => t.callId === callId)?.approval;
  const decision = approval?.decision;
  if (approval === undefined || decision === undefined || decision.timedOut === true) {
    return undefined;
  }
  return {
    approved: decision.approved,
    by: decision.by,
    ...(decision.note === undefined ? {} : { note: decision.note }),
    waitMs: decision.decidedAt - approval.requestedAt,
  };
}

/**
 * The recorded time from the event before `seq` in a run's journal to `seq`'s: how long the step's
 * answer took to come, its recorded retries' waits included.
 */
function latencyOf(timeline: RunTimeline, seq: number): number {
  return seq <= 1 ? 0 : Math.max(0, eventAt(timeline, seq) - eventAt(timeline, seq - 1));
}

/** How long a recorded tool call took, from when it could start to its result. 0 if unrecorded. */
function toolTimeOf(
  folds: ReadonlyMap<string, RecordedRunFold>,
  runId: string,
  callId: string,
): number {
  const timeline = folds.get(runId)?.timeline;
  if (timeline === undefined) return 0;
  for (const step of timeline.steps) {
    const call = step.tools.find((t) => t.callId === callId);
    if (call === undefined) continue;
    if (call.resultSeq === undefined) return 0;
    const from = call.approval?.decision?.seq ?? step.responseSeq ?? call.resultSeq;
    return Math.max(0, eventAt(timeline, call.resultSeq) - eventAt(timeline, from));
  }
  return 0;
}
