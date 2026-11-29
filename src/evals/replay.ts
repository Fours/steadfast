// Replay against a changed agent (decision 0016). The current agents run on a testkit of their own,
// on in-memory persistence and virtual time, with every model replaced by a replay model that
// answers each run's step n from the recording, as long as the request it's asked matches the one
// that was recorded. Where it doesn't, or where the new agent would treat the recorded response
// differently, the replay stops and says where and why. It never guesses what a model would say.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { agent, isAgent, type Agent } from '../agent.js';
import { delegate } from '../delegate.js';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from '../model.js';
import { readRun, type RunTimeline, type TimelineStep } from '../read-run.js';
import { checkApprovals } from '../run/approvals.js';
import { wantsTools } from '../run/state.js';
import type { RunReport } from '../run/types.js';
import { startRun, type RunHandle } from '../start-run.js';
import { checkInput } from '../steps/tool-call.js';
import type { Tool } from '../tool.js';
import {
  departureDivergence,
  endingChange,
  toolsChange,
  transcriptDeparture,
  type Divergence,
  type Ending,
  type ReplayAssumption,
} from './compare.js';
import { foldRecording, recordedAgents } from './fold-recording.js';
import { record } from './record.js';
import type { AgentSpec, Recording } from './recording.js';

/** What {@link replay} takes. */
export interface ReplayOptions {
  /**
   * Parts of a request that may differ from the recorded one, as if the model would answer the
   * same: what a change to a tool's body or a budget wants checked, when a description changed
   * too. Default: none, so any difference stops the replay (open question 2).
   */
  readonly assume?: readonly ReplayAssumption[];
}

/** A run and the step in it that delegated to the next run down. */
export interface ReplayStep {
  /** The run's id. */
  readonly runId: string;
  /** The step whose call started the sub-run. */
  readonly step: number;
}

/** How a replay went: to the recording's end, or off it at one run's step. */
export type ReplayResult =
  | {
      readonly kind: 'matched';
      /** The root's report, as the replayed run gave it. */
      readonly report: RunReport;
      /** The root run, replayed. */
      readonly timeline: RunTimeline;
      /** The replayed tree, recorded with the current agents. */
      readonly recording: Recording;
      /** The assumptions the replay needed, in the order it first needed them. */
      readonly assumed: readonly ReplayAssumption[];
    }
  | {
      readonly kind: 'diverged';
      /** The run that left the recording. */
      readonly runId: string;
      /** The step it left at: the model call that couldn't be answered, or the step it ended at. */
      readonly step: number;
      /** The runs above it, root first, with the step in each that delegated. Empty for the root. */
      readonly via: readonly ReplayStep[];
      /** Why, in a sentence and as data: what was recorded, and what happened now. */
      readonly reason: Divergence;
      /** The run that left, as its replayed journal stood then. */
      readonly timeline: RunTimeline;
      /** The replayed tree as far as it went, recorded with the current agents. */
      readonly recording: Recording;
      /** The assumptions the replay needed before it left. */
      readonly assumed: readonly ReplayAssumption[];
    };

/** A recorded run, folded once. */
interface RecordedRunFold {
  readonly agent: string;
  readonly timeline: RunTimeline;
}

/** Where the replay found the run leaving, before the result is put together. */
interface Found {
  readonly runId: string;
  /** The name of the agent the run is of. */
  readonly agent: string;
  readonly step: number;
  readonly reason: Divergence;
}

const KEYS = new Set(['assume']);
const ASSUMPTIONS: ReadonlySet<string> = new Set(['system', 'tools', 'model']);
/** How a sub-run cancelled by its parent's end words it, so it isn't replayed as a person's cancel. */
const BY_PARENT = 'Cancelled: The parent run finished:';
const CANCELLED = 'Cancelled: ';
const MODEL_FAILED = 'The model call failed: ';

/**
 * Replays `recording` against `agents` as they are now, with no model calls. `agents[0]` is the
 * root's agent, and the agents it delegates to are found through its delegations, as `record`
 * finds them. Each agent runs with its model replaced, on in-memory persistence and the replay's
 * virtual clock, and its tools really run, with the recorded inputs. Approvals are decided as
 * recorded, after the recorded wait, and so are a person's cancellations.
 * @throws TypeError at once for a malformed recording, one whose root hasn't finished, agents
 *   whose root isn't the recording's, or bad options.
 * @returns A promise of where the replay went: to the recording's end, or off it.
 */
export function replay(
  recording: Recording,
  agents: readonly Agent[],
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  // Checks the recording too, and refuses one in a format it doesn't read.
  recordedAgents(recording);
  const raw: unknown = agents;
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(isAgent)) {
    throw new TypeError('replay: agents must be a non-empty array of agents made by agent()');
  }
  const root = raw[0] as Agent;
  if (root.name !== recording.root.agent) {
    throw new TypeError(
      `replay: the recording's root is a run of "${recording.root.agent}", and agents[0] is "${root.name}"`,
    );
  }
  const assume = checkOptions(options);
  const folds = new Map<string, RecordedRunFold>(
    recording.runs.map((r) => [
      r.runId,
      { agent: r.agent, timeline: foldRecording(recording, r.runId) },
    ]),
  );
  const rootFold = folds.get(recording.root.runId);
  if (rootFold?.timeline.state.phase !== 'finished') {
    throw new TypeError(
      `replay: the recording's root run ${recording.root.runId} hasn't finished, so it has no end to replay to`,
    );
  }
  return run(recording, folds, root, assume);
}

function checkOptions(options: unknown): ReadonlySet<ReplayAssumption> {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('replay: options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`replay: unknown option "${key}"`);
  }
  const { assume } = options as { assume?: unknown };
  if (assume === undefined) return new Set();
  if (!Array.isArray(assume) || !assume.every((a) => ASSUMPTIONS.has(a as string))) {
    throw new TypeError("replay: assume must be an array of 'system', 'tools' and 'model'");
  }
  return new Set(assume as ReplayAssumption[]);
}

async function run(
  recording: Recording,
  folds: ReadonlyMap<string, RecordedRunFold>,
  given: Agent,
  assume: ReadonlySet<ReplayAssumption>,
): Promise<ReplayResult> {
  const rootId = recording.root.runId;
  const rootTimeline = (folds.get(rootId) as RecordedRunFold).timeline;
  const started = rootTimeline.events[0];
  if (started?.event.type !== 'runStarted') {
    // A finished run's journal always starts with its start.
    throw new TypeError(`replay: the recording's root run ${rootId} doesn't start with runStarted`);
  }
  const { startedAt, input, limits } = started.event;
  const startedTimestamp = started.timestamp;
  // Virtual time starts where the recorded run did, so every recorded time means the same here.
  const kit = createTestKit({ startTime: startedAt });
  const clock = () => kit.scheduler.now();
  /** When something recorded with `timestamp` happened, on the replay's clock. */
  const at = (timestamp: number) => startedAt + (timestamp - startedTimestamp);
  const persistence = inMemoryPersistence({ clock });
  const specs = new Map(recording.agents.map((s) => [s.name, s]));
  const parents = parentsOf(folds);
  const assumed: ReplayAssumption[] = [];
  const attempts = new Map<string, number>();
  let found: Found | undefined;
  const diverge = (f: Found): void => {
    found ??= f;
  };

  // Built lazily, since a replay model needs the agent it's the model of, and the agent its model.
  const rebuilt = new Map<string, Agent>();
  const originals = new Map<string, Agent>();
  const answer = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
  ): Promise<ModelResponse> => {
    if (found !== undefined) return hang(signal);
    const now = rebuilt.get(name) as Agent;
    const recorded = folds.get(runId);
    if (recorded?.agent !== name) {
      diverge({
        runId,
        agent: name,
        step,
        reason: {
          kind: 'pastRecording',
          message: `the recording has no run ${runId} of ${name}`,
        },
      });
      return hang(signal);
    }
    const { timeline } = recorded;
    const was =
      timeline.steps.find((s) => s.step === step) ?? endedAsking(timeline, step, specs.get(name));
    if (was === undefined) {
      const ending = endingOf(timeline);
      diverge({
        runId,
        agent: name,
        step,
        reason: {
          kind: 'pastRecording',
          message:
            ending === undefined
              ? `the recording ends before step ${String(step)}`
              : `the recording ends before step ${String(step)}: it finished ${ending.outcome}`,
          ...(ending === undefined ? {} : { recorded: ending }),
        },
      });
      return hang(signal);
    }
    const departed = await requestDeparture(runId, step, was, request, now);
    if (departed !== undefined) {
      diverge(departed);
      return hang(signal);
    }
    const key = `${runId}:${String(step)}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    const failed = was.attempts[attempt - 1];
    if (failed !== undefined) {
      await waitUntil(kit, at(eventAt(timeline, failed.seq)), signal);
      throw new ModelError(failed.error.message, { retryable: true });
    }
    const { response } = was;
    if (response === undefined) {
      // The run ended during this call: a model failure ends it at once, and anything else, such as
      // its deadline or a cancel, ends it while the call waits.
      const ending = endingOf(timeline);
      if (ending?.outcome === 'failed' && ending.text.startsWith(MODEL_FAILED)) {
        const last = timeline.events.at(-1);
        await waitUntil(kit, at(last?.timestamp ?? 0), signal);
        throw new ModelError(ending.text.slice(MODEL_FAILED.length), { retryable: false });
      }
      return hang(signal);
    }
    const treated = await responseDeparture(was, response, now, specs.get(name));
    if (treated !== undefined) {
      diverge({ runId, agent: name, step, reason: treated });
      return hang(signal);
    }
    await waitUntil(kit, at(eventAt(timeline, was.responseSeq ?? 0)), signal);
    return response;
  };

  /** Where `request` departs from step `was`'s, as a divergence, unless assumed. */
  const requestDeparture = async (
    runId: string,
    step: number,
    was: TimelineStep,
    request: ModelRequest,
    now: Agent,
  ): Promise<Found | undefined> => {
    const recorded = was.request;
    const departure = transcriptDeparture(recorded.transcript, request.transcript);
    if (departure !== undefined) {
      // A delegation's result differs because its sub-run went another way, which is where it left.
      const subRun =
        departure.call === undefined ? undefined : subRunOf(folds, runId, departure.call.callId);
      const below = subRun === undefined ? undefined : await firstEnding(subRun);
      return below ?? { runId, agent: now.name, step, reason: departureDivergence(departure) };
    }
    const spec = specs.get(now.name);
    const parts: [ReplayAssumption, Divergence | undefined][] = [
      [
        'system',
        recorded.system === request.system
          ? undefined
          : {
              kind: 'system',
              message: 'the system prompt has changed',
              recorded: recorded.system,
              now: request.system,
            },
      ],
      ['tools', toolsChange(recorded.tools, request.tools)],
      [
        'model',
        spec === undefined || spec.model === now.model.name
          ? undefined
          : {
              kind: 'model',
              message: `the model is now ${now.model.name}, not ${spec.model}`,
              recorded: spec.model,
              now: now.model.name,
            },
      ],
    ];
    for (const [part, divergence] of parts) {
      if (divergence === undefined) continue;
      if (!assume.has(part)) return { runId, agent: now.name, step, reason: divergence };
      if (!assumed.includes(part)) assumed.push(part);
    }
    return undefined;
  };

  /**
   * The first run at or under `runId` whose ending departs from its recorded one, deepest first,
   * since a sub-run that ended another way is why its parent did. Runs that never started are
   * skipped: something above them left first.
   */
  const firstEnding = async (runId: string): Promise<Found | undefined> => {
    const recorded = folds.get(runId);
    if (recorded === undefined) return undefined;
    for (const step of recorded.timeline.steps) {
      for (const call of step.tools) {
        if (call.subRun === undefined) continue;
        const below = await firstEnding(call.subRun.runId);
        if (below !== undefined) return below;
      }
    }
    const now = rebuilt.get(recorded.agent);
    if (now === undefined) return undefined;
    const replayed = await readRun(now, runId);
    if (replayed.events.length === 0) return undefined;
    const reason = endingChange(endingOf(recorded.timeline), endingOf(replayed));
    return reason === undefined
      ? undefined
      : { runId, agent: recorded.agent, step: replayed.state.step, reason };
  };

  const build = (a: Agent): Agent => {
    const done = rebuilt.get(a.name);
    if (done !== undefined) {
      // Two agents of one name would share every journal stream id.
      if (originals.get(a.name) !== a) {
        throw new TypeError(`replay: two different agents in the tree are named "${a.name}"`);
      }
      return done;
    }
    originals.set(a.name, a);
    const tools = a.tools.map((t): Tool => {
      if (t.delegatesTo === undefined) return t;
      return delegate(build(t.delegatesTo), {
        name: t.name,
        description: t.description,
        // A delegation's function is of its task, which is how delegate() made it.
        needsApproval: t.needsApproval,
        ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
      });
    });
    const model: Model = {
      name: a.model.name,
      call: (request, { signal, runId, step }) => {
        if (runId === undefined || step === undefined) {
          return Promise.reject(
            new ModelError('A replay model is only called by a run, which names its run and step', {
              retryable: false,
            }),
          );
        }
        return answer(a.name, request, signal, runId, step);
      },
    };
    const made = agent({
      name: a.name,
      model,
      system: a.system,
      tools,
      budget: a.budget,
      persistence,
      clock,
    });
    rebuilt.set(a.name, made);
    return made;
  };
  const root = build(given);

  let report: RunReport | undefined;
  let handle: RunHandle | undefined;
  try {
    handle = startRun(kit.system, root, rootId, {
      input,
      ...(limits === undefined ? {} : { limits }),
      onProgress: (p) => {
        if (p.type !== 'journaled' || p.event.type !== 'approvalRequested') return;
        decideAsRecorded(kit, folds, p.event.runId, p.event.step, p.event.callId, handle);
      },
    });
    cancelAsRecorded(kit, folds, rootId, at, handle);
    void handle.done.then(
      (r) => {
        report = r;
      },
      () => undefined,
    );
    await kit.settle();
    while (report === undefined && found === undefined) {
      const next = kit.scheduler.nextTimerAt();
      if (next === undefined) break;
      await kit.advance(Math.max(0, next - kit.scheduler.now()));
    }
    if (found === undefined) {
      found = await firstEnding(rootId);
      if (found === undefined && report === undefined) {
        const replayed = await readRun(root, rootId);
        found = {
          runId: rootId,
          agent: root.name,
          step: replayed.state.step,
          reason: endingChange(endingOf(rootTimeline), undefined) as Divergence,
        };
      }
    }
    const replayedTree = await record([root], rootId);
    if (found === undefined) {
      return {
        kind: 'matched',
        report: report as RunReport,
        timeline: await readRun(root, rootId),
        recording: replayedTree,
        assumed,
      };
    }
    const left = rebuilt.get(found.agent) as Agent;
    return {
      kind: 'diverged',
      runId: found.runId,
      step: found.step,
      via: viaOf(parents, found.runId),
      reason: found.reason,
      timeline: await readRun(left, found.runId),
      recording: replayedTree,
      assumed,
    };
  } finally {
    await kit.shutdown();
  }
}

/**
 * How the recorded response would be treated by the agent as it is now, if not as it was: a tool
 * that's gone, an input its `parse` now rejects, or a call whose need for approval has changed.
 * Checked with the run's own functions before the response is given, so nothing runs that the
 * recording didn't.
 */
async function responseDeparture(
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
  for (const call of response.toolCalls) {
    const recorded = was.tools.find((t) => t.callId === call.id);
    const tool = tools.get(call.name);
    const ids = { callId: call.id, tool: call.name };
    if (tool === undefined) {
      if (spec?.tools.some((t) => t.name === call.name) === true) {
        return { kind: 'toolRemoved', message: `the agent no longer has ${call.name}`, ...ids };
      }
      continue;
    }
    if (tool.delegatesTo === undefined && call.inputError === undefined) {
      const checked = await checkInput(tool, call.input);
      const result = recorded?.result;
      const same =
        result !== undefined && !result.ok && result.error === (checked.ok ? '' : checked.error);
      if (!checked.ok && !same) {
        return {
          kind: 'inputRejected',
          message: `${call.name} now rejects the recorded input: ${checked.error}`,
          ...ids,
          error: checked.error,
        };
      }
    }
    const waited = recorded?.approval !== undefined;
    if (asked.has(call.id) && !waited) {
      return {
        kind: 'approvalNeeded',
        message: `${call.name} now needs a person's approval, and the recorded call had none`,
        ...ids,
      };
    }
    if (!asked.has(call.id) && waited) {
      return {
        kind: 'approvalNotNeeded',
        message: `${call.name} no longer needs approval, and the recorded call waited for one`,
        ...ids,
      };
    }
  }
  return undefined;
}

/**
 * The step a recorded run ended while asking the model for, before anything about it was journaled,
 * such as a first call that failed outright: what it asked, and nothing more. Undefined when the run
 * wasn't asking the model for `step` when it finished.
 */
function endedAsking(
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

/** Decides a call as its recording did: the same decision, by the same person, after the same wait. */
function decideAsRecorded(
  kit: TestKit,
  folds: ReadonlyMap<string, RecordedRunFold>,
  runId: string,
  step: number,
  callId: string,
  handle: RunHandle | undefined,
): void {
  const approval = folds
    .get(runId)
    ?.timeline.steps.find((s) => s.step === step)
    ?.tools.find((t) => t.callId === callId)?.approval;
  const decision = approval?.decision;
  // A timeout is the run's own to decide, and a call nobody decided on is left waiting.
  if (approval === undefined || decision === undefined || decision.timedOut === true) return;
  kit.scheduler.setTimer(
    () => {
      void handle?.decide({
        runId,
        callId,
        approved: decision.approved,
        by: decision.by,
        ...(decision.note === undefined ? {} : { note: decision.note }),
      });
    },
    Math.max(0, decision.decidedAt - approval.requestedAt),
  );
}

/** Cancels each run a person cancelled, at the recorded time. A parent's end cancels its own. */
function cancelAsRecorded(
  kit: TestKit,
  folds: ReadonlyMap<string, RecordedRunFold>,
  rootId: string,
  at: (timestamp: number) => number,
  handle: RunHandle,
): void {
  for (const [runId, { timeline }] of folds) {
    const last = timeline.events.at(-1);
    const ending = endingOf(timeline);
    if (
      last === undefined ||
      ending?.outcome !== 'cancelled' ||
      ending.text.startsWith(BY_PARENT)
    ) {
      continue;
    }
    const reason = ending.text.startsWith(CANCELLED)
      ? ending.text.slice(CANCELLED.length)
      : ending.text;
    kit.scheduler.setTimer(
      () => {
        handle.cancel(reason, runId === rootId ? undefined : runId);
      },
      Math.max(0, at(last.timestamp) - kit.scheduler.now()),
    );
  }
}

/** Each recorded sub-run's parent, and the step in it that delegated. */
function parentsOf(folds: ReadonlyMap<string, RecordedRunFold>): ReadonlyMap<string, ReplayStep> {
  const parents = new Map<string, ReplayStep>();
  for (const [runId, { timeline }] of folds) {
    for (const step of timeline.steps) {
      for (const call of step.tools) {
        if (call.subRun !== undefined) parents.set(call.subRun.runId, { runId, step: step.step });
      }
    }
  }
  return parents;
}

function viaOf(parents: ReadonlyMap<string, ReplayStep>, runId: string): ReplayStep[] {
  const via: ReplayStep[] = [];
  for (let up = parents.get(runId); up !== undefined; up = parents.get(up.runId)) via.unshift(up);
  return via;
}

/** The sub-run a recorded call started, if it was a delegation's. */
function subRunOf(
  folds: ReadonlyMap<string, RecordedRunFold>,
  runId: string,
  callId: string,
): string | undefined {
  for (const step of folds.get(runId)?.timeline.steps ?? []) {
    const call = step.tools.find((t) => t.callId === callId);
    if (call?.subRun !== undefined) return call.subRun.runId;
  }
  return undefined;
}

function endingOf(timeline: RunTimeline): Ending | undefined {
  const { state } = timeline;
  if (state.phase !== 'finished' || state.outcome === undefined) return undefined;
  return { outcome: state.outcome, text: state.text ?? '' };
}

/** The journal timestamp of the event at `seq`. */
function eventAt(timeline: RunTimeline, seq: number): number {
  return timeline.events[seq - 1]?.timestamp ?? 0;
}

/** Waits on the replay's clock until `time`, or rejects when the call is aborted. */
function waitUntil(kit: TestKit, time: number, signal: AbortSignal): Promise<void> {
  const delay = time - kit.scheduler.now();
  if (delay <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cancel = kit.scheduler.setTimer(() => {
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
function hang(signal: AbortSignal): Promise<never> {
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
