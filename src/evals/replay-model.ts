// The replay model's parts (decision 0016), shared by `replay` on its testkit and `rehearseRun` on
// a Rehearsal node (decision 0017): where a request departs from the recorded one, how the agent as
// it is now would treat a recorded response, and waiting on a clock that isn't the host's.

import type { Scheduler } from '@kylewillett/troupe';
import type { Agent, ContextOptions } from '../agent.js';
import type { Model, ModelRequest, ModelResponse, Turn } from '../model.js';
import type { RunTimeline, TimelineCompaction, TimelineStep } from '../read-run.js';
import { checkApprovals } from '../run/approvals.js';
import { COMPACTION_PROMPT, transcriptDue } from '../run/compaction.js';
import { wantsTools } from '../run/state.js';
import { checkInput } from '../steps/tool-call.js';
import {
  compactionChange,
  toolsChange,
  type Divergence,
  type Ending,
  type ReplayAssumption,
} from './compare.js';
import { contextFor } from './fold-recording.js';
import type { AgentSpec } from './recording.js';

/** A recorded run, folded once. */
export interface RecordedRunFold {
  /** The name of the agent the run is of. */
  readonly agent: string;
  /** The run as its recorded journal folds. */
  readonly timeline: RunTimeline;
}

/**
 * The parts of `request` other than its transcript that differ from the recorded one, in the
 * order they're checked, each as the assumption that would carry on past it: the system prompt,
 * the tool specs, and the model's name, against the agent's recorded spec.
 */
export function requestChanges(
  recorded: ModelRequest,
  request: ModelRequest,
  now: Agent,
  spec: AgentSpec | undefined,
  summarizing = false,
): readonly (readonly [ReplayAssumption, Divergence])[] {
  const changes: (readonly [ReplayAssumption, Divergence])[] = [];
  if (recorded.system !== request.system) {
    changes.push([
      'system',
      {
        kind: 'system',
        message: 'the system prompt has changed',
        recorded: recorded.system,
        now: request.system,
      },
    ]);
  }
  const tools = toolsChange(recorded.tools, request.tools);
  if (tools !== undefined) changes.push(['tools', tools]);
  if (spec !== undefined) {
    // A summary is asked of the summarizer, when the agent has one (decision 0031).
    const was = summarizing ? (spec.context?.summarizer ?? spec.model) : spec.model;
    const is = summarizing ? (now.context?.summarizer?.name ?? now.model.name) : now.model.name;
    if (was !== is) {
      const which = summarizing ? 'summarizer' : 'model';
      changes.push([
        'model',
        {
          kind: 'model',
          message: `the ${which} is now ${is}, not ${was}`,
          recorded: was,
          now: is,
        },
      ]);
    }
  }
  return changes;
}

/**
 * The compactions a recorded run made, from its timeline: the journaled ones, and the one it ended
 * during, before anything about it was journaled, such as a summarizing call that failed outright.
 */
export function recordedCompactions(
  timeline: RunTimeline,
  spec: AgentSpec | undefined,
): readonly TimelineCompaction[] {
  const ended = endedCompacting(timeline, spec);
  return ended === undefined ? timeline.compactions : [...timeline.compactions, ended];
}

/**
 * Where a call departs from its recording's compactions (decision 0034): whether the agent as it
 * is now, with its own `context`, would compact before `step`, against whether the recorded run
 * did. `compacting` says the call is a summary's, whose transcript ends with the turn asking for
 * it. A step's call whose transcript has no response in it decides nothing: it's the first step,
 * or the first after a compaction.
 */
export function compactionDeparture(
  step: number,
  request: ModelRequest,
  compacting: boolean,
  recorded: readonly TimelineCompaction[],
  own: ContextOptions | undefined,
): Divergence | undefined {
  const transcript = compacting ? request.transcript.slice(0, -1) : request.transcript;
  if (!compacting && !transcript.some((turn) => turn.role === 'assistant')) return undefined;
  const now = own !== undefined && transcriptDue(transcript, own.compactAt);
  return compactionChange(
    step,
    recorded.map((c) => c.step),
    now,
  );
}

/**
 * Why a recorded run has no step `step` to answer: the recording has no such run of the agent, or
 * the run ended before it.
 */
export function pastRecording(
  recorded: RecordedRunFold | undefined,
  name: string,
  runId: string,
  step: number,
): Divergence {
  if (recorded?.agent !== name) {
    return { kind: 'pastRecording', message: `the recording has no run ${runId} of ${name}` };
  }
  const ending = endingOf(recorded.timeline);
  return {
    kind: 'pastRecording',
    message:
      ending === undefined
        ? `the recording ends before step ${String(step)}`
        : `the recording ends before step ${String(step)}: it finished ${ending.outcome}`,
    ...(ending === undefined ? {} : { recorded: ending }),
  };
}

/**
 * How the recorded response would be treated by the agent as it is now, if not as it was: a tool
 * that's gone, an input its `parse` now rejects, or a call whose need for approval has changed.
 * Checked with the run's own functions before the response is given, so nothing runs that the
 * recording didn't.
 */
export async function responseDeparture(
  was: TimelineStep,
  response: ModelResponse,
  now: Agent,
  spec: AgentSpec | undefined,
): Promise<Divergence | undefined> {
  if (!wantsTools(response)) return undefined;
  const tools = new Map(now.tools.map((t) => [t.name, t]));
  const asked = new Set(
    ((await checkApprovals(tools, response)) ?? []).flatMap((c) => ('ask' in c ? [c.callId] : [])),
  );
  // The same awaits as before T5 split this function: one for the approvals, and one for each
  // input checked. A model's reply that settles a microtask later lands after other actors' work
  // in the same ms, which changes a rehearsal's history.
  for (const call of response.toolCalls) {
    const recorded = was.tools.find((t) => t.callId === call.id);
    const tool = tools.get(call.name);
    if (tool === undefined) {
      const removed = removedDeparture(call, spec);
      if (removed !== undefined) return removed;
      continue;
    }
    if (tool.delegatesTo === undefined && call.inputError === undefined) {
      const rejected = inputDeparture(call, recorded, await checkInput(tool, call.input));
      if (rejected !== undefined) return rejected;
    }
    const approval = approvalDeparture(call, asked.has(call.id), recorded?.approval !== undefined);
    if (approval !== undefined) return approval;
  }
  return undefined;
}

type ToolCall = ModelResponse['toolCalls'][number];
type RecordedCall = TimelineStep['tools'][number];

/** A call of a tool the recorded agent had and the agent no longer has. */
function removedDeparture(call: ToolCall, spec: AgentSpec | undefined): Divergence | undefined {
  if (spec?.tools.some((t) => t.name === call.name) !== true) return undefined;
  return {
    kind: 'toolRemoved',
    message: `the agent no longer has ${call.name}`,
    callId: call.id,
    tool: call.name,
  };
}

/** The call's recorded input, if the tool's `parse` now rejects it with a different error. */
function inputDeparture(
  call: ToolCall,
  recorded: RecordedCall | undefined,
  checked: Awaited<ReturnType<typeof checkInput>>,
): Divergence | undefined {
  const result = recorded?.result;
  const same =
    result !== undefined && !result.ok && result.error === (checked.ok ? '' : checked.error);
  if (checked.ok || same) return undefined;
  return {
    kind: 'inputRejected',
    message: `${call.name} now rejects the recorded input: ${checked.error}`,
    callId: call.id,
    tool: call.name,
    error: checked.error,
  };
}

/** A call whose need for approval is not what the recording's was. */
function approvalDeparture(
  call: ToolCall,
  asked: boolean,
  waited: boolean,
): Divergence | undefined {
  const ids = { callId: call.id, tool: call.name };
  if (asked && !waited) {
    return {
      kind: 'approvalNeeded',
      message: `${call.name} now needs a person's approval, and the recorded call had none`,
      ...ids,
    };
  }
  if (!asked && waited) {
    return {
      kind: 'approvalNotNeeded',
      message: `${call.name} no longer needs approval, and the recorded call waited for one`,
      ...ids,
    };
  }
  return undefined;
}

/**
 * The step a recorded run ended while asking the model for, before anything about it was journaled,
 * such as a first call that failed outright: what it asked, and nothing more. Undefined when the run
 * wasn't asking the model for `step` when it finished.
 */
export function endedAsking(
  timeline: RunTimeline,
  step: number,
  spec: AgentSpec | undefined,
): TimelineStep | undefined {
  const { state } = timeline;
  const last = state.transcript.at(-1);
  const asking =
    last !== undefined && (last.role !== 'assistant' || last.response.stop === 'paused');
  if (state.phase !== 'finished' || step !== state.step + 1 || !asking || spec === undefined) {
    return undefined;
  }
  // A run that ended while it compacted never asked for the step.
  if (wasCompacting(state.transcript, spec)) return undefined;
  return { step, request: requestFrom(spec, state.transcript), attempts: [], tools: [] };
}

/**
 * The compaction a recorded run ended during, before anything about it was journaled: what it
 * asked, and nothing more. Undefined when it wasn't compacting when it finished.
 */
function endedCompacting(
  timeline: RunTimeline,
  spec: AgentSpec | undefined,
): TimelineCompaction | undefined {
  const { state } = timeline;
  const step = state.step + 1;
  if (
    state.phase !== 'finished' ||
    spec === undefined ||
    !wasCompacting(state.transcript, spec) ||
    timeline.compactions.some((c) => c.step === step)
  ) {
    return undefined;
  }
  const asked: Turn = { role: 'user', text: COMPACTION_PROMPT };
  return { step, request: requestFrom(spec, [...state.transcript, asked]), attempts: [] };
}

/** Whether a run of `spec` that stopped with `transcript` was compacting before its next step. */
function wasCompacting(transcript: readonly Turn[], spec: AgentSpec): boolean {
  // A run waits on the model only after its input or a step's results: one that stopped with a
  // response last was running its tools, or had finished.
  return (
    transcript.at(-1)?.role !== 'assistant' &&
    spec.context !== undefined &&
    transcriptDue(transcript, spec.context.compactAt)
  );
}

/** A request as `spec`'s agent made it, with `transcript`. */
function requestFrom(spec: AgentSpec, transcript: readonly Turn[]): ModelRequest {
  const tools = spec.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input: t.input,
  }));
  return { system: spec.system, transcript, tools };
}

export function endingOf(timeline: RunTimeline): Ending | undefined {
  const { state } = timeline;
  if (state.phase !== 'finished' || state.outcome === undefined) return undefined;
  return { outcome: state.outcome, text: state.text ?? '' };
}

/** The journal timestamp of the event at `seq`. */
export function eventAt(timeline: RunTimeline, seq: number): number {
  return timeline.events[seq - 1]?.timestamp ?? 0;
}

/** Waits on `scheduler` until `time`, or rejects when the call is aborted. */
export function waitUntil(scheduler: Scheduler, time: number, signal: AbortSignal): Promise<void> {
  const delay = time - scheduler.now();
  if (delay <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cancel = scheduler.setTimer(() => {
      signal.removeEventListener('abort', aborted);
      resolve();
    }, delay);
    const aborted = () => {
      cancel();
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

/** A call that never answers: it waits until it's aborted, as the run stops it. */
export function hang(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason as Error);
    else {
      signal.addEventListener(
        'abort',
        () => {
          reject(signal.reason as Error);
        },
        { once: true },
      );
    }
  });
}

/**
 * The `context` an agent is replayed with, its summarizer a replay model: its own, or with
 * `'compaction'` assumed, the recorded `compactAt`, so it compacts where the recording did
 * (decision 0034). The summarizer's name is the agent's own where it has a `context`, so a changed
 * summarizer still leaves as a changed model.
 */
export function replayContext(
  a: Agent,
  spec: AgentSpec | undefined,
  assume: ReadonlySet<ReplayAssumption>,
  replayModel: (name: string) => Model,
): ContextOptions | undefined {
  const own = a.context;
  const recorded = spec?.context;
  const compactAt = assume.has('compaction') ? recorded?.compactAt : own?.compactAt;
  if (compactAt === undefined) return undefined;
  const summarizer = own === undefined ? recorded?.summarizer : own.summarizer?.name;
  return contextFor(
    { compactAt, ...(summarizer === undefined ? {} : { summarizer }) },
    replayModel,
  );
}
