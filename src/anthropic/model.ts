// `anthropicModel()`: a Model over the user's Anthropic client. It sends one request per call,
// streamed by default, with the SDK's own retries off so supervision makes and journals every
// attempt, and turns every failure into a ModelError.

import { jsonProblem, type JsonValue } from '../json.js';
import type { Model, ModelCallOptions } from '../model.js';
import type { AnthropicClient, AnthropicCreateParams, AnthropicRequestOptions } from './client.js';
import { toModelError } from '../adapter-errors.js';
import { fromMessage, toParams, type ContextEdits, type RequestSettings } from './mapping.js';

/** How hard the model thinks and how many tokens it spends, from least to most. */
export type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** A thinking configuration, sent as it is, such as `{ type: 'adaptive', display: 'summarized' }`. */
export type AnthropicThinking = { readonly type: string } & { readonly [key: string]: JsonValue };

/** What {@link anthropicModel} takes. */
export interface AnthropicModelOptions {
  /** Anything with the SDK's `beta.messages.create` and `beta.messages.stream`, such as `new Anthropic()`. */
  readonly client: AnthropicClient;
  /** Default `'claude-opus-5-5'`. */
  readonly model?: string;
  /**
   * `true` (the default) streams each response through `beta.messages.stream()`, so its text
   * reaches `onText` as it's written. `false` sends one `beta.messages.create()` request.
   */
  readonly stream?: boolean;
  /**
   * The most output tokens per response, a positive integer. Default 64,000 when streaming, which
   * can't hit an HTTP timeout, and 16,000 when not.
   */
  readonly maxTokens?: number;
  /** Sent as `output_config.effort`. Default `'high'`. */
  readonly effort?: AnthropicEffort;
  /** Left out by default, so the model's own default applies: adaptive, on current models. */
  readonly thinking?: AnthropicThinking;
  /**
   * `'default'` (the default) retries a request a safety classifier declines on a fallback model,
   * in the same call, through the `server-side-fallback-2026-07-01` beta. This changes which model
   * may answer, recorded in each response's `model`, and how a declined request is billed.
   * `false` turns it off.
   */
  readonly fallbacks?: 'default' | false;
  /**
   * `true` asks the API to cache each request's prompt, with a top-level
   * `cache_control: { type: 'ephemeral' }`, so each call in a run reads what the call before it
   * wrote, at the cache's price. Each response's usage then says how much was read from and written
   * to the cache. Default `false`.
   */
  readonly cache?: boolean;
  /**
   * Anthropic's server tools, such as `{ type: 'web_search_20260209', name: 'web_search' }`, sent
   * in `tools` exactly as written. Their blocks come back in each response's `raw` and go back
   * unchanged. Each is a JSON object with a string `type`.
   */
  readonly serverTools?: readonly AnthropicServerTool[];
  /**
   * The API's own context management, in beta: it changes what the model reads, not what's sent,
   * so the run's transcript, its journal and replay stay whole. Left out by default. A run can use
   * it, its agent's own `context.compactAt`, both or neither.
   */
  readonly contextManagement?: AnthropicContextManagement;
}

/** A server tool's definition, sent as it is. */
export type AnthropicServerTool = { readonly type: string } & { readonly [key: string]: JsonValue };

/** Server-side context management: what {@link AnthropicModelOptions.contextManagement} takes. */
export interface AnthropicContextManagement {
  /**
   * Server-side compaction, the `compact_20260112` edit under the `compact-2026-01-12` beta. Once a
   * request's input reaches the trigger, the API summarizes it and answers with a `compaction`
   * block first in the response's content. The block is journaled in `raw` and goes back as it
   * came, and the API reads nothing from before it. `true` takes the API's defaults.
   *
   * On a response that compacted, `usage` includes the summarizing call's tokens, since it was
   * billed, so its `inputTokens` is more than the context the model read.
   */
  readonly compact?: true | AnthropicCompaction;
  /**
   * Context editing's tool result clearing, the `clear_tool_uses_20250919` edit under the
   * `context-management-2025-06-27` beta. Once a request's input reaches the trigger, the API
   * clears the oldest tool results from what the model reads, without invalidating later
   * thinking. `true` takes the API's defaults. An object sets the edit's fields in the API's own
   * names, such as `{ trigger: { type: 'input_tokens', value: 60_000 }, keep: { type: 'tool_uses',
   * value: 5 } }`, sent as written.
   */
  readonly clearToolResults?: true | AnthropicToolResultClearing;
}

/** Server-side compaction's settings. */
export interface AnthropicCompaction {
  /**
   * The input tokens at which a request compacts, an integer of at least 50,000, the API's
   * minimum. Left out, the API's default applies: 150,000.
   */
  readonly trigger?: number;
  /** A summary prompt that replaces the API's own entirely. A non-blank string. */
  readonly instructions?: string;
}

/**
 * Tool result clearing's fields in the API's own names, such as `trigger`, `keep`,
 * `clear_at_least`, `exclude_tools` and `clear_tool_inputs`, sent as written. The adapter sets
 * `type`.
 */
export type AnthropicToolResultClearing = { readonly type?: never } & {
  readonly [key: string]: JsonValue;
};

const KEYS = new Set([
  'client',
  'model',
  'stream',
  'maxTokens',
  'effort',
  'thinking',
  'fallbacks',
  'cache',
  'serverTools',
  'contextManagement',
]);
const CONTEXT_KEYS: ReadonlySet<string> = new Set(['compact', 'clearToolResults']);
const COMPACT_KEYS: ReadonlySet<string> = new Set(['trigger', 'instructions']);
/** The least `trigger` the compaction docs allow. */
const MIN_COMPACT_TRIGGER = 50_000;
const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const WHERE = 'anthropicModel';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  return value === null ? 'null' : typeof value;
}

/** A JSON object with a string `type`, as thinking settings and server tools are. */
function isTyped(value: unknown): boolean {
  return isObject(value) && typeof value.type === 'string' && jsonProblem(value) === undefined;
}

interface Checked {
  readonly client: AnthropicClient;
  readonly stream: boolean;
  readonly settings: RequestSettings;
}

/** Checks the options now, so a bad one fails where it's written. */
function settingsOf(raw: unknown): Checked {
  // The options' type can't stop untyped callers, or values built at runtime.
  if (!isObject(raw)) throw new TypeError(`${WHERE}: give an options object`);
  for (const key of Object.keys(raw)) {
    if (!KEYS.has(key)) throw new TypeError(`${WHERE}: unknown option "${key}"`);
  }
  const client = checkClient(raw.client);
  const stream = raw.stream === undefined ? true : raw.stream;
  if (typeof stream !== 'boolean') {
    throw new TypeError(`${WHERE}: stream must be a boolean, got ${describe(stream)}`);
  }
  return {
    client,
    stream,
    settings: {
      ...sizing(raw, stream),
      ...extras(raw),
      context: contextOf(raw.contextManagement),
    },
  };
}

/** The client, which must have what the adapter calls. */
function checkClient(client: unknown): AnthropicClient {
  if (
    !isObject(client) ||
    !isObject(client.beta) ||
    !isObject(client.beta.messages) ||
    typeof client.beta.messages.create !== 'function' ||
    typeof client.beta.messages.stream !== 'function'
  ) {
    throw new TypeError(
      `${WHERE}: client must have beta.messages.create and beta.messages.stream, as new Anthropic() does`,
    );
  }
  return client as unknown as AnthropicClient;
}

/** The model, its most output tokens and its effort, with their defaults. */
function sizing(
  raw: Record<string, unknown>,
  stream: boolean,
): Pick<RequestSettings, 'model' | 'maxTokens' | 'effort'> {
  const { model = 'claude-opus-5-5', maxTokens = stream ? 64_000 : 16_000, effort = 'high' } = raw;
  if (typeof model !== 'string' || model === '') {
    throw new TypeError(`${WHERE}: model must be a non-empty string, got ${describe(model)}`);
  }
  if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens <= 0) {
    throw new RangeError(
      `${WHERE}: maxTokens must be a positive integer, got ${describe(maxTokens)}`,
    );
  }
  if (typeof effort !== 'string' || !EFFORTS.has(effort)) {
    throw new TypeError(
      `${WHERE}: effort must be one of ${[...EFFORTS].join(', ')}, got ${describe(effort)}`,
    );
  }
  return { model, maxTokens, effort };
}

/** Thinking, server tools, fallbacks and caching, with their defaults. */
function extras(
  raw: Record<string, unknown>,
): Pick<RequestSettings, 'thinking' | 'fallbacks' | 'cache' | 'serverTools'> {
  const { thinking, serverTools = [] } = raw;
  const fallbacks = raw.fallbacks ?? 'default';
  const cache = raw.cache ?? false;
  if (thinking !== undefined && !isTyped(thinking)) {
    throw new TypeError(`${WHERE}: thinking must be a JSON object with a string type`);
  }
  if (!Array.isArray(serverTools) || !serverTools.every(isTyped)) {
    throw new TypeError(
      `${WHERE}: serverTools must be a list of JSON objects, each with a string type`,
    );
  }
  if (fallbacks !== 'default' && fallbacks !== false) {
    throw new TypeError(
      `${WHERE}: fallbacks must be 'default' or false, got ${describe(fallbacks)}`,
    );
  }
  if (typeof cache !== 'boolean') {
    throw new TypeError(`${WHERE}: cache must be a boolean, got ${describe(cache)}`);
  }
  return {
    ...(thinking === undefined ? {} : { thinking: thinking as JsonValue }),
    fallbacks,
    cache,
    // Copied, so a caller changing their array later can't change what's sent.
    serverTools: [...(serverTools as JsonValue[])],
  };
}

/** The `context_management` edits that `contextManagement` asks for, checked. */
function contextOf(raw: unknown): ContextEdits {
  if (raw === undefined) return {};
  const where = `${WHERE}: contextManagement`;
  if (!isObject(raw) || Array.isArray(raw)) throw new TypeError(`${where} must be an object`);
  for (const key of Object.keys(raw)) {
    if (!CONTEXT_KEYS.has(key)) throw new TypeError(`${where}: unknown option "${key}"`);
  }
  const { compact, clearToolResults } = raw;
  if (compact === undefined && clearToolResults === undefined) {
    throw new TypeError(`${where} must set compact, clearToolResults or both`);
  }
  return {
    ...(clearToolResults === undefined ? {} : { clearToolResults: clearingOf(clearToolResults) }),
    ...(compact === undefined ? {} : { compact: compactionOf(compact) }),
  };
}

/** The `compact_20260112` edit. */
function compactionOf(raw: unknown): JsonValue {
  const where = `${WHERE}: contextManagement.compact`;
  if (raw === true) return { type: 'compact_20260112' };
  if (!isObject(raw) || Array.isArray(raw)) {
    throw new TypeError(`${where} must be true or an object, got ${describe(raw)}`);
  }
  for (const key of Object.keys(raw)) {
    if (!COMPACT_KEYS.has(key)) throw new TypeError(`${where}: unknown option "${key}"`);
  }
  const { trigger, instructions } = raw;
  if (
    trigger !== undefined &&
    (typeof trigger !== 'number' || !Number.isInteger(trigger) || trigger < MIN_COMPACT_TRIGGER)
  ) {
    throw new RangeError(
      `${where}.trigger must be an integer of at least 50,000, got ${describe(trigger)}`,
    );
  }
  if (
    instructions !== undefined &&
    (typeof instructions !== 'string' || instructions.trim() === '')
  ) {
    throw new TypeError(`${where}.instructions must be a non-blank string`);
  }
  return {
    type: 'compact_20260112',
    ...(trigger === undefined ? {} : { trigger: { type: 'input_tokens', value: trigger } }),
    ...(instructions === undefined ? {} : { instructions }),
  };
}

/** The `clear_tool_uses_20250919` edit, its fields as the caller wrote them. */
function clearingOf(raw: unknown): JsonValue {
  const where = `${WHERE}: contextManagement.clearToolResults`;
  if (raw === true) return { type: 'clear_tool_uses_20250919' };
  if (!isObject(raw) || Array.isArray(raw) || jsonProblem(raw) !== undefined) {
    throw new TypeError(`${where} must be true or a JSON object`);
  }
  if ('type' in raw) throw new TypeError(`${where}: leave out type, which the adapter sets`);
  // Copied, so a caller changing their object later can't change what's sent.
  const fields = JSON.parse(JSON.stringify(raw)) as Record<string, JsonValue>;
  return { type: 'clear_tool_uses_20250919', ...fields };
}

/**
 * One streamed request: text deltas to `onText`, the response from `finalMessage()`. Aborting the
 * signal aborts the stream too, whether or not the client heeds the signal it was passed.
 */
async function streamed(
  client: AnthropicClient,
  params: AnthropicCreateParams,
  options: AnthropicRequestOptions,
  onText: ModelCallOptions['onText'],
) {
  const stream = client.beta.messages.stream(params, options);
  const abort = () => {
    stream.abort();
  };
  options.signal.addEventListener('abort', abort, { once: true });
  try {
    if (onText !== undefined) {
      stream.on('text', (delta) => {
        onText(delta);
      });
    }
    if (options.signal.aborted) stream.abort();
    return await stream.finalMessage();
  } finally {
    options.signal.removeEventListener('abort', abort);
  }
}

/**
 * A `Model` over the Anthropic Messages API, named `anthropic:<model>`.
 *
 * ```ts
 * import Anthropic from '@anthropic-ai/sdk';
 * const model = anthropicModel({ client: new Anthropic() });
 * ```
 *
 * @throws TypeError for a missing client, unknown keys or a bad option.
 * @throws RangeError for a `maxTokens` that isn't a positive integer.
 */
export function anthropicModel(options: AnthropicModelOptions): Model {
  const { client, stream, settings } = settingsOf(options);
  return Object.freeze({
    name: `anthropic:${settings.model}`,
    async call(request, { signal, onText }) {
      const params = toParams(request, settings);
      const requestOptions = { maxRetries: 0, signal };
      let message;
      try {
        message = stream
          ? await streamed(client, params, requestOptions, onText)
          : await client.beta.messages.create(params, requestOptions);
      } catch (error) {
        throw toModelError(error);
      }
      return fromMessage(message);
    },
  } satisfies Model);
}
