// Fault injection on Rehearsal (decision 0017). A recorded run tree is rehearsed on one simulated
// node: its agents are rebuilt on each incarnation, on the simulated database and the node's own
// clock, with every model replaced by a replay model paced as the recording was. Rehearsal draws
// kills, pauses, slow and failing journals and drifting clocks into each seed's plan, and
// Steadfast's own faults on models and tools beside them (Troupe's 0049), so a failure shrinks to
// the fault that caused it and one line replays it. What happened outside the journal, each model
// call and each tool's effect, is noted in the history for the invariants to read.

import type { JsonValue } from '@kylewillett/troupe';
import {
  scenario,
  type FaultKind,
  type OwnFault,
  type OwnFaultOptions,
  type Scenario,
  type SetupContext,
} from '@kylewillett/troupe/rehearsal';
import { agent, isAgent, type Agent } from '../agent.js';
import { delegate } from '../delegate.js';
import { plantIn, type Plant } from '../internal/plants.js';
import { ModelError, type Model, type ModelRequest, type ModelResponse } from '../model.js';
import { readRun, type RunTimeline } from '../read-run.js';
import { finalText } from '../run/state.js';
import { startRun, type RunHandle } from '../start-run.js';
import { badRequest, overloaded, rateLimited, timedOut } from '../testkit/errors.js';
import { RetryableToolError, type Tool, type ToolContext } from '../tool.js';
import { departureDivergence, transcriptDeparture, type ReplayAssumption } from './compare.js';
import { foldRecording, recordedAgents } from './fold-recording.js';
import { agentRunInvariants } from './invariants.js';
import type { Recording } from './recording.js';
import {
  endedAsking,
  endingOf,
  eventAt,
  hang,
  pastRecording,
  requestChanges,
  responseDeparture,
  waitUntil,
  type RecordedRunFold,
} from './replay-model.js';

/**
 * Steadfast's own kinds of fault, on a run's models and tools, which Rehearsal draws into each
 * seed's plan beside its own. Each lasts a window of simulated time, and every call that starts in
 * the window has it.
 */
export type StepFault =
  /** The model answers 429, with a `retry-after` drawn from 500 to 5,000 ms. */
  | 'rateLimited'
  /** The model answers 529: the provider is overloaded. */
  | 'overloaded'
  /** The model call hangs until its client's timeout, drawn from 5 to 30 s, and fails. */
  | 'modelHang'
  /** The model streams part of its answer, then the stream is cut off. */
  | 'streamCut'
  /** The model refuses the request outright, which ends the run. Only with `unsurvivable`. */
  | 'modelError'
  /** A tool throws `RetryableToolError` before it does anything. */
  | 'toolError'
  /** A tool hangs past its `timeoutMs`. */
  | 'toolHang'
  /**
   * A tool does what it does, then crashes before it returns. Only on idempotent tools, unless
   * `unsurvivable` is set, since a tool that isn't safe to repeat reports the crash to the model.
   */
  | 'toolCrash';

/** Every {@link StepFault}, in the order a scenario declares them. */
export const STEP_FAULTS: readonly StepFault[] = Object.freeze([
  'rateLimited',
  'overloaded',
  'modelHang',
  'streamCut',
  'modelError',
  'toolError',
  'toolHang',
  'toolCrash',
]);

/** Which faults each seed's plan draws, and how often. */
export interface RehearsalFaults {
  /** Rehearsal's kills, pauses and graceful restarts of the node. Default true. */
  readonly nodes?: boolean;
  /** Rehearsal's slow, hung, failing and lost journal calls, and the node cut off from them. Default true. */
  readonly disks?: boolean;
  /** Rehearsal's clock drift and jumps. Default true. */
  readonly clocks?: boolean;
  /** Only these of Rehearsal's kinds, in place of the three groups above. */
  readonly only?: readonly FaultKind[];
  /**
   * Steadfast's own kinds: all of those a run is meant to survive, none, or a list. Default true.
   * A list may name `modelError` only with `unsurvivable`.
   */
  readonly steps?: boolean | readonly StepFault[];
  /**
   * Draws faults a run isn't meant to survive too: `modelError`, and `toolCrash` on tools that
   * aren't idempotent. Default false (milestone 4's design: only survivable faults by default).
   */
  readonly unsurvivable?: boolean;
  /** As Rehearsal's: how many faults start a minute, on average. Default 6. */
  readonly perMinute?: number;
  /** As Rehearsal's: how many faults can be under way at once. Default 2. */
  readonly concurrent?: number;
  /** As Rehearsal's: the range each fault's length is drawn from, in ms. Default `[1_000, 8_000]`. */
  readonly lastingMs?: readonly [number, number];
}

/** What {@link rehearseRun} takes. */
export interface RehearseRunOptions {
  /** The run tree to rehearse, as `record` made it. Its root must have finished. */
  readonly recording: Recording;
  /**
   * The agents, as they are now: `agents[0]` is the root's, and the agents it delegates to are
   * found through its delegations, as `replay` finds them. They're rebuilt on each node
   * incarnation, with their models replaced, and their tools really run.
   */
  readonly agents: readonly Agent[];
  /** As `replay`'s: parts of a request that may differ from the recorded one. Default none. */
  readonly assume?: readonly ReplayAssumption[];
  /** Which faults each seed draws. Default every survivable kind. */
  readonly faults?: RehearsalFaults;
  /**
   * How long after the faults end every run must have finished, in ms of simulation time: the
   * run's quiet tail. Default the recorded tree's length plus a minute.
   */
  readonly finishWithinMs?: number;
}

/** What only tests set: a bug to plant in every rebuilt agent's runs. */
export interface RehearseRunInternals {
  readonly plant?: Plant;
}

/** The node every run is on. A scenario's node count is fixed at one until milestone 5. */
export const NODE = 'node';
/** The note made as each model call begins. */
export const MODEL_CALL = 'modelCall';
/** The note made as each tool call begins. */
export const TOOL_CALL = 'toolCall';
/** The note made once a tool has done what it does, before it returns. */
export const TOOL_EFFECT = 'toolEffect';
/** What a run that leaves its recording during a rehearsal is failed with, before the reason. */
export const LEFT = 'The run left its recording at step ';

const KEYS = new Set(['recording', 'agents', 'assume', 'faults', 'finishWithinMs']);
const FAULT_KEYS = new Set([
  'nodes',
  'disks',
  'clocks',
  'only',
  'steps',
  'unsurvivable',
  'perMinute',
  'concurrent',
  'lastingMs',
]);
const ASSUMPTIONS: ReadonlySet<string> = new Set(['system', 'tools', 'model']);
const MODEL_FAULTS: ReadonlySet<string> = new Set([
  'rateLimited',
  'overloaded',
  'modelHang',
  'streamCut',
  'modelError',
]);
const TOOL_FAULTS: ReadonlySet<string> = new Set(['toolError', 'toolHang', 'toolCrash']);
/** How a sub-run cancelled by its parent's end words it. */
const BY_PARENT = 'Cancelled: The parent run finished:';
/** How long the approvals driver waits to send a decision again that got no answer. */
const RESEND_MS = 1_000;
/** How long the approvals driver waits for a journal read before it reads again. */
const READ_TIMEOUT_MS = 5_000;
/** Faults land on the recorded run's span and this much past it. */
const FAULTS_PAST_SPAN_MS = 5_000;
/** The quiet tail's length past the recorded span, by default. */
const FINISH_MARGIN_MS = 60_000;

/** How each of Steadfast's own kinds is declared to Rehearsal. */
const DECLARED: Readonly<Record<StepFault, OwnFaultOptions>> = {
  rateLimited: { draw: (chance) => ({ retryAfterMs: chance.int(500, 5_000) }) },
  overloaded: {},
  modelHang: { draw: (chance) => ({ timeoutMs: chance.int(5_000, 30_000) }) },
  streamCut: { draw: (chance) => ({ percent: chance.int(10, 90) }) },
  modelError: {},
  toolError: {},
  toolHang: {},
  toolCrash: {},
};

/**
 * Makes a Rehearsal scenario that rehearses `recording`'s run tree on one node, under faults drawn
 * from each seed, with the invariants for agent runs (decision 0017). Run it with Troupe's
 * `rehearse`, `scenario.run` or `replay`.
 * @throws TypeError at once for a malformed recording, one whose root hasn't finished or that a
 *   person cancelled, agents whose root isn't the recording's, or bad options.
 */
export function rehearseRun(options: RehearseRunOptions): Scenario {
  return rehearseRunWith(options, {});
}

/** {@link rehearseRun}, with what only tests set. */
export function rehearseRunWith(
  options: RehearseRunOptions,
  internals: RehearseRunInternals,
): Scenario {
  const checked = checkOptions(options);
  const { recording, root, assume, faults } = checked;
  const folds = new Map<string, RecordedRunFold>(
    recording.runs.map((r) => [
      r.runId,
      { agent: r.agent, timeline: foldRecording(recording, r.runId) },
    ]),
  );
  checkRecorded(recording, folds);
  const span = spanOf(recording);
  const quietFrom = span + FAULTS_PAST_SPAN_MS;
  const finishWithinMs = checked.finishWithinMs ?? span + FINISH_MARGIN_MS;
  const originals = treeOf(root);
  const invariants = agentRunInvariants({
    recording,
    agents: [...originals.values()],
    quietFrom,
    finishWithinMs,
  });
  return scenario({
    nodes: [NODE],
    durationMs: quietFrom + finishWithinMs,
    quietMs: finishWithinMs,
    setup: (ctx) => {
      node(ctx, { recording, folds, root, assume, unsurvivable: faults.unsurvivable }, internals);
      return undefined;
    },
    faults: faults.rehearsal,
    invariants,
  });
}

interface Checked {
  readonly recording: Recording;
  readonly root: Agent;
  readonly assume: ReadonlySet<ReplayAssumption>;
  readonly faults: {
    readonly rehearsal: NonNullable<Parameters<typeof scenario>[0]['faults']>;
    readonly unsurvivable: boolean;
  };
  readonly finishWithinMs: number | undefined;
}

function checkOptions(options: unknown): Checked {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('rehearseRun: options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`rehearseRun: unknown option "${key}"`);
  }
  const o = options as Partial<Record<string, unknown>>;
  const recording = o.recording as Recording;
  // Checks the recording, and refuses a format it doesn't read.
  recordedAgents(recording);
  const agents = o.agents;
  if (!Array.isArray(agents) || agents.length === 0 || !agents.every(isAgent)) {
    throw new TypeError('rehearseRun: agents must be a non-empty array of agents made by agent()');
  }
  const root = agents[0] as Agent;
  if (root.name !== recording.root.agent) {
    throw new TypeError(
      `rehearseRun: the recording's root is a run of "${recording.root.agent}", and agents[0] is "${root.name}"`,
    );
  }
  const assume = o.assume;
  if (
    assume !== undefined &&
    (!Array.isArray(assume) || !assume.every((a) => ASSUMPTIONS.has(a as string)))
  ) {
    throw new TypeError("rehearseRun: assume must be an array of 'system', 'tools' and 'model'");
  }
  const finishWithinMs = o.finishWithinMs;
  if (
    finishWithinMs !== undefined &&
    !(typeof finishWithinMs === 'number' && Number.isInteger(finishWithinMs) && finishWithinMs > 0)
  ) {
    throw new TypeError('rehearseRun: finishWithinMs must be a positive integer of ms');
  }
  return {
    recording,
    root,
    assume: new Set((assume ?? []) as ReplayAssumption[]),
    faults: checkFaults(o.faults),
    finishWithinMs,
  };
}

function checkFaults(faults: unknown): Checked['faults'] {
  if (faults === undefined) return checkFaults({});
  if (typeof faults !== 'object' || faults === null) {
    throw new TypeError('rehearseRun: faults must be an object');
  }
  for (const key of Object.keys(faults)) {
    if (!FAULT_KEYS.has(key)) throw new TypeError(`rehearseRun: unknown option "faults.${key}"`);
  }
  const f = faults as RehearsalFaults;
  const unsurvivable = f.unsurvivable ?? false;
  if (typeof unsurvivable !== 'boolean') {
    throw new TypeError('rehearseRun: faults.unsurvivable must be a boolean');
  }
  const steps = f.steps ?? true;
  let kinds: readonly StepFault[];
  if (steps === true) kinds = STEP_FAULTS.filter((k) => unsurvivable || k !== 'modelError');
  else if (steps === false) kinds = [];
  else if (isStepFaults(steps)) {
    if (steps.includes('modelError') && !unsurvivable) {
      throw new TypeError('rehearseRun: faults.steps can name modelError only with unsurvivable');
    }
    kinds = steps;
  } else {
    throw new TypeError(
      `rehearseRun: faults.steps must be a boolean or a list of ${STEP_FAULTS.join(', ')}`,
    );
  }
  for (const group of ['nodes', 'disks', 'clocks'] as const) {
    if (f[group] !== undefined && typeof f[group] !== 'boolean') {
      throw new TypeError(`rehearseRun: faults.${group} must be a boolean`);
    }
  }
  // The rest are Rehearsal's own options, which it checks.
  const rehearsal = {
    ...(f.only === undefined
      ? { nodes: f.nodes ?? true, disks: f.disks ?? true, clocks: f.clocks ?? true }
      : { only: f.only }),
    ...(f.perMinute === undefined ? {} : { perMinute: f.perMinute }),
    ...(f.concurrent === undefined ? {} : { concurrent: f.concurrent }),
    ...(f.lastingMs === undefined ? {} : { lastingMs: f.lastingMs }),
    own: Object.fromEntries(kinds.map((k) => [k, DECLARED[k]])),
  };
  return { rehearsal, unsurvivable };
}

/** Refuses a recording a rehearsal can't follow: an unfinished root, or a person's cancel. */
function checkRecorded(recording: Recording, folds: ReadonlyMap<string, RecordedRunFold>): void {
  const root = folds.get(recording.root.runId);
  if (root?.timeline.state.phase !== 'finished') {
    throw new TypeError(
      `rehearseRun: the recording's root run ${recording.root.runId} hasn't finished, so it has no end to rehearse to`,
    );
  }
  for (const [runId, { timeline }] of folds) {
    const ending = endingOf(timeline);
    if (ending?.outcome === 'cancelled' && !ending.text.startsWith(BY_PARENT)) {
      throw new TypeError(
        `rehearseRun: run ${runId} was cancelled by a person, which a rehearsal doesn't replay yet`,
      );
    }
  }
}

/** How long the recorded tree ran, in ms: from its first event to its last. */
function spanOf(recording: Recording): number {
  const times = recording.runs.flatMap((r) => r.events.map((e) => e.timestamp));
  return times.length === 0 ? 0 : Math.max(...times) - Math.min(...times);
}

/** Every agent in `root`'s tree, by name. */
function treeOf(root: Agent): ReadonlyMap<string, Agent> {
  const found = new Map<string, Agent>();
  const visit = (a: Agent): void => {
    const seen = found.get(a.name);
    if (seen !== undefined) {
      // Two agents of one name would share every journal stream id.
      if (seen !== a) {
        throw new TypeError(`rehearseRun: two different agents in the tree are named "${a.name}"`);
      }
      return;
    }
    found.set(a.name, a);
    for (const t of a.tools) if (t.delegatesTo !== undefined) visit(t.delegatesTo);
  };
  visit(root);
  return found;
}

interface NodeWorld {
  readonly recording: Recording;
  readonly folds: ReadonlyMap<string, RecordedRunFold>;
  readonly root: Agent;
  readonly assume: ReadonlySet<ReplayAssumption>;
  readonly unsurvivable: boolean;
}

/**
 * One node incarnation: the agents rebuilt on its database and clock, and the root run spawned,
 * which recovers from its journal on every incarnation after the first, as a restarted process's
 * would. Its approvals are decided as recorded, by a driver that finds the waits in the journal.
 */
function node(ctx: SetupContext, world: NodeWorld, internals: RehearseRunInternals): void {
  const { recording, folds, assume, unsurvivable } = world;
  const { scheduler, note } = ctx;
  const clock = () => scheduler.now();
  const persistence = ctx.db.persistence();
  const specs = new Map(recording.agents.map((s) => [s.name, s]));
  const rebuilt = new Map<string, Agent>();
  /** The first of the scenario's own faults under way now, of one of `kinds`. */
  const active = (kinds: ReadonlySet<string>): OwnFault | undefined =>
    ctx.faults.active().find((f) => kinds.has(f.own));

  const answer = async (
    name: string,
    request: ModelRequest,
    signal: AbortSignal,
    runId: string,
    step: number,
    onText: ((text: string) => void) | undefined,
  ): Promise<ModelResponse> => {
    note(MODEL_CALL, { runId, step });
    const fault = active(MODEL_FAULTS);
    if (fault !== undefined) await modelFault(fault, signal, onText);
    const now = rebuilt.get(name) as Agent;
    const recorded = folds.get(runId);
    const spec = specs.get(name);
    const was =
      recorded?.agent === name
        ? (recorded.timeline.steps.find((s) => s.step === step) ??
          endedAsking(recorded.timeline, step, spec))
        : undefined;
    const leave = (message: string): never => {
      throw new ModelError(`${LEFT}${String(step)}: ${message}`, { retryable: false });
    };
    if (recorded === undefined || was === undefined) {
      return leave(pastRecording(recorded, name, runId, step).message);
    }
    const departure = transcriptDeparture(was.request.transcript, request.transcript);
    if (departure !== undefined) return leave(departureDivergence(departure).message);
    for (const [part, divergence] of requestChanges(was.request, request, now, spec)) {
      if (!assume.has(part)) return leave(divergence.message);
    }
    const { response } = was;
    if (response === undefined) {
      // The recorded run ended during this call: on the model's failure, which happens again, or
      // while the call waited, as it does here until the run stops it.
      const ending = endingOf(recorded.timeline);
      if (ending?.outcome === 'failed') throw badRequest(ending.text);
      return hang(signal);
    }
    const treated = await responseDeparture(was, response, now, spec);
    if (treated !== undefined) return leave(treated.message);
    await stream(response, latencyOf(recorded.timeline, was.responseSeq ?? 0), signal, onText);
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
      await waitUntil(scheduler, clock() + toolTimeOf(folds, runId, callId), signal);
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
    const model: Model = {
      name: a.model.name,
      call: (request, { signal, runId, step, onText }) => {
        if (runId === undefined || step === undefined) {
          return Promise.reject(
            new ModelError('A replay model is only called by a run, which names its run and step', {
              retryable: false,
            }),
          );
        }
        return answer(a.name, request, signal, runId, step, onText);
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
    if (internals.plant !== undefined) plantIn(made, internals.plant);
    return made;
  };
  const root = build(world.root);

  const rootId = recording.root.runId;
  const started = (folds.get(rootId) as RecordedRunFold).timeline.events[0]?.event;
  const { input, limits } =
    started?.type === 'runStarted' ? started : { input: '', limits: undefined };
  const scheduled = new Set<string>();
  /** Decides a waiting call as its recording did: the same way, by the same person, after the same wait. */
  const decide = (runId: string, callId: string, requestedAt: number): void => {
    const key = `${runId} ${callId}`;
    const approval = folds
      .get(runId)
      ?.timeline.steps.flatMap((s) => s.tools)
      .find((t) => t.callId === callId)?.approval;
    const decision = approval?.decision;
    // A timeout is the run's own to decide, and a call nobody decided on is left waiting.
    if (scheduled.has(key) || approval === undefined || decision === undefined) return;
    if (decision.timedOut === true) return;
    scheduled.add(key);
    const wait = decision.decidedAt - approval.requestedAt;
    const send = (): void => {
      handle
        .decide({
          runId,
          callId,
          approved: decision.approved,
          by: decision.by,
          ...(decision.note === undefined ? {} : { note: decision.note }),
        })
        .then(
          (reply) => {
            // Decided, or past deciding. A sub-run that isn't running yet is asked again.
            if (!reply.ok && reply.reason === 'unknownRun') scheduler.setTimer(send, RESEND_MS);
          },
          // No answer in time, as while the journal hangs: the person clicks again.
          () => {
            scheduler.setTimer(send, RESEND_MS);
          },
        );
    };
    scheduler.setTimer(send, Math.max(0, requestedAt + wait - clock()));
  };
  /** After a restart, the waits a run's journal holds are decided from what's left of them. */
  const waiting = (runId: string): void => {
    const of = rebuilt.get(folds.get(runId)?.agent ?? '');
    if (of === undefined) return;
    // A journal that can't be read now is read again soon: one that fails, and one whose reply is
    // lost, since a read from outside an actor has no timeout of its own.
    let retried = false;
    const retry = (): void => {
      if (retried) return;
      retried = true;
      scheduler.setTimer(() => {
        waiting(runId);
      }, RESEND_MS);
    };
    const cancel = scheduler.setTimer(retry, READ_TIMEOUT_MS);
    readRun(of, runId).then((t: RunTimeline) => {
      cancel();
      for (const [callId, a] of Object.entries(t.state.approvals)) {
        if (a.status === 'waiting') decide(runId, callId, a.requestedAt);
      }
    }, retry);
  };
  // Decisions are only ever sent from timers, once startRun has returned the handle.
  const handle: RunHandle = startRun(ctx.system, root, rootId, {
    input,
    ...(limits === undefined ? {} : { limits }),
    onProgress: (p) => {
      if (p.type === 'resumed' && p.seq > 0) waiting(p.runId);
      if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
        decide(p.event.runId, p.event.callId, p.event.requestedAt);
      }
    },
  });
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

function isStepFaults(value: unknown): value is readonly StepFault[] {
  return (
    Array.isArray(value) && value.every((k) => (STEP_FAULTS as readonly unknown[]).includes(k))
  );
}
