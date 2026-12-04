// What a step's child tells the run. These are the internal cases of the run's protocol, so the
// run can take them straight from its children. Every field is a JSON value, since the run
// journals what it's told.

import type { ToolResult } from '../model.js';

/** What a failed attempt was trying to do: the step's model call, or one of its tool calls. */
export type StepTarget =
  { readonly kind: 'model' } | { readonly kind: 'tool'; readonly callId: string };

/** Why an attempt failed, as it's journaled. */
export interface StepError {
  /** The error's message, for the journal and the model. */
  readonly message: string;
}

/** A tool call's result, final for this call: it won't be tried again. */
export interface ToolReturned {
  /** Internal: a tool-call child tells its run this when the call has finished. */
  readonly type: 'toolReturned';
  /** The step the call is in. */
  readonly step: number;
  /** The call that finished. */
  readonly callId: string;
  /** What the call returned, or why it failed. */
  readonly result: ToolResult;
}

/** An attempt failed in a way worth retrying. The child is about to throw, and be restarted. */
export interface AttemptFailed {
  /** Internal: a step's child tells its run this before it restarts to try again. */
  readonly type: 'attemptFailed';
  /** The step the attempt was in. */
  readonly step: number;
  /** Which call of the step failed: its model call or one of its tool calls. */
  readonly target: StepTarget;
  /** Why the attempt failed. */
  readonly error: StepError;
  /** Set when the attempt was the compaction before `step`, whose target is `model`. */
  readonly compacting?: true;
}

/** What a tool-call child tells its parent. */
export type ToolCallReport = ToolReturned | AttemptFailed;
