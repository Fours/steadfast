// The Anthropic client, typed structurally by the two methods the adapter calls (decision 0004).
// Steadfast never imports the SDK: anything whose `beta.messages.create` and `beta.messages.stream`
// accept these params and give this message shape works, and a type test proves `new Anthropic()`
// does. Fields the
// adapter doesn't fill in are typed as loosely as the SDK's own, so a newer SDK still fits.

/** One message of a request, as the Messages API takes it. */
export interface AnthropicMessageParam {
  /** `user` or `assistant`. */
  readonly role: string;
  /** Optional only so the SDK's own message type fits: every message the adapter sends has it. */
  readonly content?: string | readonly unknown[];
}

/** The params of one Messages API request: the fields the adapter sends. */
export interface AnthropicCreateParams {
  /** The model to call, as the adapter's options name it. */
  readonly model: string;
  /** The most output tokens the call may generate. */
  readonly max_tokens: number;
  /** The transcript, mapped to Anthropic's messages. */
  readonly messages: readonly AnthropicMessageParam[];
  /** The agent's system prompt. */
  readonly system?: string | readonly unknown[];
  /** The agent's tools as Anthropic's tool definitions, and any server tools. */
  readonly tools?: readonly unknown[];
  /** The effort, when the adapter's options set one. */
  readonly output_config?: { readonly effort?: string | null };
  /** Extended thinking, when the adapter's options set it. */
  readonly thinking?: unknown;
  /** Automatic prompt caching, when the adapter's `cache` option is on. */
  readonly cache_control?: { readonly type: 'ephemeral' } | null;
  /** The betas of the refusal fallback and of context management, for those that are on. */
  readonly betas?: readonly string[];
  /** The refusal fallback, when it's on: Anthropic's default models to fall back to. */
  readonly fallbacks?: unknown;
  /** Server-side compaction and context editing, when the adapter's `contextManagement` sets them. */
  readonly context_management?: { readonly edits?: readonly unknown[] } | null;
}

/** Per-request options. The adapter always sends both. */
export interface AnthropicRequestOptions {
  /** Always 0: retries belong to supervision, so every attempt is journaled. */
  readonly maxRetries: number;
  /** Aborted on timeout, on cancel, and when the run stops. */
  readonly signal: AbortSignal;
}

/** A Messages API response: the fields the adapter reads. */
export interface AnthropicMessage {
  /** The provider's content blocks, journaled verbatim as the response's `raw` (decision 0010). */
  readonly content: readonly unknown[];
  /** Why the model stopped, in Anthropic's words. The adapter fails a message with `null`. */
  readonly stop_reason: string | null;
  /** The model that answered, which a fallback can change. */
  readonly model: string;
  /** What the call used. Cache reads and writes count as input tokens. */
  readonly usage: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly cache_creation_input_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    /**
     * Each sampling iteration's usage. A `compaction` entry, from server-side compaction, isn't in
     * the fields above, so the adapter adds it to them.
     */
    readonly iterations?: readonly unknown[] | null;
  };
}

/** A streaming response, as `beta.messages.stream()` returns it: the members the adapter uses. */
export interface AnthropicMessageStream {
  /** Listens for each piece of visible text as it's generated. */
  on(event: 'text', listener: (textDelta: string) => void): unknown;
  /** The whole message once the stream ends. Rejects if the stream fails or is aborted. */
  finalMessage(): PromiseLike<AnthropicMessage>;
  /** Stops the stream, so `finalMessage()` rejects. */
  abort(): void;
}

/** Anything with the SDK's `beta.messages.create` and `beta.messages.stream`, such as `new Anthropic()`. */
export interface AnthropicClient {
  /** The beta Messages API, which the adapter uses for every call. */
  readonly beta: {
    readonly messages: {
      create(
        params: AnthropicCreateParams,
        options: AnthropicRequestOptions,
      ): PromiseLike<AnthropicMessage>;
      stream(
        params: AnthropicCreateParams,
        options: AnthropicRequestOptions,
      ): AnthropicMessageStream;
    };
  };
}
