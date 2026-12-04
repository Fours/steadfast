// The eval harness (decision 0018): run a set of cases and score each finished run in code. Offline,
// each case's recording is replayed against the agents as they are now, with no model calls, and
// may be rehearsed under faults too. Live, each case is a run tree of its own on the persistence
// it's given, on a real model, so a killed eval resumes where it was and no case is paid for
// twice, and every case comes back with a new recording. The harness writes nothing itself: its
// results are one JSON value, for the caller to keep where it likes.

import type { ActorSystem, Scheduler } from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { rehearse, type FaultPlan } from '@kylewillett/troupe/rehearsal';
import { isAgent, type Agent } from '../agent.js';
import type { JsonValue } from '../json.js';
import { ModelError, type Model, type Usage } from '../model.js';
import { readRun, type RunTimeline } from '../read-run.js';
import { agentHash } from '../run/fingerprint.js';
import type { RunReport } from '../run/types.js';
import { startRun, type RunHandle } from '../start-run.js';
import type { Plant } from '../internal/plants.js';
import { VERSION } from '../version.js';
import type { Divergence, Ending, ReplayAssumption } from './compare.js';
import { record } from './record.js';
import type { Recording } from './recording.js';
import { rehearseRun, rehearseRunWith, type RehearsalFaults } from './rehearse-run.js';
import { replay, type ReplayStep } from './replay.js';

/** A case's scores: each a number or a boolean, by name. A boolean is a pass or a fail. */
export type Scores = Readonly<Record<string, number | boolean>>;

/** What a case builds its agents on: the model, persistence and clock the harness gives it. */
export interface AgentEnv {
  /**
   * The model for the agent of this name. A replay replaces it, so offline it's a stand-in that
   * refuses to be called, named as the recording's agent's model was. Use it as given: a model of
   * your own with another name is a change of model, and the replay leaves at step 1.
   */
  readonly model: (agent: string) => Model;
  /** Where the case's runs keep their journals. */
  readonly persistence: Persistence;
  /** The agents' wall clock, in ms. */
  readonly clock: () => number;
}

/** A call in a live run that's waiting for a person, as a case's `approve` is asked about it. */
export interface ApprovalAsked {
  /** The run the call is in: the root or a sub-run. */
  readonly runId: string;
  /** The step the call is in. */
  readonly step: number;
  /** The call's id. */
  readonly callId: string;
  /** The tool the model called. */
  readonly tool: string;
  /** The input the model gave it. */
  readonly input: JsonValue;
}

/** How a live case decides a waiting call: as a person would, after a wait. */
export interface ApprovalAnswer {
  /** Whether the call may run. */
  readonly approved: boolean;
  /** Who decided, for the journal. */
  readonly by: string;
  /** Why, for the journal and the model. */
  readonly note?: string;
  /** How long after the run asked the decision comes, in ms on the agents' clock. */
  readonly afterMs: number;
}

/** One case of an eval: a run tree's agents, its input, its recording, and how it's scored. */
export interface EvalCase<S extends Scores = Scores> {
  /** The case's name, unique in its eval, which its live run's id carries. `^[a-zA-Z0-9_-]{1,64}$`. */
  readonly name: string;
  /** Builds the case's agents, the root first, on the model, persistence and clock it's given. */
  readonly agents: (env: AgentEnv) => readonly Agent[];
  /** The root run's input, for a live run. A replay takes the recorded one. */
  readonly input: string;
  /** The run it's replayed against, and rehearsed from. Missing for a case that's only run live. */
  readonly recording?: Recording;
  /** Scores a finished run, in code. */
  readonly score: (report: RunReport, timeline: RunTimeline) => S;
  /**
   * How a live run's calls that wait for approval are decided. Undefined, or an answer of
   * undefined, leaves the call waiting, to its timeout. A replay decides them as recorded.
   */
  readonly approve?: (asked: ApprovalAsked) => ApprovalAnswer | undefined;
}

/** How each replayed case is rehearsed under faults (decision 0017). */
export interface EvalRehearsal {
  /** The seeds to run each case on: `count` of them, from `from`. */
  readonly seeds: { readonly from: number; readonly count: number };
  /** Which faults are drawn, as `rehearseRun` takes them. Default its defaults. */
  readonly faults?: RehearsalFaults;
  /** Stops a case's rehearsal once this many seeds have failed, each one shrunk. Default 1. */
  readonly maxFailures?: number;
}

/** Offline: replay each case's recording against its agents as they are now. */
export interface ReplayEvalOptions {
  /** `'replay'`. */
  readonly mode: 'replay';
  /** Parts of a request a replay may carry on past, as `replay` takes them. Default none. */
  readonly assume?: readonly ReplayAssumption[];
  /** Rehearse each case that replays to a match under faults, too. Default not. */
  readonly rehearse?: EvalRehearsal;
}

/** Live: run each case on a real model, as a durable run tree of its own. */
export interface LiveEvalOptions {
  /** `'live'`. */
  readonly mode: 'live';
  /**
   * The eval's id. Case `c`'s run is `<id>-<c>`, so running an eval again with the same id and
   * persistence resumes it: a case that finished reports again with no model call, and one that
   * was cut off carries on from its journal. `^[a-zA-Z0-9_-]{1,64}$`.
   */
  readonly id: string;
  /** The actor system the runs are spawned in. */
  readonly system: ActorSystem;
  /** The system's scheduler: the agents' clock, and the timer approvals are decided on. */
  readonly scheduler: Scheduler;
  /** The model every agent calls, or the one for each case's agent of each name. */
  readonly model: Model | ((caseName: string, agent: string) => Model);
  /** Where the runs' journals are kept: SQLite, say, so a killed eval resumes. */
  readonly persistence: Persistence;
  /** How many cases run at once. Default 1. */
  readonly concurrency?: number;
  /**
   * Whether a model error would hit every case, so the eval takes no more cases once it's seen.
   * Default: a `ModelError` that isn't retryable, from a status of 401, 403 or 404, as a
   * rejected key, a key with no access, or a model that isn't there gives.
   */
  readonly stopOn?: (error: unknown) => boolean;
}

/** How {@link evaluate} runs its cases. */
export type EvaluateOptions = ReplayEvalOptions | LiveEvalOptions;

/**
 * How a case went, before it was scored. A minor version can add kinds, and fields to one, so a
 * `switch` over `kind` needs a `default` (decision 0028).
 */
export type CaseOutcome =
  /** Its recording replayed to the end. */
  | { readonly kind: 'matched' }
  /** Its replay left the recording, so it needs recording again, live. It isn't scored. */
  | {
      readonly kind: 'diverged';
      /** The run that left the recording. */
      readonly runId: string;
      /** The step it left at. */
      readonly step: number;
      /** The runs above it, root first, with the step in each that delegated. */
      readonly via: readonly ReplayStep[];
      /** Why, in a sentence and as data. */
      readonly reason: Divergence;
    }
  /** Its live run finished. */
  | {
      readonly kind: 'finished';
      /** The live run's id: `<eval id>-<case name>`. */
      readonly runId: string;
    }
  /** Something threw: its agents, its run, its recording or its scorer. It isn't scored. */
  | {
      readonly kind: 'error';
      /** What was thrown, in a sentence. */
      readonly message: string;
      /** Whether the error is one that stopped the eval. */
      readonly stoppedEval?: true;
    }
  /** It wasn't run: it has no recording to replay, or the eval stopped before it. */
  | {
      readonly kind: 'notRun';
      /** Why not. */
      readonly message: string;
    };

/** A seed that broke an invariant, shrunk, with the line that replays it. */
export interface RehearsalFailure {
  /** The seed. */
  readonly seed: number;
  /** The invariant it broke. */
  readonly invariant: string;
  /** What went wrong, in the shrunk run. */
  readonly message: string;
  /** How many faults the seed's plan had. */
  readonly faults: number;
  /** The fewest faults found that still break it. */
  readonly shrunk: FaultPlan;
  /** The line Troupe's `replay` reproduces the shrunk run from. */
  readonly replay: string;
}

/** How a case's rehearsal went. */
export interface CaseRehearsal {
  /** The first seed. */
  readonly from: number;
  /** How many seeds ran. */
  readonly seeds: number;
  /** Seeds that failed, up to `maxFailures`. */
  readonly failures: readonly RehearsalFailure[];
  /** How many seeds ended in a way the plan made expected, counted apart. */
  readonly expected: number;
}

/** One case's result. */
export interface CaseResult<S extends Scores = Scores> {
  /** The case's name. */
  readonly name: string;
  /** How it went. */
  readonly outcome: CaseOutcome;
  /** How the root run ended, when it finished. */
  readonly ending?: Ending;
  /** Its scores, when it finished: matched, or live. */
  readonly scores?: S;
  /** What the whole tree used. */
  readonly usage?: Usage;
  /** How long the root run took, from its start to its end, in ms on its clock. */
  readonly durationMs?: number;
  /** Each agent's hash as it is now, by name. Empty if the agents couldn't be built. */
  readonly agents: Readonly<Record<string, string>>;
  /** Each agent's hash in the recording, by name. Missing for a case with none. */
  readonly recorded?: Readonly<Record<string, string>>;
  /** The assumptions its replay needed. */
  readonly assumed?: readonly ReplayAssumption[];
  /** How its rehearsal went, if it was rehearsed. */
  readonly rehearsal?: CaseRehearsal;
  /** A live case's new recording, to replace its old one in a commit of its own. */
  readonly recording?: Recording;
}

/** What produced a set of results: enough to tell two apart. */
export interface EvalConfig {
  /** Steadfast's version. */
  readonly steadfast: string;
  /** How the cases ran. */
  readonly mode: 'replay' | 'live';
  /** A live eval's id. */
  readonly id?: string;
  /** A replay's assumptions, as asked for. */
  readonly assume?: readonly ReplayAssumption[];
  /** A rehearsal's seeds. */
  readonly rehearse?: { readonly from: number; readonly count: number };
  /** How many live cases ran at once. */
  readonly concurrency?: number;
}

/** An eval's results, as one JSON value. */
export interface EvalResults<S extends Scores = Scores> {
  /** The format's version. */
  readonly format: 1;
  /** What produced them. */
  readonly config: EvalConfig;
  /** Every case, in the order given. */
  readonly cases: readonly CaseResult<S>[];
  /** Set when a live eval stopped early, on an error every case would hit. */
  readonly stopped?: {
    /** The case that saw it first. */
    readonly case: string;
    /** The error, in a sentence. */
    readonly message: string;
  };
}

/** What tests and the example's script set that users can't. */
export interface EvaluateInternals {
  /** A bug planted in every rehearsal's runs. */
  readonly plant?: Plant;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const REPLAY_KEYS = new Set(['mode', 'assume', 'rehearse']);
const LIVE_KEYS = new Set([
  'mode',
  'id',
  'system',
  'scheduler',
  'model',
  'persistence',
  'concurrency',
  'stopOn',
]);
const STOPPING_STATUSES = new Set([401, 403, 404]);
/** How long before a decision that found no run is sent again: a sub-run not spawned yet. */
const RESEND_MS = 1_000;

/**
 * Runs `cases` and scores each one in code (decision 0018). With `mode: 'replay'`, each case's
 * recording is replayed against its agents as they are now, with no model calls: a case that
 * leaves its recording is reported with where and why, not scored, and with `rehearse` each one
 * that matches is rehearsed under faults. With `mode: 'live'`, each case runs as a run tree of its
 * own, scored and recorded anew. A case that throws is recorded with its error, and the rest still
 * run, unless the error is one every case would hit, which stops a live eval after the cases in
 * flight.
 * @throws TypeError at once for bad cases or options.
 * @returns A promise of the results, in the cases' order.
 */
export function evaluate<S extends Scores>(
  cases: readonly EvalCase<S>[],
  options: EvaluateOptions,
): Promise<EvalResults<S>> {
  return evaluateWith(cases, options, {});
}

/** {@link evaluate}, with what only tests and the example's script set. */
export function evaluateWith<S extends Scores>(
  cases: readonly EvalCase<S>[],
  options: EvaluateOptions,
  internals: EvaluateInternals,
): Promise<EvalResults<S>> {
  checkCases(cases);
  const raw: unknown = options;
  if (typeof raw !== 'object' || raw === null) {
    throw new TypeError('evaluate: give an options object');
  }
  const { mode } = raw as { mode?: unknown };
  if (mode === 'replay') {
    checkReplayOptions(options as ReplayEvalOptions);
    return evaluateReplay(cases, options as ReplayEvalOptions, internals);
  }
  if (mode === 'live') {
    checkLiveOptions(options as LiveEvalOptions);
    return evaluateLive(cases, options as LiveEvalOptions);
  }
  throw new TypeError(`evaluate: mode must be "replay" or "live", got ${describe(mode)}`);
}

async function evaluateReplay<S extends Scores>(
  cases: readonly EvalCase<S>[],
  options: ReplayEvalOptions,
  internals: EvaluateInternals,
): Promise<EvalResults<S>> {
  const results: CaseResult<S>[] = [];
  // One at a time: a replay is on virtual time, so there's nothing to wait for in parallel.
  for (const c of cases) results.push(await replayCase(c, options, internals));
  const { assume, rehearse: rehearsal } = options;
  return {
    format: 1,
    config: {
      steadfast: VERSION,
      mode: 'replay',
      ...(assume === undefined ? {} : { assume }),
      ...(rehearsal === undefined ? {} : { rehearse: rehearsal.seeds }),
    },
    cases: results,
  };
}

async function replayCase<S extends Scores>(
  c: EvalCase<S>,
  options: ReplayEvalOptions,
  internals: EvaluateInternals,
): Promise<CaseResult<S>> {
  const { recording } = c;
  if (recording === undefined) {
    return {
      name: c.name,
      outcome: { kind: 'notRun', message: 'it has no recording to replay' },
      agents: {},
    };
  }
  const recorded = Object.fromEntries(recording.agents.map((a) => [a.name, a.hash]));
  let agents: readonly Agent[] = [];
  try {
    agents = c.agents(replayEnv(recording));
    checkAgents(agents);
    const assume = options.assume === undefined ? {} : { assume: options.assume };
    const result = await replay(recording, agents, assume);
    const base = { name: c.name, agents: hashesOf(agents), recorded, assumed: result.assumed };
    if (result.kind === 'diverged') {
      const { runId, step, via, reason } = result;
      return { ...base, outcome: { kind: 'diverged', runId, step, via, reason } };
    }
    const scores = scoreOf(c, result.report, result.timeline);
    const rehearsal =
      options.rehearse === undefined
        ? {}
        : { rehearsal: await rehearseCase(recording, agents, options, internals) };
    return {
      ...base,
      outcome: { kind: 'matched' },
      ...finished(result.report, result.timeline),
      scores,
      ...rehearsal,
    };
  } catch (error) {
    return {
      name: c.name,
      outcome: { kind: 'error', message: messageOf(error) },
      agents: hashesOf(agents),
      recorded,
    };
  }
}

async function rehearseCase(
  recording: Recording,
  agents: readonly Agent[],
  options: ReplayEvalOptions,
  internals: EvaluateInternals,
): Promise<CaseRehearsal> {
  // Checked when the options were.
  const rehearsal = options.rehearse as EvalRehearsal;
  const scenarioOptions = {
    recording,
    agents,
    ...(options.assume === undefined ? {} : { assume: options.assume }),
    ...(rehearsal.faults === undefined ? {} : { faults: rehearsal.faults }),
  };
  const s =
    internals.plant === undefined
      ? rehearseRun(scenarioOptions)
      : rehearseRunWith(scenarioOptions, { plant: internals.plant });
  const report = await rehearse(s, {
    seeds: rehearsal.seeds,
    maxFailures: rehearsal.maxFailures ?? 1,
  });
  return {
    from: rehearsal.seeds.from,
    seeds: report.seeds,
    failures: report.failures.map((f) => ({
      seed: f.seed,
      invariant: f.invariant,
      message: f.shrunk.violation.message,
      faults: f.plan.length,
      shrunk: f.shrunk.plan,
      replay: f.replay,
    })),
    expected: report.expected,
  };
}

async function evaluateLive<S extends Scores>(
  cases: readonly EvalCase<S>[],
  options: LiveEvalOptions,
): Promise<EvalResults<S>> {
  const concurrency = options.concurrency ?? 1;
  const stopOn = options.stopOn ?? stopsEveryCase;
  const results: (CaseResult<S> | undefined)[] = cases.map(() => undefined);
  const eval_ = {
    stopped: undefined as { case: string; message: string } | undefined,
  };
  const stop = (name: string, error: unknown): void => {
    eval_.stopped ??= { case: name, message: messageOf(error) };
  };
  let next = 0;
  // A worker takes the next case until there are none, or until an error every case would hit has
  // been seen. The cases in flight then finish, as log-triage's do.
  const worker = async (): Promise<void> => {
    while (eval_.stopped === undefined && next < cases.length) {
      const i = next++;
      results[i] = await liveCase(cases[i] as EvalCase<S>, options, (error) => {
        if (!stopOn(error)) return false;
        stop((cases[i] as EvalCase<S>).name, error);
        return true;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  const { stopped } = eval_;
  return {
    format: 1,
    config: { steadfast: VERSION, mode: 'live', id: options.id, concurrency },
    cases: cases.map(
      (c, i) =>
        results[i] ?? {
          name: c.name,
          outcome: {
            kind: 'notRun',
            message: `the eval stopped before it, on case ${stopped?.case ?? ''}'s error`,
          },
          agents: {},
        },
    ),
    ...(stopped === undefined ? {} : { stopped }),
  };
}

async function liveCase<S extends Scores>(
  c: EvalCase<S>,
  options: LiveEvalOptions,
  stops: (error: unknown) => boolean,
): Promise<CaseResult<S>> {
  const { system, scheduler, persistence } = options;
  const runId = `${options.id}-${c.name}`;
  const clock = () => scheduler.now();
  /** The error every case would hit, if this case's models met one. */
  const seen = { stopping: undefined as unknown };
  const env: AgentEnv = {
    model: (agentName) => {
      const model =
        typeof options.model === 'function' ? options.model(c.name, agentName) : options.model;
      return watched(model, (error) => {
        if (seen.stopping === undefined && stops(error)) seen.stopping = error;
      });
    },
    persistence,
    clock,
  };
  let agents: readonly Agent[] = [];
  try {
    agents = c.agents(env);
    checkAgents(agents);
    const root = agents[0] as Agent;
    const approvals = liveApprovals(c, agents, scheduler);
    const handle = startRun(system, root, runId, {
      input: c.input,
      onProgress: (p) => {
        if (p.type === 'resumed' && p.seq > 0) approvals.resumed(p.runId);
        if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
          const { runId: run, step, callId, tool, input, requestedAt } = p.event;
          approvals.ask({ runId: run, step, callId, tool, input }, requestedAt);
        }
      },
    });
    approvals.handle = handle;
    const report = await handle.done;
    const timeline = await readRun(root, runId);
    const recording = await record(agents, runId);
    const base = { name: c.name, agents: hashesOf(agents) };
    if (seen.stopping !== undefined) {
      return {
        ...base,
        outcome: { kind: 'error', message: messageOf(seen.stopping), stoppedEval: true },
        ...finished(report, timeline),
        recording,
      };
    }
    return {
      ...base,
      outcome: { kind: 'finished', runId },
      ...finished(report, timeline),
      scores: scoreOf(c, report, timeline),
      recording,
    };
  } catch (error) {
    return {
      name: c.name,
      outcome: { kind: 'error', message: messageOf(error) },
      agents: hashesOf(agents),
    };
  }
}

/** Decides a live case's waiting calls as its `approve` says, after its wait. */
interface LiveApprovals {
  /** The run's handle, once `startRun` has returned it. Decisions are only sent from timers. */
  handle: RunHandle | undefined;
  /** A call has asked: decide it when its answer says. */
  readonly ask: (asked: ApprovalAsked, requestedAt: number) => void;
  /** A run has resumed from its journal: decide the waits it holds from what's left of them. */
  readonly resumed: (runId: string) => void;
}

function liveApprovals(c: EvalCase, agents: readonly Agent[], scheduler: Scheduler): LiveApprovals {
  const scheduled = new Set<string>();
  const approvals: LiveApprovals = {
    handle: undefined,
    ask: (asked, requestedAt) => {
      const key = `${asked.runId} ${asked.callId}`;
      if (scheduled.has(key)) return;
      scheduled.add(key);
      const answer = c.approve?.(asked);
      if (answer === undefined) return;
      const { approved, by, note } = answer;
      const send = (): void => {
        approvals.handle
          ?.decide({
            runId: asked.runId,
            callId: asked.callId,
            approved,
            by,
            ...(note === undefined ? {} : { note }),
          })
          .then(
            (reply) => {
              if (!reply.ok && reply.reason === 'unknownRun') scheduler.setTimer(send, RESEND_MS);
            },
            () => scheduler.setTimer(send, RESEND_MS),
          );
      };
      scheduler.setTimer(send, Math.max(0, requestedAt + answer.afterMs - scheduler.now()));
    },
    resumed: (runId) => {
      // The run's agent isn't in the message, so each of the case's agents' journals is read for
      // it. Only one has the run's events.
      for (const a of agents) {
        readRun(a, runId).then(
          (t) => {
            for (const [callId, approval] of Object.entries(t.state.approvals)) {
              if (approval.status !== 'waiting') continue;
              for (const step of t.steps) {
                const call = step.tools.find((tc) => tc.callId === callId);
                if (call === undefined) continue;
                const asked = {
                  runId,
                  step: step.step,
                  callId,
                  tool: call.name,
                  input: call.input,
                };
                approvals.ask(asked, approval.requestedAt);
              }
            }
          },
          // A journal that can't be read leaves its waits to time out, as nobody deciding would.
          () => undefined,
        );
      }
    },
  };
  return approvals;
}

/** `model`, telling `saw` every error it throws before throwing it on. */
function watched(model: Model, saw: (error: unknown) => void): Model {
  return {
    name: model.name,
    call: async (request, options) => {
      try {
        return await model.call(request, options);
      } catch (error) {
        saw(error);
        throw error;
      }
    },
  };
}

/** The default `stopOn`: a refused key, a key with no access, or a model that isn't there. */
function stopsEveryCase(error: unknown): boolean {
  if (!(error instanceof ModelError) || error.retryable) return false;
  const cause: unknown = error.cause;
  const status =
    typeof cause === 'object' && cause !== null
      ? (cause as { status?: unknown }).status
      : undefined;
  return typeof status === 'number' && STOPPING_STATUSES.has(status);
}

/** What a replay's agents are built on: a replay replaces their models and persistence anyway. */
function replayEnv(recording: Recording): AgentEnv {
  return {
    model: (agentName) => ({
      name: recording.agents.find((a) => a.name === agentName)?.model ?? agentName,
      call: () =>
        Promise.reject(
          new ModelError('evaluate: a replay answers from its recording, never from the model', {
            retryable: false,
          }),
        ),
    }),
    persistence: inMemoryPersistence(),
    // A replay runs on its own virtual clock, from the recording's start.
    clock: () => 0,
  };
}

/** A finished run's ending, usage and duration. */
function finished(
  report: RunReport,
  timeline: RunTimeline,
): Pick<CaseResult, 'ending' | 'usage' | 'durationMs'> {
  const first = timeline.events[0]?.timestamp ?? 0;
  const last = timeline.events.at(-1)?.timestamp ?? first;
  return {
    ending: { outcome: report.outcome, text: report.text },
    usage: report.treeUsage,
    durationMs: last - first,
  };
}

/** The case's scores for a finished run, checked to be JSON numbers and booleans. */
function scoreOf<S extends Scores>(c: EvalCase<S>, report: RunReport, timeline: RunTimeline): S {
  const scores: unknown = c.score(report, timeline);
  if (typeof scores !== 'object' || scores === null || Array.isArray(scores)) {
    throw new TypeError(`score must return an object of numbers and booleans`);
  }
  for (const [key, value] of Object.entries(scores)) {
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      continue;
    }
    throw new TypeError(
      `score must return finite numbers and booleans, and ${key} is ${describe(value)}`,
    );
  }
  return scores as S;
}

function hashesOf(agents: readonly Agent[]): Record<string, string> {
  return Object.fromEntries(agents.filter(isAgent).map((a) => [a.name, agentHash(a)]));
}

function checkAgents(agents: unknown): void {
  if (!Array.isArray(agents) || agents.length === 0 || !agents.every(isAgent)) {
    throw new TypeError('agents must return a non-empty array of agents made by agent()');
  }
}

function checkCases(cases: unknown): void {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new TypeError('evaluate: cases must be a non-empty array');
  }
  const names = new Set<string>();
  for (const c of cases as unknown[]) {
    if (typeof c !== 'object' || c === null) {
      throw new TypeError('evaluate: each case must be an object');
    }
    const { name, agents, input, score, approve } = c as Record<string, unknown>;
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw new TypeError(
        `evaluate: a case's name must match ${String(NAME)}, got ${describe(name)}`,
      );
    }
    if (names.has(name)) throw new TypeError(`evaluate: two cases are named "${name}"`);
    names.add(name);
    if (typeof agents !== 'function' || typeof score !== 'function') {
      throw new TypeError(`evaluate: case "${name}" needs agents and score functions`);
    }
    if (typeof input !== 'string') {
      throw new TypeError(`evaluate: case "${name}"'s input must be a string`);
    }
    if (approve !== undefined && typeof approve !== 'function') {
      throw new TypeError(`evaluate: case "${name}"'s approve must be a function`);
    }
  }
}

function checkKeys(options: object, keys: ReadonlySet<string>): void {
  for (const key of Object.keys(options)) {
    if (!keys.has(key)) throw new TypeError(`evaluate: unknown option "${key}"`);
  }
}

function checkReplayOptions(options: ReplayEvalOptions): void {
  checkKeys(options, REPLAY_KEYS);
  const { assume, rehearse: rehearsal } = options as {
    assume?: unknown;
    rehearse?: unknown;
  };
  if (assume !== undefined && !Array.isArray(assume)) {
    throw new TypeError('evaluate: assume must be an array');
  }
  if (rehearsal === undefined) return;
  if (typeof rehearsal !== 'object' || rehearsal === null) {
    throw new TypeError('evaluate: rehearse must be an object');
  }
  const { seeds, maxFailures } = rehearsal as { seeds?: unknown; maxFailures?: unknown };
  const { from, count } = (typeof seeds === 'object' && seeds !== null ? seeds : {}) as {
    from?: unknown;
    count?: unknown;
  };
  if (!isInteger(from, 1) || !isInteger(count, 1)) {
    throw new TypeError('evaluate: rehearse.seeds must be { from, count }, integers from 1');
  }
  if (maxFailures !== undefined && !isInteger(maxFailures, 1)) {
    throw new TypeError('evaluate: rehearse.maxFailures must be an integer from 1');
  }
}

function checkLiveOptions(options: LiveEvalOptions): void {
  checkKeys(options, LIVE_KEYS);
  const raw = options as unknown as Record<string, unknown>;
  checkLiveWorld(raw);
  const { model } = raw;
  const m = model as Partial<Model> | undefined;
  if (
    typeof model !== 'function' &&
    (typeof m?.call !== 'function' || typeof m.name !== 'string')
  ) {
    throw new TypeError('evaluate: model must be a model, or a function of case and agent');
  }
  checkLiveRest(raw);
}

/** A live eval's id, and the system and scheduler it runs in. */
function checkLiveWorld(raw: Record<string, unknown>): void {
  const { id, system, scheduler } = raw;
  if (typeof id !== 'string' || !NAME.test(id)) {
    throw new TypeError(`evaluate: id must match ${String(NAME)}, got ${describe(id)}`);
  }
  if (typeof system !== 'object' || system === null) {
    throw new TypeError('evaluate: a live eval needs the actor system to run in');
  }
  const s = scheduler as Partial<Scheduler> | undefined;
  if (typeof s?.now !== 'function' || typeof s.setTimer !== 'function') {
    throw new TypeError("evaluate: a live eval needs the system's scheduler");
  }
}

/** A live eval's persistence, concurrency and `stopOn`. */
function checkLiveRest(raw: Record<string, unknown>): void {
  const { persistence, concurrency, stopOn } = raw;
  if (typeof persistence !== 'object' || persistence === null) {
    throw new TypeError('evaluate: a live eval needs persistence for its journals');
  }
  if (concurrency !== undefined && !isInteger(concurrency, 1)) {
    throw new TypeError('evaluate: concurrency must be an integer from 1');
  }
  if (stopOn !== undefined && typeof stopOn !== 'function') {
    throw new TypeError('evaluate: stopOn must be a function');
  }
}

function isInteger(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describe(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return JSON.stringify(value);
  return value === null ? 'null' : typeof value;
}
