// The replay model's parts (decision 0016), shared by `replay` on its testkit and `rehearseRun` on
// a Rehearsal node (decision 0017): where a request departs from the recorded one, how the agent as
// it is now would treat a recorded response, and waiting on a clock that isn't the host's.

import type { Scheduler } from '@kylewillett/troupe';
import type { Agent } from '../agent.js';
import type { ModelRequest, ModelResponse } from '../model.js';
import type { RunTimeline, TimelineStep } from '../read-run.js';
import { checkApprovals } from '../run/approvals.js';
import { wantsTools } from '../run/state.js';
import { checkInput } from '../steps/tool-call.js';
import { toolsChange, type Divergence, type Ending, type ReplayAssumption } from './compare.js';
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
  if (spec !== undefined && spec.model !== now.model.name) {
    changes.push([
      'model',
      {
        kind: 'model',
        message: `the model is now ${now.model.name}, not ${spec.model}`,
        recorded: spec.model,
        now: now.model.name,
      },
    ]);
  }
  return changes;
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
  const tools = spec.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input: t.input,
  }));
  return {
    step,
    request: { system: spec.system, transcript: state.transcript, tools },
    attempts: [],
    tools: [],
  };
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
