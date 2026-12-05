// Type tests: the checks happen in `npm run typecheck`, and vitest runs them as no-ops.
import Anthropic from '@anthropic-ai/sdk';
import { describe, expectTypeOf, it } from 'vitest';
import {
  anthropicModel,
  type AnthropicClient,
  type AnthropicCompaction,
  type AnthropicContextManagement,
  type AnthropicMessageStream,
  type AnthropicModelOptions,
  type AnthropicServerTool,
  type AnthropicToolResultClearing,
} from '../../src/anthropic/index.ts';
import type { Model } from '../../src/index.ts';

describe('anthropic types', () => {
  it('the real SDK client fits the structural client type, stream included', () => {
    expectTypeOf<Anthropic>().toExtend<AnthropicClient>();
    expectTypeOf<Anthropic['beta']['messages']['stream']>().toExtend<
      AnthropicClient['beta']['messages']['stream']
    >();
    // The SDK's stream object fits the members the adapter uses.
    expectTypeOf<
      ReturnType<Anthropic['beta']['messages']['stream']>
    >().toExtend<AnthropicMessageStream>();
    // Constructed without calling it: the type is what's under test.
    const make = () => anthropicModel({ client: new Anthropic({ apiKey: 'unused' }) });
    expectTypeOf(make).returns.toEqualTypeOf<Model>();
  });

  it('options are typed', () => {
    expectTypeOf<AnthropicModelOptions['fallbacks']>().toEqualTypeOf<
      'default' | false | undefined
    >();
    expectTypeOf<AnthropicModelOptions['effort']>().toEqualTypeOf<
      'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined
    >();
    expectTypeOf<AnthropicModelOptions['stream']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<AnthropicModelOptions['serverTools']>().toEqualTypeOf<
      readonly AnthropicServerTool[] | undefined
    >();
    const bad = () =>
      // @ts-expect-error: a client without beta.messages.create doesn't fit.
      anthropicModel({ client: { messages: { create: () => Promise.resolve() } } });
    expectTypeOf(bad).toBeFunction();
    const noStream = (create: Anthropic['beta']['messages']['create']) =>
      // @ts-expect-error: a client without beta.messages.stream doesn't fit.
      anthropicModel({ client: { beta: { messages: { create } } } });
    expectTypeOf(noStream).toBeFunction();
    const untyped = () =>
      // @ts-expect-error: a server tool needs a type.
      anthropicModel({ client: new Anthropic({ apiKey: 'unused' }), serverTools: [{ name: 'x' }] });
    expectTypeOf(untyped).toBeFunction();
  });

  it('context management is typed', () => {
    expectTypeOf<AnthropicModelOptions['contextManagement']>().toEqualTypeOf<
      AnthropicContextManagement | undefined
    >();
    expectTypeOf<AnthropicContextManagement['compact']>().toEqualTypeOf<
      true | AnthropicCompaction | undefined
    >();
    expectTypeOf<AnthropicContextManagement['clearToolResults']>().toEqualTypeOf<
      true | AnthropicToolResultClearing | undefined
    >();
    const client = new Anthropic({ apiKey: 'unused' });
    const fine = () =>
      anthropicModel({
        client,
        contextManagement: {
          compact: { trigger: 100_000, instructions: 'Keep the quotes.' },
          clearToolResults: { keep: { type: 'tool_uses', value: 5 } },
        },
      });
    expectTypeOf(fine).returns.toEqualTypeOf<Model>();
    const off = () =>
      // @ts-expect-error: compact is true or settings, never false.
      anthropicModel({ client, contextManagement: { compact: false } });
    expectTypeOf(off).toBeFunction();
    const typed = () =>
      // @ts-expect-error: the adapter sets clearing's type.
      anthropicModel({ client, contextManagement: { clearToolResults: { type: 'x' } } });
    expectTypeOf(typed).toBeFunction();
    const stringTrigger = () =>
      // @ts-expect-error: a trigger is a number of tokens.
      anthropicModel({ client, contextManagement: { compact: { trigger: '100000' } } });
    expectTypeOf(stringTrigger).toBeFunction();
  });
});
