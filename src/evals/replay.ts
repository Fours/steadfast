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
import {
  readRun,
  type RunTimeline,
  type TimelineAttempt,
  type TimelineCompaction,
  type TimelineStep,
} from '../read-run.js';
import type { RunReport } from '../run/types.js';
import { startRun, type RunHandle } from '../start-run.js';
import type { Tool } from '../tool.js';
import {
  departureDivergence,
  endingChange,
  transcriptDeparture,
  type Divergence,
  type ReplayAssumption,
} from './compare.js';
import { foldRecording, recordedAgents } from './fold-recording.js';
import { record } from './record.js';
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

/** What {@link replay} takes. */
export interface ReplayOptions {
  /**
   * Parts of a request that may differ from the recorded one, as if the model would answer the
   * same: what a change to a tool's body or a budget wants checked, when a description changed
   * too. Default: none, so any difference stops the replay (decision 0016).
   *
   * A budget isn't part of a request, so a changed budget needs no assumption. The replay goes
   * on, and leaves with a `budget` divergence only at the step where the run now stops on its
   * budget and the recording didn't.
   *
   * A changed `context.compactAt` leaves with a `compaction` divergence where the run would now
   * compact and the recording didn't, or the other way round. `'compaction'` carries on past it,
   * with each run compacting where its recording did (decision 0034).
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

/** Where the replay found the run leaving, before the result is put together. */
interface Found {
  readonly runId: string;
  /** The name of the agent the run is of. */
  readonly agent: string;
  readonly step: number;
  readonly reason: Divergence;
}

const KEYS = new Set(['assume']);
const ASSUMPTIONS: ReadonlySet<string> = new Set(['system', 'tools', 'model', 'compaction']);
/** How a sub-run cancelled by its parent's end words it, so it isn't replayed as a person's cancel. */
const BY_PARENT = 'Cancelled: The parent run finished:';
const CANCELLED = 'Cancelled: ';
const MODEL_FAILED = 'The model call failed: ';
/** How a run that a summarizing call failed outright ends, after the step it came before. */
const compactionFailed = (step: number): string =>
  `The compaction before step ${String(step)} failed: `;

/**
 * Replays `recording` against `agents` as they are now, with no model calls. `agents[0]` is the
 * root's agent, and the agents it delegates to are found through its delegations, as `record`
 * finds them. Each agent runs with its model replaced, on in-memory persistence and the replay's
 * virtual clock, not the persistence and clock it was built with, and its tools really run, with the recorded inputs. Approvals are decided as
 * recorded, after the recorded wait, and so are a person's cancellations.
 *
 * Each agent's model is never called, but its name is compared with the recorded one, since
 * another model would answer differently: a model named otherwise leaves the replay at step 1,
 * unless `assume` has `'model'`. A `scriptedModel([], { name })` with the recorded name, from
 * `recording.agents`, is a stand-in that's never asked.
 * @example Replaying against a changed system prompt
 * ```ts
 * import type { Agent, Model } from '@kylewillett/steadfast';
 * import { replay, type Recording } from '@kylewillett/steadfast/evals';
 * import { scriptedModel } from '@kylewillett/steadfast/testkit';
 * declare const recording: Recording;
 * // Your agent, built as it is now, with its new system prompt, on the model given.
 * declare function triageOn(model: Model): Agent;
 *
 * const recorded = recording.agents.find((a) => a.name === 'triage')?.model ?? 'scripted';
 * const result = await replay(recording, [triageOn(scriptedModel([], { name: recorded }))]);
 * if (result.kind === 'diverged') {
 *   console.log(`${result.runId} left at step ${String(result.step)}: ${result.reason.message}`);
 * }
 * ```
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
    throw new TypeError(
      "replay: assume must be an array of 'system', 'tools', 'model' and 'compaction'",
    );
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
  /** Step `step` as `name`'s recorded run reached it, or nothing if it didn't. */
  const recordedStep = (recorded: RecordedRunFold | undefined, name: string, step: number) =>
    recorded?.agent === name
      ? (recorded.timeline.steps.find((s) => s.step === step) ??
        endedAsking(recorded.timeline, step, specs.get(name)))
      : undefined;

  const answer = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    compacting: boolean,
  ): Promise<ModelResponse> => {
    if (found !== undefined) return hang(signal);
    const recorded = folds.get(runId);
    const was = recordedStep(recorded, name, step);
    const compactions =
      recorded?.agent === name ? recordedCompactions(recorded.timeline, specs.get(name)) : [];
    const summarized = compactions.find((c) => c.step === step);
    // A summary before a step the recording never reached is past it, as the step is.
    if (recorded === undefined || (compacting ? (summarized ?? was) : was) === undefined) {
      diverge({ runId, agent: name, step, reason: pastRecording(recorded, name, runId, step) });
      return hang(signal);
    }
    const own = originals.get(name)?.context;
    const moved = compactionDeparture(step, request, compacting, compactions, own);
    if (moved !== undefined) {
      if (!assume.has('compaction')) {
        diverge({ runId, agent: name, step, reason: moved });
        return hang(signal);
      }
      if (!assumed.includes('compaction')) assumed.push('compaction');
    }
    if (!compacting) {
      // A step the recording reached, checked above.
      return answerStep(name, request, signal, runId, step, recorded.timeline, was as TimelineStep);
    }
    // Missing only when the transcript left the recording before, which the replay has found.
    if (summarized === undefined) return hang(signal);
    return answerSummary(name, request, signal, runId, step, recorded.timeline, summarized);
  };

  /** A step's own call, answered from the recorded step. */
  const answerStep = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    timeline: RunTimeline,
    asked: TimelineStep,
  ): Promise<ModelResponse> => {
    const now = rebuilt.get(name) as Agent;
    const departed = await requestDeparture(runId, step, asked.request, request, now, false);
    if (departed !== undefined) {
      diverge(departed);
      return hang(signal);
    }
    await failAsRecorded(`${runId}:${String(step)}`, asked.attempts, timeline, signal);
    const { response } = asked;
    if (response === undefined) {
      // The run ended during this call: a model failure ends it at once, and anything else, such as
      // its deadline or a cancel, ends it while the call waits.
      return endedDuring(timeline, MODEL_FAILED, signal);
    }
    const treated = await responseDeparture(asked, response, now, specs.get(name));
    if (treated !== undefined) {
      diverge({ runId, agent: name, step, reason: treated });
      return hang(signal);
    }
    await waitUntil(kit.scheduler, at(eventAt(timeline, asked.responseSeq ?? 0)), signal);
    return response;
  };

  /**
   * Fails the call as its recorded attempt of the same number failed, after the same wait, or
   * returns once the call has no failed attempt left to repeat. `key` counts its attempts.
   */
  const failAsRecorded = async (
    key: string,
    failures: readonly TimelineAttempt[],
    timeline: RunTimeline,
    signal: AbortSignal,
  ): Promise<void> => {
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    const failed = failures[attempt - 1];
    if (failed === undefined) return;
    await waitUntil(kit.scheduler, at(eventAt(timeline, failed.seq)), signal);
    throw new ModelError(failed.error.message, { retryable: true });
  };

  /** A summarizing call, answered from the recorded compaction before `step` (decision 0034). */
  const answerSummary = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    timeline: RunTimeline,
    summarized: TimelineCompaction,
  ): Promise<ModelResponse> => {
    const now = rebuilt.get(name) as Agent;
    const departed = await requestDeparture(runId, step, summarized.request, request, now, true);
    if (departed !== undefined) {
      diverge(departed);
      return hang(signal);
    }
    // Counted apart from the step's own call, as the run counts them.
    const key = `${runId}:${String(step)}:compaction`;
    await failAsRecorded(key, summarized.attempts, timeline, signal);
    const { response } = summarized;
    if (response === undefined) return endedDuring(timeline, compactionFailed(step), signal);
    await waitUntil(kit.scheduler, at(eventAt(timeline, summarized.responseSeq ?? 0)), signal);
    return response;
  };

  /**
   * A call the recorded run ended during: a failure, whose text starts with `failedWith`, ends it
   * at once, and anything else ends it while the call waits.
   */
  const endedDuring = async (
    timeline: RunTimeline,
    failedWith: string,
    signal: AbortSignal,
  ): Promise<never> => {
    const ending = endingOf(timeline);
    if (ending?.outcome === 'failed' && ending.text.startsWith(failedWith)) {
      const last = timeline.events.at(-1);
      await waitUntil(kit.scheduler, at(last?.timestamp ?? 0), signal);
      throw new ModelError(ending.text.slice(failedWith.length), { retryable: false });
    }
    return hang(signal);
  };

  /** Where `request` departs from the recorded one, as a divergence, unless assumed. */
  const requestDeparture = async (
    runId: string,
    step: number,
    recorded: ModelRequest,
    request: ModelRequest,
    now: Agent,
    summarizing: boolean,
  ): Promise<Found | undefined> => {
    const departure = transcriptDeparture(recorded.transcript, request.transcript);
    if (departure !== undefined) {
      // A delegation's result differs because its sub-run went another way, which is where it left.
      const subRun =
        departure.call === undefined ? undefined : subRunOf(folds, runId, departure.call.callId);
      const below = subRun === undefined ? undefined : await firstEnding(subRun);
      return below ?? { runId, agent: now.name, step, reason: departureDivergence(departure) };
    }
    const parts = requestChanges(recorded, request, now, specs.get(now.name), summarizing);
    for (const [part, divergence] of parts) {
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
    const replayModel = (name: string): Model => ({
      name,
      call: (request, { signal, runId, step, compacting }) => {
        if (runId === undefined || step === undefined) {
          return Promise.reject(
            new ModelError('A replay model is only called by a run, which names its run and step', {
              retryable: false,
            }),
          );
        }
        return answer(a.name, request, signal, runId, step, compacting === true);
      },
    });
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
