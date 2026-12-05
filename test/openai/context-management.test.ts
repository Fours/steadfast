// Server-side compaction on the Responses API (decision 0032): the option on every request, and a
// compaction item journaled and sent back as it came, with everything before it.

import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelRequest, RunEvent } from '../../src/index.ts';
import { fromResponse } from '../../src/openai/mapping.ts';
import {
  openaiModel,
  type OpenAIContextManagement,
  type OpenAIModelOptions,
} from '../../src/openai/index.ts';
import {
  journalOf,
  makeAgent,
  recordedPersistence,
  recordingTool,
  startRun,
  type Recorded,
} from '../run/helpers.ts';
import { callItem, fakeClient, reasoningItem, response, textItem } from './fake-client.ts';

const request: ModelRequest = {
  system: 'You triage.',
  transcript: [{ role: 'user', text: 'Checkout is down.' }],
  tools: [],
};

/** A compaction item, as the Responses API sends one. */
const compaction = { type: 'compaction', id: 'cmp_1', encrypted_content: 'enc-compacted' };

describe('openaiModel contextManagement', () => {
  it('sends nothing of it when it is left out', async () => {
    const client = fakeClient(response([textItem('ok')]));
    await openaiModel({ client, model: 'gpt-5.6' }).call(request, {
      signal: new AbortController().signal,
    });
    expect(client.calls[0]?.params).not.toHaveProperty('context_management');
  });

  it.each<[string, OpenAIContextManagement, unknown]>([
    ['compact: true', { compact: true }, [{ type: 'compaction' }]],
    ['no trigger', { compact: {} }, [{ type: 'compaction' }]],
    [
      'a trigger',
      { compact: { trigger: 200_000 } },
      [{ type: 'compaction', compact_threshold: 200_000 }],
    ],
  ])('sends context_management for %s, streamed or not', async (_, contextManagement, sent) => {
    for (const stream of [true, false]) {
      const client = fakeClient(response([textItem('ok')]));
      await openaiModel({ client, model: 'gpt-5.6', stream, contextManagement }).call(request, {
        signal: new AbortController().signal,
      });
      expect(client.calls[0]?.params.context_management).toEqual(sent);
      // Still stateless: compaction needs nothing kept on OpenAI's side.
      expect(client.calls[0]?.params.store).toBe(false);
    }
  });

  it.each<[string, unknown, RegExp]>([
    ['a list', [], /contextManagement must be an object/],
    ['null', null, /contextManagement must be an object/],
    ['an unknown key', { compact: true, clear: true }, /unknown option "clear"/],
    ['no compact', {}, /compact must be true or an object, got undefined/],
    ['compact false', { compact: false }, /compact must be true or an object/],
    ['an unknown compact key', { compact: { threshold: 2_000 } }, /unknown option "threshold"/],
    ['a trigger below 1,000', { compact: { trigger: 999 } }, /at least 1,000, got 999/],
    ['a fractional trigger', { compact: { trigger: 1_500.5 } }, /trigger must be an integer/],
  ])('throws when the model is made, for %s', (_, contextManagement, error) => {
    expect(() =>
      openaiModel({
        client: fakeClient(),
        model: 'gpt-5.6',
        contextManagement,
      } as OpenAIModelOptions),
    ).toThrow(error);
  });

  it('throws a RangeError for a trigger below the minimum', () => {
    expect(() =>
      openaiModel({
        client: fakeClient(),
        model: 'gpt-5.6',
        contextManagement: { compact: { trigger: 1 } },
      }),
    ).toThrow(RangeError);
  });

  it('keeps a compaction item in raw, and reads no text or tool call from it', () => {
    const output = [compaction, textItem('Reading the deploy log.')];
    const read = fromResponse(response(output));
    expect(read.raw).toEqual(output);
    expect(read).toMatchObject({ stop: 'endTurn', text: 'Reading the deploy log.', toolCalls: [] });
  });
});

describe('a run on openaiModel with server-side compaction', () => {
  let kit: TestKit;
  let recorded: Recorded;

  beforeEach(() => {
    kit = createTestKit();
    recorded = recordedPersistence(() => kit.scheduler.now());
  });

  afterEach(async () => {
    await kit.shutdown();
  });

  it('journals the compaction item verbatim, and sends it back with everything before it', async () => {
    const compacted = [
      compaction,
      reasoningItem('rs_2'),
      callItem('call_2', 'read_log', '{"service":"payments"}'),
    ];
    const client = fakeClient(
      response([callItem('call_1', 'read_log', '{"service":"checkout"}')]),
      response(compacted),
      response([textItem('The 14:02 deploy broke payments.')]),
    );
    const model = openaiModel({ client, model: 'gpt-5.6', contextManagement: { compact: true } });
    const readLog = recordingTool('read_log', () => Promise.resolve('502 upstream'));
    const a = makeAgent(kit, recorded.persistence, model, [readLog.tool]);
    const { reporter } = startRun(kit, a);
    await kit.settle();

    expect(reporter.expectMessage()).toMatchObject({ outcome: 'completed' });
    expect(client.calls).toHaveLength(3);
    for (const call of client.calls) {
      expect(call.params.context_management).toEqual([{ type: 'compaction' }]);
    }
    const [first, second, third] = client.calls.map((c) => c.params.input as unknown[]);
    // Append-only: each request begins with the one before it, unchanged, and nothing before the
    // compaction item is left out.
    expect(second?.slice(0, first?.length)).toEqual(first);
    expect(third?.slice(0, second?.length)).toEqual(second);
    expect(third?.slice(second?.length, (second?.length ?? 0) + 3)).toEqual(compacted);

    const responded = (await journalOf(recorded.persistence, a)).filter(
      (e): e is Extract<RunEvent, { type: 'modelResponded' }> => e.type === 'modelResponded',
    );
    expect(responded[1]?.response.raw).toEqual(compacted);
  });
});
