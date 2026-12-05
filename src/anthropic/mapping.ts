// The mapping between Steadfast's model interface and the Messages API, both ways. Pure, so the
// shapes are tested without a client. Assistant turns go back as the provider's own content, never
// rebuilt from Steadfast's reading of it, with only the blocks the API's resend rule leaves out
// removed (decision 0010).

import { jsonProblem, type JsonValue } from '../json.js';
import {
  ModelError,
  type ModelRequest,
  type ModelResponse,
  type StopReason,
  type ToolCall,
  type Turn,
} from '../model.js';
import type { AnthropicCreateParams, AnthropicMessage, AnthropicMessageParam } from './client.js';

/** The request settings an {@link anthropicModel} fixes when it's made. */
export interface RequestSettings {
  readonly model: string;
  readonly maxTokens: number;
  readonly effort: string;
  readonly thinking?: JsonValue;
  readonly fallbacks: 'default' | false;
  /** Whether each request asks the API to cache its prompt, up to its last block. */
  readonly cache: boolean;
  /** Server tools, sent after the agent's own tools exactly as they were given. */
  readonly serverTools: readonly JsonValue[];
  /** Server-side context management's edits, as they're sent. */
  readonly context: ContextEdits;
}

/** The `context_management` edits an {@link anthropicModel} sends, each as the API takes it. */
export interface ContextEdits {
  /** A `clear_tool_uses_20250919` edit. */
  readonly clearToolResults?: JsonValue;
  /** A `compact_20260112` edit. */
  readonly compact?: JsonValue;
}

/** The beta that lets a declined request be retried on a fallback model in the same call. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** The beta of server-side compaction at a threshold, the `compact_20260112` edit. */
export const COMPACTION_BETA = 'compact-2026-01-12';

/** The beta of context editing, such as the `clear_tool_uses_20250919` edit. */
export const CONTEXT_EDITING_BETA = 'context-management-2025-06-27';

const STOP_REASONS: Readonly<Record<string, StopReason>> = {
  end_turn: 'endTurn',
  tool_use: 'toolUse',
  max_tokens: 'maxOutputTokens',
  refusal: 'refusal',
  // A server tool's long turn, stopped to be resumed. The paused content goes back as it is.
  pause_turn: 'paused',
  // Server-side compaction paused after its summary. The adapter never asks it to, but a response
  // that stops so carries on as a paused turn does: its compaction block goes back as it came.
  compaction: 'paused',
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new ModelError(`Anthropic: ${message}`, { retryable: false });
}

/** Blocks that go back only when they come after a turn's last `fallback` block. */
const DECLINED_TYPES: ReadonlySet<string> = new Set([
  'thinking',
  'redacted_thinking',
  'connector_text',
  'tool_use',
]);

/** Where the content a response stands by starts: just after its last `fallback` block, or 0. */
function lastFallbackEnd(content: readonly unknown[]): number {
  for (let i = content.length - 1; i >= 0; i--) {
    const block = content[i];
    if (isObject(block) && block.type === 'fallback') return i + 1;
  }
  return 0;
}

/**
 * An assistant turn's content as the API wants it back. Before the last `fallback` block, the
 * declined model's thinking, connector text and client tool calls are left out, as is a
 * `server_tool_use` with no result, and every other block, the `fallback` block included, stays
 * where it is. See "Continuing the conversation" in Anthropic's refusals and fallback guide. A
 * turn with no fallback goes back as the very array it came as.
 */
export function resendable(content: readonly unknown[]): readonly unknown[] {
  const end = lastFallbackEnd(content);
  if (end === 0) return content;
  const resultIds = new Set<unknown>();
  for (const block of content) {
    if (isObject(block) && 'tool_use_id' in block) resultIds.add(block.tool_use_id);
  }
  const kept = (block: unknown): boolean => {
    if (!isObject(block) || typeof block.type !== 'string') return true;
    if (block.type === 'server_tool_use') return resultIds.has(block.id);
    return !DECLINED_TYPES.has(block.type);
  };
  return [...content.slice(0, end).filter(kept), ...content.slice(end)];
}

/**
 * A tool's output as the text the model reads. A string goes as it is, so text such as log lines
 * reads as text, not as one escaped JSON string. Anything else goes as JSON.
 */
export function outputText(output: JsonValue): string {
  return typeof output === 'string' ? output : JSON.stringify(output);
}

/** One turn as a message. All tool results of one step are one user message, in call order. */
function toMessage(turn: Turn): AnthropicMessageParam {
  switch (turn.role) {
    case 'user':
      return { role: 'user', content: turn.text };
    case 'assistant': {
      const { raw } = turn.response;
      // Only a response this adapter made can go back. Anything else would be rewritten to fit.
      if (!Array.isArray(raw)) fail("an assistant turn's raw isn't a list of content blocks");
      // A `compaction` block goes back where it came, unchanged: the compaction docs say to send
      // the response's whole content, signature included, and the API ignores what's before it.
      return { role: 'assistant', content: resendable(raw) };
    }
    case 'toolResults':
      return {
        role: 'user',
        content: turn.results.map(({ callId, result }) =>
          result.ok
            ? { type: 'tool_result', tool_use_id: callId, content: outputText(result.output) }
            : { type: 'tool_result', tool_use_id: callId, content: result.error, is_error: true },
        ),
      };
    default:
      // A minor version can add roles (decision 0028), and adds them here in the same release.
      return fail(`a turn of a role this adapter doesn't know: ${roleOf(turn)}`);
  }
}

/** The role of a turn the switch above doesn't know, for its error. */
function roleOf(turn: never): string {
  const raw: unknown = turn;
  return typeof raw === 'object' && raw !== null && 'role' in raw ? String(raw.role) : 'none';
}

/** A Steadfast request as Messages API params. */
export function toParams(request: ModelRequest, settings: RequestSettings): AnthropicCreateParams {
  return {
    model: settings.model,
    max_tokens: settings.maxTokens,
    // The API rejects an empty system text, and an empty one says nothing anyway.
    ...(request.system === '' ? {} : { system: request.system }),
    messages: request.transcript.map(toMessage),
    ...(request.tools.length === 0 && settings.serverTools.length === 0
      ? {}
      : {
          tools: [
            ...request.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.input,
            })),
            ...settings.serverTools,
          ],
        }),
    output_config: { effort: settings.effort },
    // Automatic caching: the API caches up to the request's last block, so each call in a run
    // reads the transcript the call before it wrote.
    ...(settings.cache ? { cache_control: { type: 'ephemeral' } } : {}),
    ...(settings.thinking === undefined ? {} : { thinking: settings.thinking }),
    ...betasAndContext(settings),
  };
}

/**
 * The betas, the fallbacks and `context_management`, each only when it's on. Each feature sends
 * its own beta. Tool result clearing goes before compaction, so a request clears what it can before
 * it would summarize.
 */
function betasAndContext(
  settings: RequestSettings,
): Pick<AnthropicCreateParams, 'betas' | 'fallbacks' | 'context_management'> {
  const { clearToolResults, compact } = settings.context;
  const edits = [clearToolResults, compact].filter((edit) => edit !== undefined);
  const betas = [
    ...(settings.fallbacks === false ? [] : [FALLBACK_BETA]),
    ...(clearToolResults === undefined ? [] : [CONTEXT_EDITING_BETA]),
    ...(compact === undefined ? [] : [COMPACTION_BETA]),
  ];
  return {
    ...(betas.length === 0 ? {} : { betas }),
    ...(settings.fallbacks === false ? {} : { fallbacks: settings.fallbacks }),
    ...(edits.length === 0 ? {} : { context_management: { edits } }),
  };
}

function tokens(value: unknown, field: string): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail(`usage.${field} isn't a non-negative integer`);
  }
  return value;
}

function toolCallOf(block: Record<string, unknown>): ToolCall {
  const { id, name, input } = block;
  if (typeof id !== 'string' || typeof name !== 'string') {
    fail('a tool_use block has no id or name');
  }
  // The input is the parsed object the API sent, never matched as a string: escaping can differ
  // between models.
  if (!isObject(input)) fail(`the input of tool_use "${name}" isn't an object`);
  return { id, name, input: input as JsonValue };
}

/**
 * A Messages API response as a {@link ModelResponse}. `raw` is the content, verbatim. `text` and
 * `toolCalls` are read from the blocks after the last `fallback` block, since a model declined
 * what came before it.
 * @throws ModelError, not retryable, for a stop reason Steadfast doesn't handle yet or content
 *   that isn't JSON.
 */
export function fromMessage(message: AnthropicMessage): ModelResponse {
  const stop = message.stop_reason === null ? undefined : STOP_REASONS[message.stop_reason];
  // stop_sequence and the rest come with features Steadfast doesn't use yet.
  if (stop === undefined) fail(`unexpected stop reason ${JSON.stringify(message.stop_reason)}`);
  const problem = jsonProblem(message.content);
  if (problem !== undefined) fail(`the response's content isn't JSON: ${problem}`);
  const raw = message.content as JsonValue;

  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const block of message.content.slice(lastFallbackEnd(message.content))) {
    if (!isObject(block)) continue;
    // Joined with nothing between: citations split one sentence across several text blocks.
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
    if (block.type === 'tool_use') toolCalls.push(toolCallOf(block));
  }

  return { stop, text, toolCalls, usage: usageOf(message.usage), model: message.model, raw };
}

type AnthropicUsage = AnthropicMessage['usage'];

/** One usage's counts, the cache counts `undefined` when the API leaves them out. */
interface Counts {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number | undefined;
  readonly cacheWrite: number | undefined;
}

function countsOf(usage: Partial<AnthropicUsage>, where: string): Counts {
  const read = usage.cache_read_input_tokens;
  const write = usage.cache_creation_input_tokens;
  return {
    input: tokens(usage.input_tokens, `${where}input_tokens`),
    output: tokens(usage.output_tokens, `${where}output_tokens`),
    cacheRead:
      read === undefined || read === null
        ? undefined
        : tokens(read, `${where}cache_read_input_tokens`),
    cacheWrite:
      write === undefined || write === null
        ? undefined
        : tokens(write, `${where}cache_creation_input_tokens`),
  };
}

/** Two counts, either of which may be missing, added. */
function plus(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined ? b : a + (b ?? 0);
}

/**
 * The call's usage, server-side compaction's own call included. The top-level fields leave out a
 * `compaction` iteration's tokens, and the compaction docs say a request's total is the sum over
 * its iterations, so a token budget counts what was billed.
 */
function usageOf(usage: AnthropicUsage): ModelResponse['usage'] {
  const { iterations } = usage;
  if (iterations !== undefined && iterations !== null && !Array.isArray(iterations)) {
    fail("usage.iterations isn't a list");
  }
  let total = countsOf(usage, '');
  for (const [i, entry] of (iterations ?? []).entries()) {
    // The other entries, such as `message`, are what the top-level fields already sum.
    if (!isObject(entry) || entry.type !== 'compaction') continue;
    const counts = countsOf(entry, `iterations[${String(i)}].`);
    total = {
      input: total.input + counts.input,
      output: total.output + counts.output,
      cacheRead: plus(total.cacheRead, counts.cacheRead),
      cacheWrite: plus(total.cacheWrite, counts.cacheWrite),
    };
  }
  // Cached input is input the model read, so a token budget counts it too. The cache counts are
  // reported apart only when the API reports them, so a cost can price them as it does.
  return {
    inputTokens: total.input + (total.cacheRead ?? 0) + (total.cacheWrite ?? 0),
    outputTokens: total.output,
    ...(total.cacheRead === undefined ? {} : { cacheReadTokens: total.cacheRead }),
    ...(total.cacheWrite === undefined ? {} : { cacheWriteTokens: total.cacheWrite }),
  };
}
