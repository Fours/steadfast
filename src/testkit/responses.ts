// Responses for scripted models. Each is complete when it's built, so a test can compare it with
// what the run journaled. `raw` stands in for a provider's content: a JSON copy of the response,
// so it changes if anything about the response changes, and a run that rewrites it is caught.

import type { JsonValue } from '../json.js';
import type { ModelResponse, ToolCall, Usage } from '../model.js';

/** What every scripted response can set. */
export interface ResponseOptions {
  /** Default `{ inputTokens: 0, outputTokens: 0 }`. */
  readonly usage?: Usage;
  /** The model that answered. Default `'scripted'`. */
  readonly model?: string;
}

/** Options for {@link callTool}. */
export interface CallToolOptions extends ResponseOptions {
  /**
   * The call's id. Default `<name>_<step>_1` once a scripted model answers with it at a run's
   * step, so the same call in two steps has two ids, and `<name>_1` before then.
   */
  readonly id?: string;
  /** Text the model says alongside the call. Default empty. */
  readonly text?: string;
}

/** One call in {@link callTools}. */
export interface ScriptedToolCall {
  /** The tool to call. */
  readonly name: string;
  /** The input to call it with. */
  readonly input: JsonValue;
  /**
   * Default `<name>_<step>_<n>`, where n counts this tool's calls in the response from 1, once a
   * scripted model answers with it at a run's step, and `<name>_<n>` before then.
   */
  readonly id?: string;
}

/** Options for {@link callTools}. */
export interface CallToolsOptions extends ResponseOptions {
  /** Text the model says alongside the calls. Default empty. */
  readonly text?: string;
}

const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0 };

/** A call whose id was left to its default: where it is in the response, and its count. */
interface DefaultId {
  readonly index: number;
  readonly name: string;
  readonly n: number;
}

// The calls each built response left to their default ids. A scripted model gives them the step
// it answers at, which only it knows, so a run that calls one tool in two steps has two ids, as a
// provider's would (the milestone 6 spec's carried questions).
const defaultIds = new WeakMap<ModelResponse, readonly DefaultId[]>();

/**
 * `response` with each defaulted call id given `step`, as `<name>_<step>_<n>`. A response with
 * none is returned as it is.
 * @throws RangeError if a filled id is one the response already gives another call.
 */
export function atStep(response: ModelResponse, step: number): ModelResponse {
  const defaults = defaultIds.get(response);
  if (defaults === undefined || defaults.length === 0) return response;
  const toolCalls = [...response.toolCalls];
  for (const { index, name, n } of defaults) {
    const call = toolCalls[index];
    if (call !== undefined)
      toolCalls[index] = { ...call, id: `${name}_${String(step)}_${String(n)}` };
  }
  if (new Set(toolCalls.map((c) => c.id)).size !== toolCalls.length) {
    throw new RangeError(
      `callTools: a default call id at step ${String(step)} is one given by hand`,
    );
  }
  const { stop, text } = response;
  return { ...response, toolCalls, raw: rawOf(stop, text, toolCalls) };
}

function rawOf(
  stop: ModelResponse['stop'],
  text: string,
  toolCalls: readonly ToolCall[],
): JsonValue {
  return {
    scripted: {
      stop,
      text,
      toolCalls: toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input })),
    },
  };
}

function response(
  stop: ModelResponse['stop'],
  text: string,
  toolCalls: readonly ToolCall[],
  options: ResponseOptions,
): ModelResponse {
  const usage = options.usage ?? NO_USAGE;
  return {
    stop,
    text,
    toolCalls,
    usage,
    model: options.model ?? 'scripted',
    raw: rawOf(stop, text, toolCalls),
  };
}

/** A response that ends the turn with `text`. */
export function say(text: string, options: ResponseOptions = {}): ModelResponse {
  return response('endTurn', text, [], options);
}

/**
 * A response the provider paused, to be resumed, as Anthropic's `pause_turn` is. The run calls the
 * model again with it at the end of the transcript.
 */
export function pause(text = '', options: ResponseOptions = {}): ModelResponse {
  return response('paused', text, [], options);
}

/**
 * A response that calls one tool. Its id defaults to `<name>_<step>_1` when a scripted model
 * answers with it, so give one with `id` only when a test needs to name it.
 */
export function callTool(
  name: string,
  input: JsonValue,
  options: CallToolOptions = {},
): ModelResponse {
  const call: ScriptedToolCall =
    options.id === undefined ? { name, input } : { name, input, id: options.id };
  return callTools([call], options);
}

/** A response that calls several tools in one step, in the order given. */
export function callTools(
  calls: readonly ScriptedToolCall[],
  options: CallToolsOptions = {},
): ModelResponse {
  if (calls.length === 0) throw new RangeError('callTools: give at least one call');
  const seen = new Map<string, number>();
  const defaults: DefaultId[] = [];
  const toolCalls = calls.map((c, index): ToolCall => {
    const n = (seen.get(c.name) ?? 0) + 1;
    seen.set(c.name, n);
    if (c.id === undefined) defaults.push({ index, name: c.name, n });
    return { id: c.id ?? `${c.name}_${String(n)}`, name: c.name, input: c.input };
  });
  const ids = new Set(toolCalls.map((c) => c.id));
  if (ids.size !== toolCalls.length) throw new RangeError('callTools: call ids must be unique');
  const built = response('toolUse', options.text ?? '', toolCalls, options);
  defaultIds.set(built, defaults);
  return built;
}
