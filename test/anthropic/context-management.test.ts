// Server-side context management (decision 0032): compaction and tool result clearing as
// adapter options, their betas and edits on every request, and a compaction block journaled and
// sent back as it came.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { describe, expect, it } from 'vitest';
import {
  anthropicModel,
  type AnthropicContextManagement,
  type AnthropicModelOptions,
} from '../../src/anthropic/index.ts';
import {
  COMPACTION_BETA,
  CONTEXT_EDITING_BETA,
  FALLBACK_BETA,
  fromMessage,
  toParams,
  type RequestSettings,
} from '../../src/anthropic/mapping.ts';
import {
  agent,
  ModelError,
  tool,
  type ModelRequest,
  type RunEvent,
  type RunReport,
} from '../../src/index.ts';
import { fakeClient, message } from './fake-client.ts';

const request: ModelRequest = {
  system: 'You triage.',
  transcript: [{ role: 'user', text: 'Checkout is down.' }],
  tools: [],
};

/** The params of one request on a model with the context management given. */
async function paramsWith(
  contextManagement: AnthropicContextManagement,
  options: Partial<AnthropicModelOptions> = {},
) {
  const client = fakeClient(message([{ type: 'text', text: 'ok' }]));
  await anthropicModel({ client, contextManagement, ...options }).call(request, {
    signal: new AbortController().signal,
  });
  return client.calls[0]?.params;
}

describe('contextManagement', () => {
  it('sends nothing of it when it is left out', async () => {
    const client = fakeClient(message([]));
    await anthropicModel({ client }).call(request, { signal: new AbortController().signal });
    expect(client.calls[0]?.params).not.toHaveProperty('context_management');
    expect(client.calls[0]?.params.betas).toEqual([FALLBACK_BETA]);
  });

  it('compact: true sends the compaction edit with the API defaults, and its beta', async () => {
    const params = await paramsWith({ compact: true });
    expect(COMPACTION_BETA).toBe('compact-2026-01-12');
    expect(params?.betas).toEqual([FALLBACK_BETA, 'compact-2026-01-12']);
    expect(params?.context_management).toEqual({ edits: [{ type: 'compact_20260112' }] });
  });

  it('sends a compaction trigger as input tokens, and instructions as written', async () => {
    const params = await paramsWith({
      compact: { trigger: 100_000, instructions: 'Keep every log line quoted so far.' },
    });
    expect(params?.context_management).toEqual({
      edits: [
        {
          type: 'compact_20260112',
          trigger: { type: 'input_tokens', value: 100_000 },
          instructions: 'Keep every log line quoted so far.',
        },
      ],
    });
  });

  it('clearToolResults: true sends the clearing edit with the API defaults, and its beta', async () => {
    const params = await paramsWith({ clearToolResults: true });
    expect(CONTEXT_EDITING_BETA).toBe('context-management-2025-06-27');
    expect(params?.betas).toEqual([FALLBACK_BETA, 'context-management-2025-06-27']);
    expect(params?.context_management).toEqual({
      edits: [{ type: 'clear_tool_uses_20250919' }],
    });
  });

  it("sends clearing's fields in the API's own names, as written", async () => {
    const clearing = {
      trigger: { type: 'input_tokens', value: 60_000 },
      keep: { type: 'tool_uses', value: 5 },
      clear_at_least: { type: 'input_tokens', value: 5_000 },
      exclude_tools: ['read_runbook'],
      clear_tool_inputs: true,
    };
    const params = await paramsWith({ clearToolResults: clearing });
    expect(params?.context_management).toEqual({
      edits: [{ type: 'clear_tool_uses_20250919', ...clearing }],
    });
  });

  it('sends both, clearing first, with both betas, and without fallbacks when they are off', async () => {
    const both = await paramsWith({ compact: true, clearToolResults: true });
    expect(both?.betas).toEqual([FALLBACK_BETA, CONTEXT_EDITING_BETA, COMPACTION_BETA]);
    expect(both?.context_management).toEqual({
      edits: [{ type: 'clear_tool_uses_20250919' }, { type: 'compact_20260112' }],
    });
    const noFallbacks = await paramsWith(
      { compact: true, clearToolResults: true },
      { fallbacks: false },
    );
    expect(noFallbacks?.betas).toEqual([CONTEXT_EDITING_BETA, COMPACTION_BETA]);
    expect(noFallbacks).not.toHaveProperty('fallbacks');
  });

  it('sends the same on a create request as on a stream', async () => {
    const params = await paramsWith({ compact: true }, { stream: false });
    expect(params?.context_management).toEqual({ edits: [{ type: 'compact_20260112' }] });
    expect(params?.betas).toContain(COMPACTION_BETA);
  });

  it("can't be changed by changing the caller's objects later", async () => {
    const clearing = { exclude_tools: ['read_runbook'] };
    const compact = { trigger: 80_000 };
    const client = fakeClient(message([]));
    const model = anthropicModel({
      client,
      contextManagement: { compact, clearToolResults: clearing },
    });
    clearing.exclude_tools.push('read_log');
    compact.trigger = 200_000;
    await model.call(request, { signal: new AbortController().signal });
    expect(client.calls[0]?.params.context_management).toEqual({
      edits: [
        { type: 'clear_tool_uses_20250919', exclude_tools: ['read_runbook'] },
        { type: 'compact_20260112', trigger: { type: 'input_tokens', value: 80_000 } },
      ],
    });
  });

  it.each<[string, unknown, RegExp]>([
    ['a list', [], /contextManagement must be an object/],
    ['null', null, /contextManagement must be an object/],
    ['neither option', {}, /must set compact, clearToolResults or both/],
    ['an unknown key', { clearThinking: true }, /unknown option "clearThinking"/],
    ['compact false', { compact: false }, /compact must be true or an object, got boolean/],
    ['an unknown compact key', { compact: { pauseAfter: true } }, /unknown option "pauseAfter"/],
    ['a trigger below 50,000', { compact: { trigger: 49_999 } }, /at least 50,000, got 49999/],
    ['a fractional trigger', { compact: { trigger: 60_000.5 } }, /trigger must be an integer/],
    ['a string trigger', { compact: { trigger: '60000' } }, /trigger must be an integer/],
    ['blank instructions', { compact: { instructions: '  ' } }, /instructions must be a non-blank/],
    ['instructions not a string', { compact: { instructions: 1 } }, /instructions must be/],
    ['clearing false', { clearToolResults: false }, /clearToolResults must be true or a JSON/],
    ['clearing a list', { clearToolResults: [] }, /clearToolResults must be true or a JSON/],
    [
      "clearing that isn't JSON",
      { clearToolResults: { at: new Date() } },
      /clearToolResults must be true or a JSON/,
    ],
    ['clearing with a type', { clearToolResults: { type: 'x' } }, /leave out type/],
  ])('throws when the model is made, for %s', (_, contextManagement, error) => {
    expect(() =>
      anthropicModel({ client: fakeClient(), contextManagement } as AnthropicModelOptions),
    ).toThrow(error);
  });

  it('throws a RangeError for a trigger below the minimum', () => {
    expect(() =>
      anthropicModel({ client: fakeClient(), contextManagement: { compact: { trigger: 1 } } }),
    ).toThrow(RangeError);
  });
});

const compaction = {
  type: 'compaction',
  content: 'The checkout service fails on its payments call since the 14:02 deploy.',
  encrypted_content: null,
  signature: 'sig-compaction',
};

describe('a compacted response', () => {
  it('keeps the compaction block in raw, and reads no text from it', () => {
    const content = [compaction, { type: 'text', text: 'Reading the deploy log.' }];
    const response = fromMessage(message(content));
    expect(response.raw).toEqual(content);
    expect(response.text).toBe('Reading the deploy log.');
    expect(response.toolCalls).toEqual([]);
  });

  it("adds a compaction iteration's tokens to the usage, and not a message iteration's", () => {
    const response = fromMessage(
      message([compaction], 'end_turn', {
        usage: {
          input_tokens: 23_000,
          output_tokens: 1_000,
          cache_read_input_tokens: 2_000,
          cache_creation_input_tokens: 0,
          iterations: [
            {
              type: 'compaction',
              input_tokens: 180_000,
              output_tokens: 3_500,
              cache_read_input_tokens: 40_000,
              cache_creation_input_tokens: 500,
            },
            { type: 'message', input_tokens: 23_000, output_tokens: 1_000 },
          ],
        },
      }),
    );
    expect(response.usage).toEqual({
      inputTokens: 23_000 + 2_000 + 180_000 + 40_000 + 500,
      outputTokens: 4_500,
      cacheReadTokens: 42_000,
      cacheWriteTokens: 500,
    });
  });

  it('reports cache counts from an iteration when the top level has none', () => {
    const response = fromMessage(
      message([compaction], 'end_turn', {
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          iterations: [
            {
              type: 'compaction',
              input_tokens: 100,
              output_tokens: 20,
              cache_read_input_tokens: 7,
            },
          ],
        },
      }),
    );
    expect(response.usage).toEqual({ inputTokens: 117, outputTokens: 25, cacheReadTokens: 7 });
  });

  it('leaves the usage as it was with no iterations, or only a message one', () => {
    for (const iterations of [undefined, null, [], [{ type: 'message', input_tokens: 10 }]]) {
      const usage = { input_tokens: 10, output_tokens: 5 };
      const response = fromMessage(
        message([], 'end_turn', {
          usage: iterations === undefined ? usage : { ...usage, iterations },
        }),
      );
      expect(response.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    }
  });

  it.each<[string, unknown, RegExp]>([
    ['iterations that are not a list', { count: 1 }, /usage.iterations isn't a list/],
    [
      'a compaction iteration with bad tokens',
      [{ type: 'compaction', input_tokens: -1, output_tokens: 0 }],
      /usage.iterations\[0\].input_tokens isn't a non-negative integer/,
    ],
    [
      'a compaction iteration with bad cache tokens',
      [{ type: 'message' }, { type: 'compaction', cache_read_input_tokens: 1.5 }],
      /usage.iterations\[1\].cache_read_input_tokens/,
    ],
  ])('is a ModelError for %s', (_, iterations, error) => {
    const bad = message([], 'end_turn', {
      usage: { input_tokens: 1, output_tokens: 1, iterations: iterations as unknown[] },
    });
    expect(() => fromMessage(bad)).toThrow(ModelError);
    expect(() => fromMessage(bad)).toThrow(error);
  });

  it('reads a compaction stop as paused, so the run sends it straight back', () => {
    expect(fromMessage(message([compaction], 'compaction')).stop).toBe('paused');
  });
});

const settings: RequestSettings = {
  model: 'claude-opus-5-5',
  maxTokens: 16_000,
  effort: 'high',
  fallbacks: 'default',
  cache: true,
  serverTools: [],
  context: { compact: { type: 'compact_20260112' } },
};

describe('a transcript with a compaction block', () => {
  it('maps the same on every later call, so each request is a prefix of the next', () => {
    const compacted = fromMessage(
      message(
        [
          compaction,
          { type: 'tool_use', id: 'toolu_2', name: 'read_log', input: { service: 'payments' } },
        ],
        'tool_use',
      ),
    );
    const second = fromMessage(
      message(
        [{ type: 'tool_use', id: 'toolu_3', name: 'read_log', input: { service: 'deploys' } }],
        'tool_use',
      ),
    );
    const turns: ModelRequest['transcript'] = [
      { role: 'user', text: 'Checkout is down.' },
      { role: 'assistant', response: compacted },
      { role: 'toolResults', results: [{ callId: 'toolu_2', result: { ok: true, output: 'x' } }] },
      { role: 'assistant', response: second },
      { role: 'toolResults', results: [{ callId: 'toolu_3', result: { ok: true, output: 'y' } }] },
    ];
    const requests = [3, 5].map((n) =>
      toParams({ ...request, transcript: turns.slice(0, n) }, settings),
    );
    const [earlier, later] = requests;
    expect(later?.messages.slice(0, 3)).toEqual(earlier?.messages);
    // The very array the response kept, block for block, so nothing in it can drift.
    expect(earlier?.messages[1]?.content).toBe(compacted.raw);
    expect(later?.messages[1]?.content).toBe(compacted.raw);
    // Everything else about the request is the same too.
    expect({ ...later, messages: [] }).toEqual({ ...earlier, messages: [] });
  });
});

describe('a run on anthropicModel with server-side compaction', () => {
  it('journals the compaction block verbatim, and sends it back unchanged on every later call', async () => {
    const kit = createTestKit();
    const compacted = [
      compaction,
      { type: 'text', text: 'Reading the payments log.' },
      { type: 'tool_use', id: 'toolu_2', name: 'read_log', input: { service: 'payments' } },
    ];
    const client = fakeClient(
      message(compacted, 'tool_use', {
        usage: {
          input_tokens: 2_000,
          output_tokens: 100,
          iterations: [
            { type: 'compaction', input_tokens: 150_000, output_tokens: 3_000 },
            { type: 'message', input_tokens: 2_000, output_tokens: 100 },
          ],
        },
      }),
      message(
        [{ type: 'tool_use', id: 'toolu_3', name: 'read_log', input: { service: 'deploys' } }],
        'tool_use',
      ),
      message([{ type: 'text', text: 'The 14:02 deploy broke payments.' }]),
    );
    const readLog = tool({
      name: 'read_log',
      description: 'Reads a log.',
      input: { type: 'object' },
      idempotent: true,
      run: () => Promise.resolve('502 upstream'),
    });
    const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
    const a = agent({
      name: 'triage',
      model: anthropicModel({ client, cache: true, contextManagement: { compact: true } }),
      system: 'You triage.',
      tools: [readLog],
      persistence,
      clock: () => kit.scheduler.now(),
    });
    const reporter = kit.probe<RunReport>('desk');
    kit.system.spawn(
      a.run('incident-1', { input: 'Checkout is down.', reportTo: reporter.ref }),
      'run',
    );
    await kit.settle();

    const report = reporter.expectMessage();
    expect(report).toMatchObject({ outcome: 'completed' });
    expect(client.calls).toHaveLength(3);
    for (const call of client.calls) {
      expect(call.params.betas).toContain(COMPACTION_BETA);
      expect(call.params.context_management).toEqual({ edits: [{ type: 'compact_20260112' }] });
    }
    const [, second, third] = client.calls.map((c) => c.params.messages);
    expect(second?.[1]).toEqual({ role: 'assistant', content: compacted });
    // The cached prefix holds: the third request begins with the second's messages, unchanged.
    expect(third?.slice(0, second?.length)).toEqual(second);

    const events = (await persistence.journal.read(a.persistenceId('incident-1'), 1, 100)).map(
      (e) => e.event as RunEvent,
    );
    const responded = events.filter((e) => e.type === 'modelResponded');
    expect(responded[0]).toMatchObject({
      response: { raw: compacted, usage: { inputTokens: 152_000, outputTokens: 3_100 } },
    });
    await kit.shutdown();
  });
});
