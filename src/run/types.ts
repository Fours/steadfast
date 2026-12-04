// The run's protocol, events and state (the spec's "The run's protocol" and "Events and state").
// Events are facts about the outside world, and the state is their fold. Every field is a JSON
// value, since Troupe journals events and snapshots state.

import type { ActorRef } from '@kylewillett/troupe';
import type { JsonValue } from '../json.js';
import type { ModelResponse, ToolResult, Turn, Usage } from '../model.js';
import type { AttemptFailed, StepError, StepTarget, ToolReturned } from '../steps/messages.js';

export type { StepError, StepTarget } from '../steps/messages.js';

/**
 * How a run ended. Closed: unlike the run's other unions, a new outcome waits for a major version,
 * so a `switch` that covers every one has covered every way a run can end (decision 0028).
 */
export type Outcome =
  | 'completed'
  | 'refused'
  | 'maxOutputTokens'
  | 'stepsExceeded'
  | 'tokensExceeded'
  | 'deadlineExceeded'
  | 'cancelled'
  | 'failed';

/**
 * Limits a run starts with from whoever started it, on top of its agent's budget. A sub-run gets
 * them from its parent, so it can't outlive or outspend it. Journaled in `runStarted`, so a restart
 * keeps them.
 */
export interface RunLimits {
  /**
   * Wall-clock ms, on the agent's clock. The run's deadline is the earlier of this and its own.
   * Agents in one tree should share a clock, since a parent's deadline is read on its sub-agent's.
   */
  readonly deadlineAt?: number;
  /** Tokens for the whole tree under this run. The run's budget is the smaller of this and its own. */
  readonly maxTokens?: number;
  /** How many more levels of sub-runs may start under this one. Default: the agent's maxDepth. */
  readonly depthLeft?: number;
}

/** What the run is waiting on, derived from its events and never journaled on its own. */
export type Pending =
  | { readonly kind: 'model' }
  | { readonly kind: 'tools'; readonly callIds: readonly string[] }
  | { readonly kind: 'none' };

/**
 * The run's journal: facts it learned, never what it meant to do (decision 0001). A minor version
 * can add types of event, and optional fields to one, so a `switch` over `type` needs a
 * `default`. Every 1.x folds the journals of the 1.x releases before it, and refuses an event
 * from a later one it doesn't know (decisions 0027 and 0028).
 */
export type RunEvent =
  | {
      readonly type: 'runStarted';
      readonly agent: string;
      readonly model: string;
      readonly input: string;
      /** Wall-clock ms from the agent's clock, so a deadline means something after a restart. */
      readonly startedAt: number;
      /** The limits the run was started with. Missing when there were none. */
      readonly limits?: RunLimits;
      /**
       * A fingerprint of what the run's model calls are built from: the model's name, the system
       * prompt and the tools the model is told about (decision 0015). Missing in a journal from
       * before 0.2.0.
       */
      readonly agentHash?: string;
      /**
       * The Steadfast version that started the run, so a reader can say which version wrote the
       * journal (decision 0027). Missing in a journal from before 1.0.
       */
      readonly version?: string;
    }
  | { readonly type: 'modelResponded'; readonly step: number; readonly response: ModelResponse }
  | {
      readonly type: 'toolFinished';
      readonly step: number;
      readonly callId: string;
      readonly result: ToolResult;
      /** A delegation's: everything its sub-run's tree used. */
      readonly usage?: Usage;
    }
  | {
      readonly type: 'attemptFailed';
      readonly step: number;
      readonly target: StepTarget;
      readonly error: StepError;
      /**
       * Wall-clock ms from the agent's clock, when the run heard of the failure, so a recording keeps
       * how long a failed attempt took. Missing in a journal from before 0.2.0.
       */
      readonly failedAt?: number;
      /**
       * Set when the attempt was the compaction before `step`, not that step's model call. Its
       * target is then `model`, and it's counted apart from the step's own attempts (decision
       * 0031).
       */
      readonly compacting?: true;
    }
  /**
   * A call needs a person's approval, journaled with the response that made it, so the wait
   * survives any restart (decision 0007). Tagged `steadfast.approval`.
   */
  | {
      readonly type: 'approvalRequested';
      /** The run it's in, so an inbox built on the tag can send `decide` to it. */
      readonly runId: string;
      readonly step: number;
      readonly callId: string;
      readonly tool: string;
      /** The model's input, as it came. */
      readonly input: JsonValue;
      /** Wall-clock ms from the agent's clock, which a timeout is measured from. */
      readonly requestedAt: number;
      readonly timeoutMs?: number;
    }
  /** What became of a request: a person's decision, or a timeout. Tagged `steadfast.approval`. */
  | {
      readonly type: 'approvalDecided';
      readonly step: number;
      readonly callId: string;
      readonly approved: boolean;
      /** Who decided, as the caller said. `timeout` when nobody did in time. */
      readonly by: string;
      readonly note?: string;
      /** Wall-clock ms from the agent's clock. */
      readonly decidedAt: number;
      readonly timedOut?: true;
    }
  | { readonly type: 'runFinished'; readonly outcome: Outcome; readonly text: string }
  /**
   * The run compacted its transcript before `step` (decision 0031). From here on the transcript is
   * one user turn, the run's input then `summary`, and nothing before it is sent again. Journaled
   * by an agent with `context` only.
   */
  | {
      readonly type: 'transcriptCompacted';
      /** The step the run was about to take, which the summary comes before. */
      readonly step: number;
      /** The summary's text: the response's text, as it came. */
      readonly summary: string;
      /** The summarizing call's response, verbatim, as every response is (decision 0010). */
      readonly response: ModelResponse;
      /** How many turns of the transcript the summary replaces. */
      readonly replaced: number;
    }
  /**
   * A sub-run the run was closing when it finished has reported, with everything its tree used,
   * so the run's `treeUsage` counts what a cancelled tree spent (decision 0028). Journaled after
   * `runFinished`, one for each sub-run that reports before the closing timeout. Missing in a
   * journal from before 1.0.
   */
  | {
      readonly type: 'subRunClosed';
      /** The delegation the sub-run answered. */
      readonly callId: string;
      /** The sub-run's id. */
      readonly runId: string;
      /** Everything the sub-run's tree used. */
      readonly usage: Usage;
    };

/** Where one of the current step's calls stands with its approval. */
export interface Approval {
  /** Waiting for a decision, or decided. A call nobody decided on in time is `denied`. */
  readonly status: 'waiting' | 'approved' | 'denied';
  /** When the run asked, in ms on the agent's clock. */
  readonly requestedAt: number;
  /** How long the call may wait, from `requestedAt`. Missing when it waits for good. */
  readonly timeoutMs?: number;
}

/** A call waiting for a person's decision, as `status` reports it. */
export interface PendingApproval {
  /** The run the call is in: give it to `decide`. */
  readonly runId: string;
  /** The step the call is in. */
  readonly step: number;
  /** The call's id: give it to `decide`. */
  readonly callId: string;
  /** The name of the tool the model called. */
  readonly tool: string;
  /** The input the model gave it. */
  readonly input: JsonValue;
  /** When the run asked, in ms on the agent's clock. */
  readonly requestedAt: number;
  /** How long the call may wait, from `requestedAt`. Missing when it waits for good. */
  readonly timeoutMs?: number;
}

/** A sub-run: its agent's name and its run id. */
export interface SubRun {
  /** The sub-agent's name. */
  readonly agent: string;
  /** The sub-run's id. */
  readonly runId: string;
}

/**
 * What `decide` replies with. A minor version can add reasons, so a `switch` over `reason` needs
 * a `default` (decision 0028).
 */
export type DecideReply =
  | { readonly ok: true }
  /**
   * `notWaiting`: the call isn't waiting for a decision, because it was decided already, timed
   * out, finished with its run, or was never asked about. `unknownRun`: no live run in this tree
   * has the id.
   */
  | { readonly ok: false; readonly reason: 'notWaiting' | 'unknownRun' };

/** A run's state: the fold of its events. */
export interface RunState {
  /** `new` before `runStarted`, `running` until `runFinished`, then `finished`. */
  readonly phase: 'new' | 'running' | 'finished';
  /** The run's input, as it started. */
  readonly input: string;
  /** When the run started, in ms on the agent's clock. */
  readonly startedAt: number;
  /**
   * The Steadfast version that started the run, from `runStarted`. Missing in a journal from
   * before 1.0.
   */
  readonly version?: string;
  /** What the model sees: the input, each response, and each batch of tool results. */
  readonly transcript: readonly Turn[];
  /** The limits the run started with: `{}` for none. */
  readonly limits: RunLimits;
  /** Model calls answered so far. */
  readonly step: number;
  /** What the run's own model calls used. */
  readonly usage: Usage;
  /** What the run and every finished sub-run under it used. `maxTokens` is checked against it. */
  readonly treeUsage: Usage;
  /** What the run is waiting on. */
  readonly pending: Pending;
  /**
   * The current step's tool results so far, in the order they finished. Once the last one is in,
   * they join the transcript as one turn, in call order, and this empties.
   */
  readonly stepResults: readonly { readonly callId: string; readonly result: ToolResult }[];
  /** The current step's approvals, by call id. Empty when nothing in the step needed one. */
  readonly approvals: Readonly<Record<string, Approval>>;
  /**
   * Failed attempts so far, keyed by `<step>:model`, `<step>:tool:<callId>`, or
   * `<step>:compaction` for the compaction before a step.
   */
  readonly attempts: Readonly<Record<string, number>>;
  /**
   * How many times the run has compacted its transcript. Missing until it has, so a run that never
   * compacts has the state 1.0's did.
   */
  readonly compactions?: number;
  /**
   * The calls the run was still waiting on when it finished. A finished run closes the sub-run of
   * each delegation among them whenever it's spawned, so none is left open (decision 0008).
   */
  readonly unfinished: readonly string[];
  /** How the run finished. Missing until it has. */
  readonly outcome?: Outcome;
  /** The run's final text, or why it stopped. Missing until it has finished. */
  readonly text?: string;
}

/** What `status` replies with. */
export interface RunStatus {
  /** Where the run is: `new`, `running` or `finished`. */
  readonly phase: RunState['phase'];
  /** Model calls answered so far. */
  readonly step: number;
  /** What the run's own model calls used. */
  readonly usage: Usage;
  /** What the run and every finished sub-run under it used. */
  readonly treeUsage: Usage;
  /** What the run is waiting on. */
  readonly pending: Pending;
  /** The run's own calls waiting for a decision. A sub-run's are in its own status. */
  readonly approvals: readonly PendingApproval[];
  /** The sub-runs working for the run now, or, once it has finished, those it's still closing. */
  readonly subRuns: readonly SubRun[];
  /** How the run finished. Missing until it has. */
  readonly outcome?: Outcome;
}

/** What a finished run tells its `reportTo`, once per incarnation. */
export interface RunReport {
  /** Always `runFinished`, so a listener can tell a report from its other messages. */
  readonly type: 'runFinished';
  /** The run that finished. */
  readonly runId: string;
  /** How it finished. */
  readonly outcome: Outcome;
  /** Its final text, or why it stopped. */
  readonly text: string;
  /** What the run's own model calls used. */
  readonly usage: Usage;
  /** What the run and every sub-run under it used. */
  readonly treeUsage: Usage;
}

/**
 * What a run tells its `progressTo` as it goes (decision 0009). Every message names the run it's
 * from, since a tree's runs will share one ref. A minor version can add types, and optional fields
 * to one, so a `switch` over `type` needs a `default` (decision 0028).
 */
export type RunProgress =
  /**
   * An event, after it's written, with the `seq` the journal gave it. Each one is told once, in
   * journal order, so a gap in a run's `seq`s means a message was lost, and `readRun` fills it.
   */
  | {
      readonly type: 'journaled';
      readonly runId: string;
      readonly seq: number;
      readonly event: RunEvent;
    }
  /**
   * Model text as it's generated, for a preview. Never journaled or replayed: the response's text
   * is journaled when it's whole. `attempt` starts at 1 and goes up when the call is tried again,
   * so a listener can clear what a failed attempt showed.
   */
  | {
      readonly type: 'text';
      readonly runId: string;
      readonly step: number;
      readonly attempt: number;
      readonly text: string;
    }
  /**
   * The run has been spawned and has recovered its journal up to `seq`, 0 for a new run. Told
   * first, on every spawn, so a listener knows where it joins. Events up to `seq` come from
   * `readRun`.
   */
  | { readonly type: 'resumed'; readonly runId: string; readonly seq: number }
  /**
   * The run has started compacting its transcript before `step`, so it's quiet until the summary
   * is journaled as `transcriptCompacted` (decision 0031). Told when the summarizing call starts,
   * and again if the run resumes before it's journaled.
   */
  | { readonly type: 'compacting'; readonly runId: string; readonly step: number };

/**
 * What the model-call child found about one of the response's calls that may need approval: that
 * a person must be asked, or that its input failed the tool's `parse`, so it's an error result
 * and nobody is asked. A call it says nothing about starts at once.
 */
export type ApprovalCheckResult =
  | { readonly callId: string; readonly ask: true }
  | { readonly callId: string; readonly invalid: string };

/** The model's answer for a step, from the model-call child. */
export interface ModelReplied {
  /** Internal: a model-call child tells its run this when the model has answered. */
  readonly type: 'modelReplied';
  /** The step the call was for. */
  readonly step: number;
  /** The model's response, as the adapter read it. */
  readonly response: ModelResponse;
  /** What the child found about calls that may need approval. Missing when none might. */
  readonly approvals?: readonly ApprovalCheckResult[];
  /** Set when the call was the compaction before `step`, so the response is its summary. */
  readonly compacting?: true;
}

/** The model call failed in a way that trying again won't fix. */
export interface ModelFailed {
  /** Internal: a model-call child tells its run this when the call can't succeed. */
  readonly type: 'modelFailed';
  /** The step the call was for. */
  readonly step: number;
  /** Why it failed. */
  readonly error: StepError;
  /** Set when the call was the compaction before `step`. */
  readonly compacting?: true;
}

/** What a model-call child tells its parent. */
export type ModelCallReport = ModelReplied | ModelFailed | AttemptFailed;

/**
 * The run's messages. `status`, `cancel`, `decide`, `start` and `watch` are for callers. The rest
 * are internal, sent by the run itself, its children and its timers, and exported so the type is
 * complete. Each message from a
 * child carries its step, or a sub-run's id, and the run ignores one for a call it isn't waiting on.
 * A minor version can add types, and optional fields to the ones for callers. The internal ones
 * can change in any version, since only the run and its children send them (decision 0028).
 */
export type RunMsg =
  | { readonly type: 'status'; readonly replyTo: ActorRef<RunStatus> }
  /**
   * Finishes the run with `cancelled`. Its calls are stopped, and every sub-run under it is
   * cancelled and journals that too (decision 0008). A finished run ignores it. With a `runId`
   * other than the run's own, it's forwarded to the sub-run that id is in, as `decide` is, and an
   * id with no live run under it changes nothing.
   */
  | {
      readonly type: 'cancel';
      readonly reason: string;
      readonly runId?: string;
      /** Told what came of it, once it's journaled, by the run it's for. */
      readonly replyTo?: ActorRef<CancelReply>;
    }
  /**
   * A person's decision on a call waiting for approval. Send it to the root: a run forwards it to
   * the sub-run `runId` is in. The first decision wins (decision 0007).
   */
  | {
      readonly type: 'decide';
      /** The run the call is in, from the request. */
      readonly runId: string;
      readonly callId: string;
      readonly approved: boolean;
      /** Who decided, for the journal. */
      readonly by: string;
      readonly note?: string;
      readonly replyTo?: ActorRef<DecideReply>;
    }
  /** A call's approval timer. */
  | { readonly type: 'approvalTimedOut'; readonly step: number; readonly callId: string }
  /** A finished run's sub-runs haven't all closed in time. */
  | { readonly type: 'closingTimedOut' }
  /**
   * Starts a run that has no events, with this input and these limits, and journals `runStarted`.
   * A run given `input` when it's spawned sends it to itself. One without waits for a caller's,
   * as a run on a cluster does (decision 0020). Idempotent: a run with events journals nothing,
   * and replies `alreadyStarted`.
   */
  | Start
  /**
   * Follows a run on a cluster (decision 0021). Ignored by a run that isn't one, which has its
   * `reportTo` and `progressTo` from its spawn.
   */
  | Watch
  /**
   * Internal, for a run on a cluster: it has nothing left to do, so it stops itself if that's
   * still true. Sent once a finished run has reported, and when a new run has had no `start` for
   * `idleMs`.
   */
  | { readonly type: 'idle' }
  /**
   * Internal, for a run on a cluster whose shard is being handed off (decision 0022): it starts
   * nothing new, lets its calls in flight finish and journals them, tells its sub-runs the same,
   * and stops once nothing is left in flight. Troupe tells it to the root, and the root to its
   * sub-runs.
   */
  | { readonly type: 'handoff' }
  /** A handoff's bound has passed: what's still in flight is stopped, as a kill would stop it. */
  | { readonly type: 'handoffTimedOut' }
  /** The deadline timer, or a recovery that finds the deadline already past. */
  | { readonly type: 'deadline' }
  | ModelReplied
  | ModelFailed
  | ToolReturned
  | AttemptFailed
  /** A sub-run's report, which is its delegation's result. */
  | RunReport;

/** Starts a run that has no events. See {@link RunMsg}. */
export interface Start {
  /** Always `start`. */
  readonly type: 'start';
  /** The run's input, journaled in `runStarted`. */
  readonly input: string;
  /** Limits on top of the agent's budget, as `agent.run`'s `limits` are. */
  readonly limits?: RunLimits;
  /** Told whether this `start` started the run. */
  readonly replyTo?: ActorRef<StartReply>;
}

/**
 * What `start` replies with. `alreadyStarted` when the run has events already, with whether it
 * started with the same input. A run cancelled before it started has none, so its `sameInput` is
 * false. A minor version can add reasons, so a `switch` over `reason` needs a `default` (decision
 * 0028).
 */
export type StartReply =
  | { readonly started: true }
  | { readonly started: false; readonly reason: 'alreadyStarted'; readonly sameInput: boolean };

/**
 * Follows a run on a cluster, for as long as it's renewed (decision 0021). The run tells each live
 * watch what it would tell `reportTo` and `progressTo`. A watch new to the run's incarnation hears
 * `resumed` first, for each run in the tree, with the last `seq` the incarnation has told, so
 * events up to it come from the journal. A finished run tells its report on every `watch`,
 * renewals included. A watch is the same watch when it has the same refs.
 */
export interface Watch {
  /** Always `watch`. */
  readonly type: 'watch';
  /** Told the run's report. */
  readonly reportTo?: ActorRef<RunReport>;
  /** Told the progress of the run and every sub-run under it. */
  readonly progressTo?: ActorRef<RunProgress>;
  /** How long the watch lasts unless it's renewed, in ms: a positive integer. */
  readonly forMs: number;
}

/**
 * What `cancel` replies with. `finished`: the run had finished already, so nothing changed.
 * `unknownRun`: no live run in the tree has the id. A minor version can add reasons, so a
 * `switch` over `reason` needs a `default` (decision 0028).
 */
export type CancelReply =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'finished' | 'unknownRun' };

/** The key `attempts` counts a step's target under. */
export function attemptKey(step: number, target: StepTarget): string {
  return target.kind === 'model'
    ? `${String(step)}:model`
    : `${String(step)}:tool:${target.callId}`;
}

/** The key `attempts` counts the attempts at the compaction before `step` under. */
export function compactionKey(step: number): string {
  return `${String(step)}:compaction`;
}
