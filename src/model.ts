// The provider-neutral model interface. A run talks to every provider through `Model`, and an
// adapter turns a request into the provider's own messages. Responses keep the provider's content
// verbatim in `raw` (decision 0005), so the next request can send it back exactly as it came.

import type { JsonValue } from './json.js';

/** A JSON Schema for a tool's input. Providers require an object schema at the top. */
export type JsonSchemaObject = { readonly type: 'object' } & { readonly [key: string]: JsonValue };

/** What the model is told about a tool: its name, what it does, and the schema of its input. */
export interface ToolSpec {
  /** The tool's name, as the model calls it. */
  readonly name: string;
  /** What the tool does, in words for the model. */
  readonly description: string;
  /** The JSON Schema the model's input must match. */
  readonly input: JsonSchemaObject;
}

/** One tool call the model asked for, as Steadfast reads it from the provider's content. */
export interface ToolCall {
  /** The provider's id for the call. Unique within its response. */
  readonly id: string;
  /** The name of the tool the model called. */
  readonly name: string;
  /** The parsed input, or the provider's raw arguments when they couldn't be parsed. */
  readonly input: JsonValue;
  /**
   * Why the adapter couldn't read the input, such as arguments that aren't JSON. The run reports
   * it to the model as the call's result, and never runs the tool.
   */
  readonly inputError?: string;
}

/**
 * The result of one tool call, as the model sees it. A failure is reported, not thrown, since the
 * model can often work around it. `interrupted` marks a call that may or may not have run
 * (decision 0003).
 */
export type ToolResult =
  | { readonly ok: true; readonly output: JsonValue }
  | { readonly ok: false; readonly error: string; readonly interrupted?: true };

/** Tokens a model call used, as the provider reports them. */
export interface Usage {
  /** Tokens in the request, cached ones included. */
  readonly inputTokens: number;
  /** Tokens the model generated, thinking included. */
  readonly outputTokens: number;
  /**
   * Of `inputTokens`, those read from the provider's prompt cache, when it reports them. Providers
   * price them below other input, so a cost needs them apart.
   */
  readonly cacheReadTokens?: number;
  /** Of `inputTokens`, those written to the provider's prompt cache, when it reports them. */
  readonly cacheWriteTokens?: number;
}

/**
 * Why the model stopped. `paused` is a turn the provider stopped to be resumed, such as
 * Anthropic's `pause_turn`: the run calls the model again with the transcript as it is. A minor
 * version can add reasons, so a `switch` over one needs a `default` (decision 0028).
 */
export type StopReason = 'endTurn' | 'toolUse' | 'maxOutputTokens' | 'refusal' | 'paused';

/** One model response: Steadfast's reading of it, and the provider's own content in `raw`. */
export interface ModelResponse {
  /** Why the model stopped, in Steadfast's words. */
  readonly stop: StopReason;
  /** The visible text, joined, for the timeline and the outcome. */
  readonly text: string;
  /** The tool calls the model asked for, in the order it asked. Empty when there are none. */
  readonly toolCalls: readonly ToolCall[];
  /** What this call used. */
  readonly usage: Usage;
  /** The model that actually answered, which a fallback can change. */
  readonly model: string;
  /** The provider's own content, verbatim. Sent back exactly as it came. */
  readonly raw: JsonValue;
}

/**
 * One entry of the transcript: the run's input, a model response, or the results of every tool
 * call of one step, in call order. The transcript only grows: turns are never edited. A minor
 * version can add roles, so a `switch` over `role`, as a model adapter has, needs a `default`
 * (decision 0028).
 */
export type Turn =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'assistant'; readonly response: ModelResponse }
  | {
      readonly role: 'toolResults';
      readonly results: readonly { readonly callId: string; readonly result: ToolResult }[];
    };

/** Everything a model call needs. The run derives it from its state. */
export interface ModelRequest {
  /** The agent's system prompt. */
  readonly system: string;
  /** The run so far: its input, then every response and batch of tool results, in order. */
  readonly transcript: readonly Turn[];
  /** The tools the model may call. */
  readonly tools: readonly ToolSpec[];
}

/** What a model call is given besides the request. An object, so it can grow without breaking. */
export interface ModelCallOptions {
  /** Aborted on timeout, on cancel, and when the run stops. */
  readonly signal: AbortSignal;
  /**
   * Called with each piece of visible text as it's generated, in order. A model that can't
   * stream never calls it. Only the final response is journaled: this is a preview.
   */
  readonly onText?: (text: string) => void;
  /**
   * The run the call is for. A run always sets it. Optional, so code that calls a model directly
   * needn't: a replay model answers from the run's recording by it (decision 0016).
   */
  readonly runId?: string;
  /** The step the call is for, from 1. A run always sets it, with `runId`. */
  readonly step?: number;
  /**
   * Set when the call is the compaction before `step`, not that step's own call (decision 0031):
   * the request's last turn asks for a summary of the work so far, and the answer must be text
   * that calls no tool. A replay model answers it from the recording's `transcriptCompacted` by
   * it (decision 0034). Missing on every other call.
   */
  readonly compacting?: true;
}

/** A model, behind a provider adapter or scripted for tests. */
export interface Model {
  /** Recorded in `runStarted`, e.g. `'anthropic:claude-opus-5-5'`. */
  readonly name: string;
  /**
   * Answers one request. Every failure must be a {@link ModelError}, so the run never inspects a
   * provider's error types.
   */
  call(request: ModelRequest, options: ModelCallOptions): Promise<ModelResponse>;
}

/** A bad option's value for an error message: a number as itself, anything else by its type. */
function describe(value: unknown): string {
  return typeof value === 'number' ? String(value) : typeof value;
}

/** Options for {@link ModelError}. */
export interface ModelErrorOptions {
  /** Whether the same request may succeed if it's tried again, after a backoff. */
  readonly retryable: boolean;
  /** The least time to wait before trying again, in integer ms, such as a `retry-after` header. */
  readonly retryAfterMs?: number;
  /** The provider's own error, kept as the `cause` for logs. */
  readonly cause?: unknown;
}

/**
 * A failed model call. Adapters throw it for every failure: rate limits, overload, timeouts and
 * network errors are `retryable`, and supervision restarts the call with backoff. Anything else
 * ends the run.
 */
export class ModelError extends Error {
  /** Whether the same request may succeed if it's tried again. */
  readonly retryable: boolean;
  /** The least time to wait before trying again, in integer ms. */
  readonly retryAfterMs: number | undefined;

  /**
   * @throws TypeError if `retryable` isn't a boolean.
   * @throws RangeError if `retryAfterMs` isn't a non-negative integer.
   */
  constructor(message: string, options: ModelErrorOptions) {
    // Checked before anything else: a bad error from an adapter should fail where it's made, not
    // later in the run's backoff arithmetic. The options type can't stop untyped callers.
    const { retryable, retryAfterMs } = options as { retryable: unknown; retryAfterMs?: unknown };
    if (typeof retryable !== 'boolean') {
      throw new TypeError(`ModelError: retryable must be a boolean, got ${describe(retryable)}`);
    }
    if (
      retryAfterMs !== undefined &&
      !(typeof retryAfterMs === 'number' && Number.isInteger(retryAfterMs) && retryAfterMs >= 0)
    ) {
      throw new RangeError(
        `ModelError: retryAfterMs must be a non-negative integer, got ${describe(retryAfterMs)}`,
      );
    }
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.name = 'ModelError';
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}
