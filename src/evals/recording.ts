// Recordings (decision 0015): a run tree's journals and the agents they ran with, as one JSON
// value, so a run can be read, shown and replayed with no model and no live system. A recording is
// a copy of journals, never a second source of truth (decision 0001), and the model responses in
// it are verbatim (decision 0010).

import type { CheckedBudget } from '../agent.js';
import type { JsonSchemaObject } from '../model.js';
import type { TimelineEvent } from '../read-run.js';

/** A run tree's journals and the agents they ran with, as one JSON value. Made by `record`. */
export interface Recording {
  /** The format's version, so a later Steadfast can read an old recording or refuse it plainly. */
  readonly format: 1;
  /** The root run's agent and id. */
  readonly root: { readonly agent: string; readonly runId: string };
  /**
   * Every agent in the tree, as it was when the runs ran: the root's, then each one it delegates
   * to, depth first, in tool order.
   */
  readonly agents: readonly AgentSpec[];
  /** Every run in the tree: the root, then each sub-run as its parent delegated to it. */
  readonly runs: readonly RecordedRun[];
}

/** One run of a recording, named by its agent and run id, never by node or actor. */
export interface RecordedRun {
  /** The name of the agent the run is of. */
  readonly agent: string;
  /** The run's id. */
  readonly runId: string;
  /**
   * The run's journal, verbatim: every event with its seq and timestamp. Each entry wraps a
   * `RunEvent`, which is its `event`: `run.events.map((e) => e.event)` gives the events alone.
   */
  readonly events: readonly TimelineEvent[];
}

/** An agent as a recording keeps it: everything its requests were built from, and its budget. */
export interface AgentSpec {
  /** The agent's name. */
  readonly name: string;
  /** Its model's name, as `runStarted` journals it. */
  readonly model: string;
  /** Its `agentHash` (decision 0015). */
  readonly hash: string;
  /**
   * Set when a run of the agent journaled no hash, from before 0.2.0, or another hash, and
   * `record` was told to take it anyway. The spec is then the agent as it was when it was
   * recorded, which may not be what its runs ran with.
   */
  readonly unchecked?: true;
  /** Its system prompt. */
  readonly system: string;
  /** Its tools, in order. */
  readonly tools: readonly RecordedTool[];
  /** Its budget, with every default filled in. */
  readonly budget: CheckedBudget;
  /**
   * When its runs compacted their transcripts (decision 0031). Missing for an agent without
   * `context`, and in every recording made before 1.1.0.
   */
  readonly context?: RecordedContext;
}

/** An agent's `context`, as a recording keeps it: its numbers, and its summarizer's name. */
export interface RecordedContext {
  /** The tokens of the last response at which a run compacted before its next model call. */
  readonly compactAt: number;
  /** The summarizer's model name. Missing when the agent's own model summarized. */
  readonly summarizer?: string;
}

/** A tool as a recording keeps it: what the model was told, and how the run treats a call. */
export interface RecordedTool {
  /** The tool's name, as the model calls it. */
  readonly name: string;
  /** What the tool does, for the model. */
  readonly description: string;
  /** The JSON Schema for its input, sent to the model as written. */
  readonly input: JsonSchemaObject;
  /** Whether it's safe to run twice with the same input. */
  readonly idempotent: boolean;
  /** How long one attempt may take, in ms. */
  readonly timeoutMs: number;
  /** Whether a call needs a person's approval: always, never, or `byInput`, a function's call. */
  readonly needsApproval: boolean | 'byInput';
  /** How long a call may wait for a decision, in ms. Missing when it waits until the run ends. */
  readonly approvalTimeoutMs?: number;
  /** For a delegation, the name of the agent it hands its task to. */
  readonly delegatesTo?: string;
}

/** The recording format this Steadfast reads and writes. */
export const FORMAT = 1;
