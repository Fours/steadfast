// The run: a persistent actor whose journal is the run (decision 0001). It never calls a model or
// a tool itself (decision 0002). Each command persists what a child learned, and then the new
// state says what to start next. Nothing about what the run meant to do is journaled, so the same
// derivation drives a fresh start and a recovery.

import { supervise, type ActorContext, type ActorDef, type ActorRef } from '@kylewillett/troupe';
import {
  persistentActor,
  type Effect,
  type PersistentContext,
  type PersistentState,
} from '@kylewillett/troupe/persistence';
import { checkLimits, type Agent, type RunOptions } from '../agent.js';
import { isPlanted } from '../internal/plants.js';
import type { ToolCall } from '../model.js';
import { VERSION } from '../version.js';
import { modelCall, retryAfterOf } from '../steps/model-call.js';
import { mayHaveRun, toolCall } from '../steps/tool-call.js';
import type { Tool } from '../tool.js';
import {
  afterResponse,
  attemptsRunOut,
  deadlineOf,
  deadlinePassed,
  depthLeftOf,
  limitsFor,
  timeLeft,
  tokensRunOut,
  type Stop,
} from './budget.js';
import {
  APPROVAL_TAG,
  approvalTimer,
  checkApprovals,
  denied,
  isWaiting,
  pendingApprovals,
  TIMEOUT_BY,
  timedOut,
} from './approvals.js';
import { agentHash } from './fingerprint.js';
import { compactionDue, summaryProblem, transcriptDue } from './compaction.js';
import { compactionRequestOf, requestOf, toolSpecsOf } from './request.js';
import { continues, finalText, initialState, onEvent, outcomeOf } from './state.js';
import {
  ACTOR_NAME,
  delegationResult,
  isDelegation,
  planSubRun,
  subRunChildName,
} from './sub-run.js';
import { WATCHERS, watchers, type WatchersMsg } from './watchers.js';
import {
  attemptKey,
  compactionKey,
  type CancelReply,
  type DecideReply,
  type ModelReplied,
  type RunEvent,
  type RunMsg,
  type RunLimits,
  type RunProgress,
  type RunReport,
  type RunState,
  type RunStatus,
  type Start,
  type StartReply,
  type StepTarget,
  type SubRun,
} from './types.js';

type Ctx = PersistentContext<RunMsg, RunEvent, RunState>;

/** What the run does with one type of message. */
type Handler<T extends RunMsg['type']> = (
  state: RunState,
  msg: Extract<RunMsg, { readonly type: T }>,
  ctx: Ctx,
) => Effect<RunEvent, RunState>;

/** A handler for every type of message the run takes, so none can be left out. */
type Handlers = { readonly [T in RunMsg['type']]: Handler<T> };

/**
 * Every step's children are restarted with this after a retryable failure (the spec's "Steps as
 * children"). A model error's `retryAfterMs` raises the delay for that attempt.
 */
const STEP_BACKOFF = supervise.restartWithBackoff({
  minMs: 1_000,
  maxMs: 60_000,
  randomFactor: 0.2,
  minDelayFor: retryAfterOf,
});
/**
 * Runs are persistent actors, restarted with backoff as Troupe recommends for them: a bug or a
 * journal that's down won't clear up at once, and every restart reads the stream again. Sub-runs
 * are spawned with it, and so is a root run by `startRun` (decision 0017: its rehearsal found a
 * root that stopped for good on one failed write).
 */
export const RUN_BACKOFF = supervise.restartWithBackoff({
  minMs: 1_000,
  maxMs: 60_000,
  randomFactor: 0.2,
});
/**
 * The tag on every `runStarted` and `runFinished`, so one projection hears every run start and
 * finish, across every node, durably (the milestone 5 spec's "The outcomes projection").
 */
export const RUN_TAG = 'steadfast.run';
/** Snapshot every this many events. Bump the version whenever `RunState` changes shape. */
export const SNAPSHOTS = { every: 100, version: 6 } as const;
/** What the model is told about a tool call that wasn't safe to run again (decision 0003). */
export const INTERRUPTED = mayHaveRun('The tool was interrupted');
/** The key of the run's deadline timer. Each call waiting for approval has one of its own. */
const DEADLINE = 'deadline';
/**
 * The key of a finished run's timer while it closes its sub-runs. It's active from the moment
 * the run starts closing until it reports, so it also says the report hasn't been sent.
 */
const CLOSING = 'closing';
/** The key of a new run's timer on a cluster, while it waits for a `start`. */
const IDLE = 'idle';
/** The key of a run's timer while it's handed off: its bound, `handoffMs` (decision 0022). */
const HANDOFF = 'handoff';
/**
 * How long a finished run waits for its sub-runs to close before it reports anyway. One whose
 * journal is down restarts with backoff until it can write, and the run's caller shouldn't wait
 * on that forever. A sub-run left open is closed the next time the run is spawned.
 */
export const CLOSE_TIMEOUT_MS = 30_000;

/** The model-call child's name for a step. */
export function modelChildName(step: number): string {
  return `model-${String(step)}`;
}

/** The name of the child that makes the compaction before a step. */
export function compactionChildName(step: number): string {
  return `compact-${String(step)}`;
}

/**
 * A tool-call child's name. The call id is in it when it fits Troupe's name rules, so a stale
 * child of another step can't be confused with a current one. An id that doesn't fit falls back
 * to the call's place in the response, after a `~`, which a fitting id's name can't contain there.
 */
export function toolChildName(step: number, callId: string, index: number): string {
  const name = `tool-${String(step)}-${callId}`;
  return ACTOR_NAME.test(name) ? name : `tool-${String(step)}~${String(index)}`;
}

/** What `status` replies with, given the run's id and its live sub-runs. */
export function statusOf(state: RunState, runId: string, subRuns: readonly SubRun[]): RunStatus {
  return {
    phase: state.phase,
    step: state.step,
    usage: state.usage,
    treeUsage: state.treeUsage,
    pending: state.pending,
    approvals: pendingApprovals(state, runId),
    subRuns,
    ...(state.outcome === undefined ? {} : { outcome: state.outcome }),
  };
}

/** A sub-run the run's state says is working for it, with what it needs to start. */
interface LiveSubRun {
  readonly agent: Agent;
  readonly runId: string;
  readonly task: string;
  readonly callId: string;
  readonly childName: string;
}

/** What only Steadfast itself spawns a run with, beside its {@link RunOptions}. */
export interface RunInternals {
  /**
   * For a sub-run its finished parent spawns only to close it: the reason it's cancelled with.
   * Such a run starts nothing, and cancels itself as soon as it has recovered.
   */
  readonly closing?: string;
  /**
   * For a run that's a sharded entity (decision 0020). It stops itself once it has finished and
   * reported, so Troupe forgets it, and when it's new and has had no `start` for `idleMs`, so an
   * entity a stray message woke isn't kept for good.
   */
  readonly sharded?: { readonly idleMs: number };
  /**
   * For a run on a cluster and its sub-runs: how long a handoff waits for its calls in flight
   * before it stops them, in ms (decision 0022). A run without it ignores `handoff`.
   */
  readonly handoffMs?: number;
}

/**
 * The actor definition for one run of `agent`. Made by `agent.run`, which checks its arguments,
 * and by `shardRuns`.
 */
export function runActor(
  agent: Agent,
  runId: string,
  options: RunOptions,
  internals: RunInternals = {},
): ActorDef<RunMsg, PersistentState<RunState>> {
  const { input, reportTo, progressTo, limits } = options;
  const { closing, sharded, handoffMs } = internals;
  const tools = new Map(agent.tools.map((t) => [t.name, t]));
  const specs = toolSpecsOf(agent);
  const { context } = agent;

  /** Planted for a test: compacts with the step's tool round open, as soon as it's due. */
  const midRound = isPlanted(agent, 'compact-mid-round');
  const compactsMidRound = (state: RunState): boolean =>
    midRound &&
    context !== undefined &&
    state.phase === 'running' &&
    state.pending.kind === 'tools' &&
    transcriptDue(state.transcript, context.compactAt);

  /** Whether the run compacts before its next model call (decision 0031). */
  const compacts = (state: RunState): boolean =>
    (context !== undefined && compactionDue(state, context.compactAt)) || compactsMidRound(state);

  /** Whether the run is waiting on the compaction before `step`. */
  const awaitsCompaction = (state: RunState, step: number): boolean =>
    (awaitsModel(state, step) || (compactsMidRound(state) && step === state.step + 1)) &&
    compacts(state);

  /** Whether the run is waiting on `step`'s own model call, with no compaction before it. */
  const awaitsStepCall = (state: RunState, step: number): boolean =>
    awaitsModel(state, step) && !compacts(state);

  /**
   * Where the run's report and progress go: the refs it was spawned with, or on a cluster, its
   * watchers child, which passes them on to every live watch (decision 0021).
   */
  const listeners = (
    ctx: ActorContext<RunMsg>,
  ): {
    readonly reportTo: ActorRef<RunReport> | undefined;
    readonly progressTo: ActorRef<RunProgress> | undefined;
  } => {
    if (sharded === undefined) return { reportTo, progressTo };
    const w = ctx.child(WATCHERS) as ActorRef<WatchersMsg> | undefined;
    return { reportTo: w, progressTo: w };
  };

  /**
   * Whether this incarnation is being handed off (decision 0022). It isn't the journal's, so it
   * isn't in the state: it's what this incarnation was told. It's held here rather than in a
   * timer, since a timer that has fired is no longer active, and a result ahead of the bound's
   * message would then start the next step. A restart in the middle of a handoff keeps it, so the
   * restarted run starts nothing either, and stops.
   */
  let handingOff = false;

  /**
   * The tool calls this incarnation has started, by child name. A call's child tells its result
   * and stops, and the result waits in the mailbox until it's journaled. A call whose child has
   * gone is still pending until then, so the run would start it again whenever it acted in
   * between: as each of a step's other results was journaled, say. This is what says it has
   * started. It's the incarnation's, not the journal's: a recovered run starts with it empty, and
   * a call in flight at a crash is started again or reported interrupted, by whether it's
   * idempotent (decision 0003).
   */
  const startedCalls = new Set<string>();

  /** Whether any call or sub-run is in flight: any child but the watchers. */
  const inFlight = (ctx: ActorContext<RunMsg>): boolean => {
    const watching = ctx.child(WATCHERS);
    return ctx.children().some((child) => child !== watching);
  };

  /** Whether a run being handed off has nothing left in flight, so it can go. */
  const drained = (ctx: ActorContext<RunMsg>): boolean => handingOff && !inFlight(ctx);

  /**
   * Whether a run on a cluster has nothing left to do: new, finished and reported, or handed off
   * with nothing left in flight.
   */
  const canStop = (state: RunState, ctx: ActorContext<RunMsg>): boolean =>
    sharded !== undefined &&
    (state.phase === 'new' ||
      (state.phase === 'finished' && !ctx.timers.isActive(CLOSING)) ||
      drained(ctx));

  /**
   * Stops a run that has nothing left to do. On a cluster, its watchers pass on what's ahead of
   * this first, then stop, and the run stops when they have.
   */
  const stopOnceTold = (ctx: ActorContext<RunMsg>): void => {
    const watching = ctx.child(WATCHERS) as ActorRef<WatchersMsg> | undefined;
    if (watching === undefined) ctx.stop();
    else watching.tell({ type: 'close' });
  };

  const report = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    const to = listeners(ctx).reportTo;
    if (to === undefined) return;
    const message: RunReport = {
      type: 'runFinished',
      runId,
      // A finished state always has both. The fallbacks only satisfy the type.
      outcome: state.outcome ?? 'failed',
      text: state.text ?? '',
      usage: state.usage,
      treeUsage: state.treeUsage,
    };
    to.tell(message);
  };

  /**
   * Reports a finished run, and on a cluster, tells itself it's idle, so it stops once anything
   * already in its mailbox, such as a `status` sent while it recovered, has its answer.
   */
  const reported = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    report(state, ctx);
    if (sharded !== undefined) ctx.self.tell({ type: 'idle' });
  };

  // `tell` never throws, so a listener that's slow or stopped can't hold up or break the run.
  const progress = (message: RunProgress, ctx: ActorContext<RunMsg>): void => {
    listeners(ctx).progressTo?.tell(message);
  };

  /**
   * Starts whatever the state is waiting on that isn't already running, or reports a finished
   * run. It's safe to call after any event: a child that's still running is found by its name and
   * left alone. `resuming` is for the first call after a recovery, when a pending tool call was
   * started by an earlier incarnation and may or may not have run.
   */
  const act = (state: RunState, ctx: ActorContext<RunMsg>, resuming = false): void => {
    // Being handed off, a run starts nothing: its next node starts what's next, from the journal.
    // A run that has finished still closes its tree and reports.
    if (handingOff && state.phase !== 'finished') return;
    if (state.phase === 'finished') {
      closeTree(state, ctx);
      return;
    }
    const { pending } = state;
    if (pending.kind === 'model') {
      if (compacts(state)) startCompaction(state, ctx);
      else startModel(state, ctx);
    } else if (pending.kind === 'tools') {
      startTools(state, ctx, pending.callIds, resuming);
      if (compactsMidRound(state)) startCompaction(state, ctx);
    }
  };

  /** Closes a finished run's tree, and reports once it has closed. */
  const closeTree = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    // The deadline, and every approval's timeout: a decision can't matter any more.
    ctx.timers.cancelAll();
    // Whatever ended the run, nothing it started is wanted any more. Its sub-runs are cancelled,
    // so each journals its own end (decision 0008). They're spawned to be closed if they aren't
    // running, which happens when a finished run is spawned again.
    const reason = `The parent run finished: ${state.outcome ?? 'failed'}`;
    const closingRefs = subRunsOf(state).map((sub) => {
      const live = ctx.child(sub.childName) as ActorRef<RunMsg> | undefined;
      if (live !== undefined) live.tell({ type: 'cancel', reason });
      const child = live ?? spawnSubRun(state, ctx, sub, reason);
      ctx.watch(child);
      return child;
    });
    // Every other child but the watchers is a model or tool call. Stopping one aborts its
    // signal, and anything it reports afterwards is for a run that has finished, so it's ignored.
    const watching = ctx.child(WATCHERS);
    for (const child of ctx.children()) {
      if (!closingRefs.includes(child as ActorRef<RunMsg>) && child !== watching) {
        ctx.stop(child);
      }
    }
    // The run reports once every sub-run under it has closed, so a report means the whole tree
    // has ended. Stopping a sub-run any sooner would stop its own sub-runs before they could
    // journal theirs.
    if (closingRefs.length === 0) reported(state, ctx);
    else ctx.timers.startSingle(CLOSING, { type: 'closingTimedOut' }, CLOSE_TIMEOUT_MS);
  };

  /** Starts the next step's model call, unless it's running. */
  const startModel = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    const step = state.step + 1;
    const name = modelChildName(step);
    if (ctx.child(name) !== undefined) return;
    const request = requestOf(agent, specs, state.transcript);
    // The child tells the text itself, so streaming never waits behind the run's mailbox.
    const textTo = listeners(ctx).progressTo;
    const onText =
      textTo === undefined
        ? undefined
        : (text: string, attempt: number) => {
            textTo.tell({ type: 'text', runId, step, attempt, text });
          };
    const child = modelCall({
      model: agent.model,
      request,
      runId,
      step,
      replyTo: ctx.self,
      ...(onText === undefined ? {} : { onText }),
      checkApprovals: (response) => checkApprovals(tools, response),
    });
    // Every call of the steps before is journaled, so only this step's need remembering.
    startedCalls.clear();
    ctx.spawn(child, name, { supervision: STEP_BACKOFF });
  };

  /**
   * Starts the compaction before the next step, unless it's running: a model call in a supervised
   * child like any other, asked for a summary of the transcript (decision 0031).
   */
  const startCompaction = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    const step = state.step + 1;
    const name = compactionChildName(step);
    if (ctx.child(name) !== undefined) return;
    const child = modelCall({
      model: context?.summarizer ?? agent.model,
      request: compactionRequestOf(agent, specs, state.transcript),
      runId,
      step,
      replyTo: ctx.self,
      compacting: true,
      check: summaryProblem,
    });
    ctx.spawn(child, name, { supervision: STEP_BACKOFF });
    // So a UI can say why the run is quiet. Its summary's text isn't streamed: the summary is
    // shown once it's journaled.
    progress({ type: 'compacting', runId, step }, ctx);
  };

  /** Starts each of the step's pending calls that can start and isn't running. */
  const startTools = (
    state: RunState,
    ctx: ActorContext<RunMsg>,
    callIds: readonly string[],
    resuming: boolean,
  ): void => {
    const last = state.transcript.at(-1);
    const calls = last?.role === 'assistant' ? last.response.toolCalls : [];
    if (resuming && isPlanted(agent, 'forget-response')) {
      // Planted for a test: asks the model for the step whose response is already journaled.
      const asked = requestOf(agent, specs, state.transcript.slice(0, -1));
      const again = modelCall({
        model: agent.model,
        request: asked,
        runId,
        step: state.step,
        replyTo: ctx.self,
      });
      ctx.spawn(again, modelChildName(state.step), { supervision: STEP_BACKOFF });
    }
    calls.forEach((call, index) => {
      if (!callIds.includes(call.id)) return;
      // Waiting for a person: nothing starts until the decision is journaled (decision 0007).
      const forgot = resuming && isPlanted(agent, 'forget-approval');
      if (state.approvals[call.id]?.status === 'waiting' && !forgot) return;
      const t = tools.get(call.name);
      if (t !== undefined && isDelegation(t)) startDelegation(state, ctx, t, call, index);
      else startCall(state, ctx, t, call, index, resuming);
    });
  };

  /**
   * Starts a delegation's sub-run, unless it's running. A sub-run is started again on recovery,
   * never reported as interrupted: it has a journal of its own, so it resumes from it, or reports
   * at once if it had finished.
   */
  const startDelegation = (
    state: RunState,
    ctx: ActorContext<RunMsg>,
    t: Tool & { readonly delegatesTo: Agent },
    call: ToolCall,
    index: number,
  ): void => {
    const name = subRunChildName(state.step, call.id, index);
    if (ctx.child(name) !== undefined) return;
    const depthLeft = depthLeftOf(agent.budget, state.limits);
    const plan = planSubRun(t, call, runId, state.step, index, depthLeft);
    if (plan.kind === 'error') {
      ctx.self.tell({
        type: 'toolReturned',
        step: state.step,
        callId: call.id,
        result: { ok: false, error: plan.error },
      });
      return;
    }
    spawnSubRun(state, ctx, { ...plan, childName: name });
  };

  /** Starts a tool call, unless it's running or has started, or tells the run its result now. */
  const startCall = (
    state: RunState,
    ctx: ActorContext<RunMsg>,
    t: Tool | undefined,
    call: ToolCall,
    index: number,
    resuming: boolean,
  ): void => {
    const name = toolChildName(state.step, call.id, index);
    if (ctx.child(name) !== undefined || startedCalls.has(name)) return;
    // Nothing to run, so the result is known now. It goes through the mailbox like any other,
    // so it's journaled by the same command.
    const known = (error: string): void => {
      ctx.self.tell({
        type: 'toolReturned',
        step: state.step,
        callId: call.id,
        result: { ok: false, error },
      });
    };
    if (t === undefined) {
      known(unknownTool(call.name, [...tools.keys()]));
      return;
    }
    if (call.inputError !== undefined) {
      // The adapter couldn't read the input, so there's nothing to run the tool with. Worded
      // as a failed `parse` is, since to the model it's the same mistake.
      known(`Invalid input for ${t.name}: ${call.inputError}`);
      return;
    }
    if (resuming && !t.idempotent && !isPlanted(agent, 'retry-unsafe-tool')) {
      // It isn't safe to repeat, so it doesn't run again, and the model decides what to do
      // (decision 0003). Through the mailbox, since onSignal can't persist.
      ctx.self.tell({
        type: 'toolReturned',
        step: state.step,
        callId: call.id,
        result: { ok: false, error: INTERRUPTED, interrupted: true },
      });
      return;
    }
    const child = toolCall({
      tool: t,
      runId,
      step: state.step,
      callId: call.id,
      input: call.input,
      replyTo: ctx.self,
      ...(isPlanted(agent, 'key-per-attempt') ? { keyPerAttempt: true } : {}),
    });
    startedCalls.add(name);
    ctx.spawn(child, name, { supervision: STEP_BACKOFF });
  };

  /**
   * Persists `events`, then tells `progressTo` each one with the `seq` the journal gave it. Every
   * write goes through here, so each event is told exactly once, and only once it's written. The
   * seqs are counted from `ctx.lastSeq`, which is where the journal stood when this command began.
   */
  const persist = (ctx: Ctx, ...events: RunEvent[]): Effect<RunEvent, RunState> => {
    const from = ctx.lastSeq;
    return ctx.persist(...events).thenRun(() => {
      events.forEach((event, i) => {
        progress({ type: 'journaled', runId, seq: from + i + 1, event }, ctx);
      });
    });
  };

  /** Persists `events`, then starts what the new state is waiting on. */
  const persistThenAct = (ctx: Ctx, ...events: RunEvent[]): Effect<RunEvent, RunState> =>
    persist(ctx, ...events).thenRun((state) => {
      act(state, ctx);
    });

  const finished = (stop: Stop): RunEvent => ({ type: 'runFinished', ...stop });

  /**
   * The events that go with a response the run goes on from: a request for each call the
   * model-call child said needs approval, then an error result for each whose input failed
   * `parse`, about which nobody is asked.
   */
  const approvalEvents = (msg: ModelReplied): RunEvent[] => {
    const checks = msg.approvals ?? [];
    const calls = new Map(msg.response.toolCalls.map((c) => [c.id, c]));
    const requestedAt = agent.clock();
    const requests = checks.flatMap((check): RunEvent[] => {
      const call = calls.get(check.callId);
      if (call === undefined || !('ask' in check)) return [];
      const timeoutMs = tools.get(call.name)?.approvalTimeoutMs;
      return [
        {
          type: 'approvalRequested',
          runId,
          step: msg.step,
          callId: call.id,
          tool: call.name,
          input: call.input,
          requestedAt,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        },
      ];
    });
    const invalid = checks.flatMap((check) =>
      calls.has(check.callId) && 'invalid' in check
        ? [toolFinishedWith(msg.step, check.callId, check.invalid)]
        : [],
    );
    return [...requests, ...invalid];
  };

  /**
   * Starts the deadline timer for what's left of it, measured from the run's start on the agent's
   * clock, so it holds across restarts. Returns false if it has already passed, having told the
   * run so: onSignal can't persist, so finishing is a command like any other.
   */
  const armDeadline = (
    state: RunState,
    ctx: ActorContext<RunMsg>,
    from = state.startedAt,
  ): boolean => {
    const left = timeLeft(agent.budget, state.limits, from, agent.clock());
    if (left === undefined) return true;
    if (left === 0) {
      ctx.self.tell({ type: 'deadline' });
      return false;
    }
    ctx.timers.startSingle(DEADLINE, { type: 'deadline' }, left);
    return true;
  };

  /**
   * The sub-runs the state says are working for the run: the current step's pending delegations
   * that aren't waiting for a decision and can start. Derived as `act` starts them. Once the run
   * has finished, they're those of its unfinished calls, which it closes.
   */
  const subRunsOf = (state: RunState): LiveSubRun[] => {
    const { pending } = state;
    const callIds =
      state.phase === 'finished'
        ? state.unfinished
        : state.phase === 'running' && pending.kind === 'tools'
          ? pending.callIds
          : [];
    if (callIds.length === 0) return [];
    const last = state.transcript.at(-1);
    const calls = last?.role === 'assistant' ? last.response.toolCalls : [];
    const depthLeft = depthLeftOf(agent.budget, state.limits);
    return calls.flatMap((call, index) => {
      if (!callIds.includes(call.id)) return [];
      // Never started: it was waiting for a decision.
      if (state.approvals[call.id]?.status === 'waiting') return [];
      const t = tools.get(call.name);
      if (t === undefined || !isDelegation(t)) return [];
      const plan = planSubRun(t, call, runId, state.step, index, depthLeft);
      if (plan.kind !== 'start') return [];
      return [
        {
          agent: plan.agent,
          runId: plan.runId,
          task: plan.task,
          callId: call.id,
          childName: subRunChildName(state.step, call.id, index),
        },
      ];
    });
  };

  /**
   * Spawns a sub-run as a persistent child, with the limits the run hands down now. One spawned
   * with `closing` cancels itself with that reason, and starts nothing first.
   */
  const spawnSubRun = (
    state: RunState,
    ctx: ActorContext<RunMsg>,
    sub: {
      readonly agent: Agent;
      readonly runId: string;
      readonly task: string;
      readonly childName: string;
    },
    closing?: string,
  ): ActorRef<RunMsg> => {
    // On a cluster, the run's watchers hear the whole tree.
    const subProgressTo = listeners(ctx).progressTo;
    const subOptions: RunOptions = {
      input: sub.task,
      reportTo: ctx.self,
      ...(subProgressTo === undefined ? {} : { progressTo: subProgressTo }),
      limits: limitsFor(agent.budget, state),
    };
    // Everything here is derived from the journal and checked definitions, so `agent.run`'s
    // checks would pass. Called directly, since only the run itself may spawn one closing.
    const def = runActor(sub.agent, sub.runId, subOptions, {
      ...(closing === undefined ? {} : { closing }),
      // A sub-run is handed off with its root, so it drains with the same bound.
      ...(handoffMs === undefined ? {} : { handoffMs }),
    });
    return ctx.spawn(def, sub.childName, { supervision: RUN_BACKOFF });
  };

  /** The live child of the sub-run `target` is, or is under, if there's one. */
  const subRunFor = (state: RunState, ctx: Ctx, target: string): ActorRef<RunMsg> | undefined => {
    const sub = subRunsOf(state).find(
      (r) => target === r.runId || target.startsWith(`${r.runId}/`),
    );
    // The child of a sub-run's name is always that sub-run's actor, spawned by `act`.
    return sub === undefined
      ? undefined
      : (ctx.child(sub.childName) as ActorRef<RunMsg> | undefined);
  };

  /** Spawns a run on a cluster's watchers child, watched so the run hears when it closes. */
  const spawnWatchers = (ctx: ActorContext<RunMsg>): void => {
    ctx.watch(ctx.spawn(watchers(runId), WATCHERS));
  };

  /** Reports a finished run that was closing its sub-runs, once they've all closed or it gave up. */
  const closed = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    // Not active once the run has reported, so a late signal can't report twice.
    if (!ctx.timers.isActive(CLOSING)) return;
    ctx.timers.cancel(CLOSING);
    reported(state, ctx);
  };

  /**
   * Starts the timeout of every call waiting for approval, for what's left of it, measured from
   * its request on the agent's clock, so it holds across restarts. One already past fires at once.
   */
  const armApprovals = (state: RunState, ctx: ActorContext<RunMsg>): void => {
    for (const [callId, approval] of Object.entries(state.approvals)) {
      if (approval.status !== 'waiting' || approval.timeoutMs === undefined) continue;
      const left = Math.max(0, approval.requestedAt + approval.timeoutMs - agent.clock());
      ctx.timers.startSingle(
        approvalTimer(callId),
        { type: 'approvalTimedOut', step: state.step, callId },
        left,
      );
    }
  };

  /** The child working on `target` of `step`, if it hasn't terminated. */
  const childFor = (
    state: RunState,
    ctx: Ctx,
    step: number,
    target: StepTarget,
    compacting: boolean,
  ) => {
    if (compacting) return ctx.child(compactionChildName(step));
    if (target.kind === 'model') return ctx.child(modelChildName(step));
    const last = state.transcript.at(-1);
    const calls = last?.role === 'assistant' ? last.response.toolCalls : [];
    const index = calls.findIndex((c) => c.id === target.callId);
    return ctx.child(toolChildName(step, target.callId, index));
  };

  const started = (from: { readonly input: string; readonly limits?: RunLimits }): RunEvent => ({
    type: 'runStarted',
    agent: agent.name,
    model: agent.model.name,
    input: from.input,
    startedAt: agent.clock(),
    ...(from.limits === undefined ? {} : { limits: { ...from.limits } satisfies RunLimits }),
    agentHash: agentHash(agent),
    version: VERSION,
  });

  const onStatus: Handler<'status'> = (state, msg, ctx) => {
    // A finished run's are the ones it's still closing.
    const subRuns = subRunsOf(state)
      .filter((r) => state.phase !== 'finished' || ctx.child(r.childName) !== undefined)
      .map((r): SubRun => ({ agent: r.agent.name, runId: r.runId }));
    return ctx.reply(msg.replyTo, statusOf(state, runId, subRuns));
  };

  const onDecide: Handler<'decide'> = (state, msg, ctx) => {
    const reply = (r: DecideReply): void => {
      msg.replyTo?.tell(r);
    };
    if (msg.runId !== runId) {
      // For a run under this one: the sub-run whose id the target is, or starts. So a caller
      // only ever needs the root's ref.
      const child = subRunFor(state, ctx, msg.runId);
      if (child === undefined) reply({ ok: false, reason: 'unknownRun' });
      else child.tell(msg);
      return ctx.none();
    }
    // The first decision wins. Anything after it, or for a call never asked about, changes
    // nothing.
    if (!isWaiting(state, msg.callId)) {
      reply({ ok: false, reason: 'notWaiting' });
      return ctx.none();
    }
    const decided: RunEvent = {
      type: 'approvalDecided',
      step: state.step,
      callId: msg.callId,
      approved: msg.approved,
      by: msg.by,
      ...(msg.note === undefined ? {} : { note: msg.note }),
      decidedAt: agent.clock(),
    };
    // A denial is the call's result, in the same write, so the tool never runs.
    const events: RunEvent[] = msg.approved
      ? [decided]
      : [decided, toolFinishedWith(state.step, msg.callId, denied(msg.by, msg.note))];
    return persist(ctx, ...events).thenRun((next) => {
      ctx.timers.cancel(approvalTimer(msg.callId));
      reply({ ok: true });
      act(next, ctx);
    });
  };

  const onApprovalTimedOut: Handler<'approvalTimedOut'> = (state, msg, ctx) => {
    const approval = state.approvals[msg.callId];
    if (msg.step !== state.step || !isWaiting(state, msg.callId) || approval === undefined) {
      return ctx.none();
    }
    return persistThenAct(
      ctx,
      {
        type: 'approvalDecided',
        step: state.step,
        callId: msg.callId,
        approved: false,
        by: TIMEOUT_BY,
        decidedAt: agent.clock(),
        timedOut: true,
      },
      toolFinishedWith(state.step, msg.callId, timedOut(approval.timeoutMs ?? 0)),
    );
  };

  const onStart: Handler<'start'> = (state, msg, ctx) => {
    const reply = (r: StartReply): void => {
      msg.replyTo?.tell(r);
    };
    if (state.phase !== 'new' && isPlanted(agent, 'start-again')) {
      return persist(ctx, started(msg)).thenRun(() => {
        reply({ started: true });
      });
    }
    if (state.phase !== 'new') {
      // Starting again journals nothing, so a caller whose start or reply was lost can ask
      // again. Only a journal with `runStarted` has an input to compare: one cancelled before
      // it started has a transcript of nothing.
      const sameInput = state.transcript.length > 0 && state.input === msg.input;
      reply({ started: false, reason: 'alreadyStarted', sameInput });
      return ctx.none();
    }
    const problem = startProblem(msg);
    if (problem !== undefined) {
      // A caller on another node isn't checked by agent.run, and the journal must hold only
      // what a run can start from. Dropped, with no reply, as a message that fails a schema is.
      ctx.log.warn(`${ctx.persistenceId}: a start was dropped: ${problem}`, { runId });
      return ctx.none();
    }
    return persist(ctx, started(msg)).thenRun((next) => {
      ctx.timers.cancel(IDLE);
      reply({ started: true });
      if (armDeadline(next, ctx)) act(next, ctx);
    });
  };

  const onIdle: Handler<'idle'> = (state, _msg, ctx) => {
    // A finished run that has reported, or a new one nobody started. One that started since,
    // or is still closing its sub-runs, carries on.
    if (!canStop(state, ctx)) return ctx.none();
    // The watchers pass on what's ahead of this first, such as a report to a watch that woke
    // the run, then stop, and the run stops when they have.
    stopOnceTold(ctx);
    return ctx.none();
  };

  const onHandoff: Handler<'handoff'> = (state, _msg, ctx) => {
    // Told by Troupe when the run's shard is handed off, by a leave or a rebalance, and by a
    // run to its sub-runs (decision 0022). Told again by the run itself each time a child
    // stops, so it goes once nothing is left in flight.
    if (handoffMs === undefined) {
      ctx.log.warn(`${ctx.persistenceId}: a handoff was ignored: the run isn't on a cluster`, {
        runId,
      });
      return ctx.none();
    }
    if (isPlanted(agent, 'drop-on-handoff')) {
      ctx.stop();
      return ctx.none();
    }
    if (!handingOff) startHandoff(state, ctx, handoffMs);
    if (drained(ctx)) {
      ctx.timers.cancel(HANDOFF);
      stopOnceTold(ctx);
    }
    return ctx.none();
  };

  /** Begins a handoff: starts its bound, and watches every call and sub-run in flight drain. */
  const startHandoff = (state: RunState, ctx: Ctx, bound: number): void => {
    handingOff = true;
    ctx.timers.startSingle(HANDOFF, { type: 'handoffTimedOut' }, bound);
    // Each call in flight is watched, so the run hears when it stops. A call's result is
    // told before its child stops, so it's ahead of the check its stop sends.
    const watching = ctx.child(WATCHERS);
    for (const child of ctx.children()) {
      if (child !== watching) ctx.watch(child);
    }
    // Sub-runs drain the same way, so the deepest go first. A finished run's are closing,
    // and only journal their cancel.
    if (state.phase === 'running') {
      for (const sub of subRunsOf(state)) {
        (ctx.child(sub.childName) as ActorRef<RunMsg> | undefined)?.tell({ type: 'handoff' });
      }
    }
  };

  const onHandoffTimedOut: Handler<'handoffTimedOut'> = (_state, _msg, ctx) => {
    if (!handingOff) return ctx.none();
    // Stopping the run stops its calls, which abort their signals. Nothing they'd tell is
    // journaled, so the next node treats them as it treats calls a kill cut off (decision 0003).
    ctx.log.warn(
      `${ctx.persistenceId}: a handoff's ${String(handoffMs)} ms passed with calls in flight, which are stopped`,
      { runId },
    );
    ctx.stop();
    return ctx.none();
  };

  const onWatch: Handler<'watch'> = (_state, msg, ctx) => {
    // A run spawned on one system has its listeners from its spawn.
    if (sharded === undefined) {
      ctx.log.warn(`${ctx.persistenceId}: a watch was ignored: the run isn't on a cluster`, {
        runId,
      });
      return ctx.none();
    }
    (ctx.child(WATCHERS) as ActorRef<WatchersMsg> | undefined)?.tell(msg);
    return ctx.none();
  };

  const onCancel: Handler<'cancel'> = (state, msg, ctx) => {
    const reply = (r: CancelReply): void => {
      msg.replyTo?.tell(r);
    };
    if (msg.runId !== undefined && msg.runId !== runId) {
      // For a run under this one, forwarded as `decide` is, and it replies. Its parent hears
      // how it ended as the delegation's result, and carries on.
      const child = subRunFor(state, ctx, msg.runId);
      if (child === undefined) reply({ ok: false, reason: 'unknownRun' });
      else child.tell(msg);
      return ctx.none();
    }
    if (state.phase === 'finished') {
      reply({ ok: false, reason: 'finished' });
      return ctx.none();
    }
    const cancelled = finished({ outcome: 'cancelled', text: `Cancelled: ${msg.reason}` });
    const replied = (effect: Effect<RunEvent, RunState>) =>
      effect.thenRun(() => {
        reply({ ok: true });
      });
    if (state.phase === 'new') {
      ctx.timers.cancel(IDLE);
      // A run given its input still starts, so its journal says what was cancelled, but it
      // never calls the model: both facts are one write. One waiting for a caller's `start`
      // has no input to journal, so it finishes unstarted, and can't begin later.
      if (input === undefined) return replied(persistThenAct(ctx, cancelled));
      return replied(
        persistThenAct(
          ctx,
          started({ input, ...(limits === undefined ? {} : { limits }) }),
          cancelled,
        ),
      );
    }
    return replied(persistThenAct(ctx, cancelled));
  };

  const onClosingTimedOut: Handler<'closingTimedOut'> = (state, _msg, ctx) => {
    // Some sub-run hasn't closed in time. It's stopped, and closed the next time this run is
    // spawned, since its call is still among the unfinished.
    for (const sub of subRunsOf(state)) {
      const child = ctx.child(sub.childName);
      if (child !== undefined) ctx.stop(child);
    }
    // The timer has fired, so it's no longer active: report directly.
    if (state.phase === 'finished') reported(state, ctx);
    return ctx.none();
  };

  const onDeadline: Handler<'deadline'> = (state, _msg, ctx) => {
    if (
      state.phase !== 'running' ||
      deadlineOf(agent.budget, state.limits, state.startedAt) === undefined
    ) {
      return ctx.none();
    }
    return persistThenAct(
      ctx,
      finished(deadlinePassed(agent.budget, state.limits, state.startedAt)),
    );
  };

  const onModelReplied: Handler<'modelReplied'> = (state, msg, ctx) => {
    if (msg.compacting === true) return onCompacted(state, msg, ctx);
    if (!awaitsStepCall(state, msg.step)) return ctx.none();
    const { response } = msg;
    const responded: RunEvent = { type: 'modelResponded', step: msg.step, response };
    const { treeUsage } = onEvent(state, responded);
    const stop = afterResponse(agent.budget, state.limits, msg.step, treeUsage, response);
    // A budget that runs out ends the run instead of the tools it asked for, in the same write.
    if (stop !== undefined) return persistThenAct(ctx, responded, finished(stop));
    if (continues(response)) {
      // What the child found about approvals is journaled with the response, so the wait,
      // and a function's answer, survive any restart (decision 0007).
      const checked = approvalEvents(msg);
      return persist(ctx, responded, ...checked).thenRun((next) => {
        armApprovals(next, ctx);
        act(next, ctx);
      });
    }
    // A response that asks for nothing ends the run, in the same write.
    return persistThenAct(ctx, responded, {
      type: 'runFinished',
      outcome: outcomeOf(response.stop),
      text: finalText(response),
    });
  };

  /** The compaction's summary: journaled, and the run carries on from it (decision 0031). */
  const onCompacted = (
    state: RunState,
    msg: ModelReplied,
    ctx: Ctx,
  ): Effect<RunEvent, RunState> => {
    if (!awaitsCompaction(state, msg.step)) return ctx.none();
    const { response } = msg;
    const compacted: RunEvent = {
      type: 'transcriptCompacted',
      step: msg.step,
      summary: response.text,
      response,
      replaced: state.transcript.length,
    };
    // Its tokens count like any call's, and running out ends the run in the same write.
    const stop = tokensRunOut(agent.budget, state.limits, onEvent(state, compacted).treeUsage);
    return stop === undefined
      ? persistThenAct(ctx, compacted)
      : persistThenAct(ctx, compacted, finished(stop));
  };

  const onModelFailed: Handler<'modelFailed'> = (state, msg, ctx) => {
    if (msg.compacting === true) {
      if (!awaitsCompaction(state, msg.step)) return ctx.none();
      return persistThenAct(
        ctx,
        finished({
          outcome: 'failed',
          text: `${compactionBefore(msg.step)} failed: ${msg.error.message}`,
        }),
      );
    }
    if (!awaitsStepCall(state, msg.step)) return ctx.none();
    // A model's failure ends the run, since nothing else can answer for it.
    return persistThenAct(ctx, {
      type: 'runFinished',
      outcome: 'failed',
      text: `The model call failed: ${msg.error.message}`,
    });
  };

  const onToolReturned: Handler<'toolReturned'> = (state, msg, ctx) => {
    if (!awaitsTool(state, msg.step, msg.callId)) return ctx.none();
    return persistThenAct(ctx, {
      type: 'toolFinished',
      step: msg.step,
      callId: msg.callId,
      result: msg.result,
    });
  };

  const onRunFinished: Handler<'runFinished'> = (state, msg, ctx) => {
    // A sub-run's report. Its id says which delegation it answers, since both are derived
    // from the journal. A report for a call the run isn't waiting on changes nothing.
    const call = subRunsOf(state).find((r) => r.runId === msg.runId);
    if (call === undefined) return ctx.none();
    if (state.phase === 'finished') {
      // One the run is closing. Its tree's usage is journaled, so the run's own counts what the
      // tree spent before it was cancelled (decision 0028). It reports once its own tree has
      // closed, so it can be stopped once that's written, and the run hears when it has
      // terminated.
      const closedSub: RunEvent = {
        type: 'subRunClosed',
        callId: call.callId,
        runId: msg.runId,
        usage: msg.treeUsage,
      };
      return persist(ctx, closedSub).thenRun(() => {
        const child = ctx.child(call.childName);
        if (child !== undefined) ctx.stop(child);
      });
    }
    const done: RunEvent = {
      type: 'toolFinished',
      step: state.step,
      callId: call.callId,
      result: delegationResult(msg),
      usage: msg.treeUsage,
    };
    // Delegation isn't a way around the budget: the tree's usage is checked once it's in, and
    // running out ends the run in the same write.
    const stop = tokensRunOut(agent.budget, state.limits, onEvent(state, done).treeUsage);
    const events = stop === undefined ? [done] : [done, finished(stop)];
    return persist(ctx, ...events).thenRun((next) => {
      // Its report is in, so its actor's work is done. Stopped before the next state acts,
      // as a given-up tool call is.
      const child = ctx.child(call.childName);
      if (child !== undefined) ctx.stop(child);
      act(next, ctx);
    });
  };

  const onAttemptFailed: Handler<'attemptFailed'> = (state, msg, ctx) => {
    const { target } = msg;
    const compacting = msg.compacting === true;
    const current = compacting
      ? awaitsCompaction(state, msg.step)
      : target.kind === 'model'
        ? awaitsStepCall(state, msg.step)
        : awaitsTool(state, msg.step, target.callId);
    if (!current) return ctx.none();
    // Journaled so the count survives a crash, and counted from the journal for the same reason.
    const failed: RunEvent = {
      type: 'attemptFailed',
      step: msg.step,
      target,
      error: msg.error,
      failedAt: agent.clock(),
      ...(compacting ? { compacting: true } : {}),
    };
    const key = compacting ? compactionKey(msg.step) : attemptKey(msg.step, target);
    const count = (state.attempts[key] ?? 0) + 1;
    if (!attemptsRunOut(agent.budget, count)) return persist(ctx, failed);
    // Giving up is in the same write as the last attempt, so the journal never holds a count
    // that has run out with nothing to say what came of it.
    const tries = `failed ${String(count)} times. The last error: ${msg.error.message}`;
    const givenUp: RunEvent = compacting
      ? finished({ outcome: 'failed', text: `${compactionBefore(msg.step)} ${tries}` })
      : target.kind === 'model'
        ? finished({ outcome: 'failed', text: `The model call ${tries}` })
        : {
            type: 'toolFinished',
            step: msg.step,
            callId: target.callId,
            result: { ok: false, error: `The tool call ${tries}` },
          };
    // The child is waiting out its backoff, to try again. It's stopped before the next state
    // acts, so a finished tool call can't be confused with one still running.
    const child = childFor(state, ctx, msg.step, target, compacting);
    return persist(ctx, failed, givenUp).thenRun((next) => {
      if (child !== undefined) ctx.stop(child);
      act(next, ctx);
    });
  };

  /** What the run does with each message it takes, by its type. */
  const handlers: Handlers = {
    status: onStatus,
    decide: onDecide,
    approvalTimedOut: onApprovalTimedOut,
    start: onStart,
    idle: onIdle,
    handoff: onHandoff,
    handoffTimedOut: onHandoffTimedOut,
    watch: onWatch,
    cancel: onCancel,
    closingTimedOut: onClosingTimedOut,
    deadline: onDeadline,
    modelReplied: onModelReplied,
    modelFailed: onModelFailed,
    toolReturned: onToolReturned,
    runFinished: onRunFinished,
    attemptFailed: onAttemptFailed,
  };

  const onCommand = (state: RunState, msg: RunMsg, ctx: Ctx): Effect<RunEvent, RunState> => {
    // TypeScript can't tie an index into the table to the message's own type, so the handler is
    // read as one for any message. The table's type makes each handler the one for its type.
    const handle = handlers[msg.type] as Handler<RunMsg['type']>;
    return handle(state, msg, ctx);
  };

  /**
   * Hears that a child it watches has stopped: its watchers, a call while it's handed off, or a
   * sub-run it's closing.
   */
  const onTerminated = (state: RunState, path: string, ctx: Ctx): void => {
    if (sharded !== undefined && isWatchers(path)) {
      // Closed by `idle`: the run has nothing left to do, so it stops too. Otherwise they
      // failed, and the run gets new ones, which every caller's next renewal finds.
      if (canStop(state, ctx)) ctx.stop();
      else spawnWatchers(ctx);
      return;
    }
    // Being handed off, every call in flight is watched, and each one that stops lets the run
    // check whether it can go. Through the mailbox, so a result the child told before it
    // stopped is journaled first.
    if (handingOff) ctx.self.tell({ type: 'handoff' });
    // Otherwise, only sub-runs being closed are watched, and the watchers. The last sub-run
    // to go lets the run report.
    if (state.phase !== 'finished') return;
    const open = subRunsOf(state).some((r) => ctx.child(r.childName) !== undefined);
    if (!open) closed(state, ctx);
  };

  /** Starts a new incarnation from what its journal says, which a recovery at `seq` has folded. */
  const onRecovered = (state: RunState, seq: number, ctx: Ctx): void => {
    // A new incarnation: its children are gone, and what it starts again is the journal's call.
    startedCalls.clear();
    // Restarted in the middle of a handoff: nothing is in flight, so it goes.
    if (handingOff) {
      ctx.self.tell({ type: 'handoff' });
      return;
    }
    // On a cluster, the watchers come first, so they hear everything the incarnation tells.
    if (sharded !== undefined && ctx.child(WATCHERS) === undefined) spawnWatchers(ctx);
    // First, on every spawn, so a listener knows which events it will hear and which are in the
    // journal already. A new run has recovered nothing, at seq 0.
    progress({ type: 'resumed', runId, seq }, ctx);
    if (closing !== undefined && state.phase !== 'finished') {
      // Spawned only to be closed: nothing starts, so no call is made again just to be stopped.
      // A run that hadn't started still journals its start, as any cancelled run does.
      ctx.self.tell({ type: 'cancel', reason: closing });
      return;
    }
    if (state.phase === 'new') {
      awaitStart(ctx);
      return;
    }
    // The journal's input is the run's. The caller's is only for a run that hasn't started.
    if (input !== undefined && state.input !== input) {
      ctx.log.warn(`${ctx.persistenceId}: resumed with a different input, which is ignored`, {
        runId,
      });
    }
    // A deadline that has passed while the run was down finishes it before anything starts.
    // Planted for a test, the deadline is measured from this incarnation's start instead.
    const from = isPlanted(agent, 'ignore-deadline') ? agent.clock() : state.startedAt;
    if (state.phase === 'running' && !armDeadline(state, ctx, from)) return;
    // Calls still waiting go on waiting, for what's left of their timeouts. Nothing starts for
    // them, and the model isn't asked again.
    if (state.phase === 'running') armApprovals(state, ctx);
    // The same derivation as after any event. A finished run reports, and starts nothing.
    act(state, ctx, true);
  };

  /**
   * Starts a new run. onSignal can't persist, so starting is a command the run sends itself.
   * Anything sent during recovery is ahead of it in the mailbox, and sees the phase as `new`. A
   * run with no input waits for someone's `start`, and on a cluster, only for so long.
   */
  const awaitStart = (ctx: Ctx): void => {
    if (input !== undefined) {
      ctx.self.tell({ type: 'start', input, ...(limits === undefined ? {} : { limits }) });
    } else if (sharded !== undefined) {
      ctx.timers.startSingle(IDLE, { type: 'idle' }, sharded.idleMs);
    }
  };

  return persistentActor<RunMsg, RunEvent, RunState>({
    id: agent.persistenceId(runId),
    persistence: agent.persistence,
    initial: initialState,
    onCommand,
    onEvent,
    // An inbox follows every run's approvals with one projection on this tag.
    // A tally of every run's outcome follows the run tag.
    tags: (event) =>
      event.type === 'approvalRequested' || event.type === 'approvalDecided'
        ? [APPROVAL_TAG]
        : event.type === 'runStarted' || event.type === 'runFinished'
          ? [RUN_TAG]
          : [],
    onSignal(state, signal, ctx) {
      if (signal.type === 'terminated') onTerminated(state, signal.ref.path, ctx);
      else if (signal.type === 'recoveryCompleted') onRecovered(state, signal.seq, ctx);
    },
    ...(agent.persistence.snapshots === undefined ? {} : { snapshots: SNAPSHOTS }),
  });
}

/** What's wrong with a `start`, which may come from a caller on another node, or nothing. */
function startProblem(msg: Start): string | undefined {
  // The message's type can't stop a caller elsewhere, whose message was decoded from JSON.
  const raw: unknown = msg;
  const { input, limits } = raw as { input?: unknown; limits?: unknown };
  if (typeof input !== 'string') return 'input must be a string';
  try {
    if (limits !== undefined) checkLimits(limits, 'start');
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
}

/** Whether `path` is a run's watchers child. */
function isWatchers(path: string): boolean {
  return path.endsWith(`/${WATCHERS}`);
}

/** A call's error result, as an event. */
function toolFinishedWith(step: number, callId: string, error: string): RunEvent {
  return { type: 'toolFinished', step, callId, result: { ok: false, error } };
}

/** How a compaction's failure begins, naming the step it came before. */
function compactionBefore(step: number): string {
  return `The compaction before step ${String(step)}`;
}

/** Whether the run is waiting on the model call for `step`. */
function awaitsModel(state: RunState, step: number): boolean {
  return state.phase === 'running' && state.pending.kind === 'model' && step === state.step + 1;
}

/** Whether the run is waiting on tool call `callId` of `step`. */
function awaitsTool(state: RunState, step: number, callId: string): boolean {
  const { pending } = state;
  return (
    state.phase === 'running' &&
    pending.kind === 'tools' &&
    step === state.step &&
    pending.callIds.includes(callId)
  );
}

/** What the model is told when it calls a tool the agent doesn't have. */
export function unknownTool(name: string, names: readonly string[]): string {
  const known =
    names.length === 0 ? 'This agent has no tools.' : `The tools are: ${names.join(', ')}.`;
  return `There is no tool named "${name}". ${known}`;
}
