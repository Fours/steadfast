import { describe, expect, it } from 'vitest';
import { ModelError, type ModelCallOptions, type ModelRequest } from '../../src/index.ts';
import { callTool, callTools, pause, say, scriptedModel } from '../../src/testkit/index.ts';

const signal = new AbortController().signal;

function request(text: string): ModelRequest {
  return { system: 'You test.', transcript: [{ role: 'user', text }], tools: [] };
}

describe('scriptedModel', () => {
  it('answers each call with the next entry, in order', async () => {
    const first = callTool('read_log', { service: 'checkout', lines: 50 });
    const second = say('The cause is a bad deploy.');
    const model = scriptedModel([first, second]);
    expect(await model.call(request('a'), { signal })).toBe(first);
    expect(await model.call(request('b'), { signal })).toBe(second);
  });

  it('records every request in order', async () => {
    const model = scriptedModel([say('one'), say('two')]);
    const a = request('a');
    const b = request('b');
    await model.call(a, { signal });
    await model.call(b, { signal });
    expect(model.requests).toEqual([a, b]);
    expect(model.requests[0]).toBe(a);
  });

  it('answers a function entry from the request and the call number', async () => {
    const model = scriptedModel([
      say('first'),
      (req, call) => say(`call ${String(call)} saw ${String(req.transcript.length)} turn`),
      async () => Promise.resolve(say('async')),
    ]);
    await model.call(request('a'), { signal });
    expect((await model.call(request('b'), { signal })).text).toBe('call 2 saw 1 turn');
    expect((await model.call(request('c'), { signal })).text).toBe('async');
  });

  it('answers every compacting call from its summary, which takes no entry', async () => {
    const seen: ModelCallOptions[] = [];
    const model = scriptedModel([say('first'), (_req, call) => say(`entry call ${String(call)}`)], {
      summary: (req, options) => {
        seen.push(options);
        return say(`summary at ${String(options.step)} of ${String(req.transcript.length)}`);
      },
    });
    const pieces: string[] = [];
    expect((await model.call(request('a'), { signal, step: 1 })).text).toBe('first');
    const summarizing = {
      signal,
      step: 2,
      compacting: true as const,
      onText: (t: string) => pieces.push(t),
    };
    expect((await model.call(request('b'), summarizing)).text).toBe('summary at 2 of 1');
    expect(seen).toEqual([summarizing]);
    expect(pieces).toEqual(['summary ', 'at ', '2 ', 'of ', '1']);
    // The entry's call number counts only the calls that took an entry.
    expect((await model.call(request('c'), { signal, step: 2 })).text).toBe('entry call 2');
    expect((await model.call(request('d'), { signal, compacting: true })).text).toBe(
      'summary at undefined of 1',
    );
    expect(model.requests.map((r) => r.transcript[0])).toEqual(
      ['a', 'b', 'c', 'd'].map((text) => ({ role: 'user', text })),
    );
    await expect(model.call(request('e'), { signal })).rejects.toThrow(
      'scriptedModel: call 3, but the script has 2 entries',
    );
  });

  it('answers compacting calls with a summary that is a response, and from the script without one', async () => {
    const summary = say('So far, so good.');
    const model = scriptedModel([say('step')], { summary });
    expect(await model.call(request('a'), { signal, compacting: true })).toBe(summary);
    expect(await model.call(request('b'), { signal, compacting: true })).toBe(summary);
    expect((await model.call(request('c'), { signal })).text).toBe('step');

    const plain = scriptedModel([say('taken by the summary')]);
    expect((await plain.call(request('a'), { signal, compacting: true })).text).toBe(
      'taken by the summary',
    );
  });

  it('refuses a summary that is neither a response nor a function', () => {
    for (const summary of [null, 'a summary', 1]) {
      expect(() => scriptedModel([], { summary: summary as never })).toThrow(
        'scriptedModel: summary must be a response or a function',
      );
    }
  });

  it('throws a ModelError that is not retryable past the end of its script, and records the call', async () => {
    const model = scriptedModel([say('only')]);
    await model.call(request('a'), { signal });
    const error: unknown = await model.call(request('b'), { signal }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelError);
    expect((error as ModelError).retryable).toBe(false);
    expect((error as ModelError).message).toBe(
      'scriptedModel: call 2, but the script has 1 entries',
    );
    expect(model.requests).toHaveLength(2);
  });

  it('is not changed by edits to the script array after it is made', async () => {
    const script = [say('kept')];
    const model = scriptedModel(script);
    script.length = 0;
    expect((await model.call(request('a'), { signal })).text).toBe('kept');
  });

  it('is named scripted unless given a name', () => {
    expect(scriptedModel([]).name).toBe('scripted');
    expect(scriptedModel([], { name: 'scripted:triage' }).name).toBe('scripted:triage');
  });
});

describe('responses', () => {
  it('say ends the turn with its text, no calls and no usage', () => {
    expect(say('Done.')).toEqual({
      stop: 'endTurn',
      text: 'Done.',
      toolCalls: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      model: 'scripted',
      raw: { scripted: { stop: 'endTurn', text: 'Done.', toolCalls: [] } },
    });
  });

  it('say takes usage and the answering model', () => {
    const response = say('Done.', { usage: { inputTokens: 10, outputTokens: 5 }, model: 'm' });
    expect(response.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(response.model).toBe('m');
  });

  it('callTool asks for one call, with a default id and optional text', () => {
    const response = callTool('read_log', { service: 'checkout' }, { text: 'Looking.' });
    expect(response.stop).toBe('toolUse');
    expect(response.text).toBe('Looking.');
    expect(response.toolCalls).toEqual([
      { id: 'read_log_1', name: 'read_log', input: { service: 'checkout' } },
    ]);
    expect(response.raw).toEqual({
      scripted: { stop: 'toolUse', text: 'Looking.', toolCalls: response.toolCalls },
    });
    expect(callTool('read_log', null, { id: 'toolu_01' }).toolCalls[0]?.id).toBe('toolu_01');
  });

  it('callTools asks for several calls in order, numbering each tool from 1', () => {
    const response = callTools([
      { name: 'read_log', input: { service: 'checkout' } },
      { name: 'query_metrics', input: { metric: 'errors' } },
      { name: 'read_log', input: { service: 'payments' } },
    ]);
    expect(response.toolCalls.map((c) => c.id)).toEqual([
      'read_log_1',
      'query_metrics_1',
      'read_log_2',
    ]);
  });

  it('gives default ids the step it answers at, and keeps ids given by hand', async () => {
    const built = callTools([
      { name: 'read_log', input: { service: 'checkout' } },
      { name: 'query_metrics', input: { metric: 'errors' }, id: 'toolu_01' },
      { name: 'read_log', input: { service: 'payments' } },
    ]);
    const model = scriptedModel([built, built, built]);
    const at3 = await model.call(request('a'), { signal, step: 3 });
    expect(at3.toolCalls.map((c) => c.id)).toEqual(['read_log_3_1', 'toolu_01', 'read_log_3_2']);
    expect(at3.raw).toEqual({
      scripted: { stop: 'toolUse', text: '', toolCalls: at3.toolCalls },
    });
    // Called directly, with no step, it answers as it was built.
    expect(await model.call(request('b'), { signal })).toBe(built);
    // A response with no default ids is the one built.
    const given = callTool('read_log', null, { id: 'toolu_02' });
    expect(await scriptedModel([given]).call(request('c'), { signal, step: 2 })).toBe(given);
    expect(built.toolCalls.map((c) => c.id)).toEqual(['read_log_1', 'toolu_01', 'read_log_2']);
  });

  it('fails a step, not retryably, when a default id is one given by hand', async () => {
    const response = callTools([
      { name: 'read_log', input: 1 },
      { name: 'read_log', input: 2, id: 'read_log_4_1' },
    ]);
    const call = scriptedModel([response]).call(request('a'), { signal, step: 4 });
    await expect(call).rejects.toThrow(ModelError);
    await expect(call).rejects.toMatchObject({ retryable: false });
    await expect(call).rejects.toThrow(/at step 4 is one given by hand/);
  });

  it('callTools throws on no calls and on duplicate ids', () => {
    expect(() => callTools([])).toThrow(RangeError);
    expect(() =>
      callTools([
        { name: 'a', input: 1, id: 'x' },
        { name: 'b', input: 2, id: 'x' },
      ]),
    ).toThrow(/unique/);
  });

  it("streams each response's text a word at a time, in order, before it answers", async () => {
    const text = '  Two  spaces,\na newline, and a tail. ';
    const model = scriptedModel([say(text), async () => Promise.resolve(say('from a function'))]);
    const pieces: string[] = [];
    const onText = (piece: string) => {
      pieces.push(piece);
    };
    const first = await model.call(request('a'), { signal, onText });
    expect(pieces).toEqual(['  Two  ', 'spaces,\n', 'a ', 'newline, ', 'and ', 'a ', 'tail. ']);
    // The pieces are the text, exactly, and the response is whole.
    expect(pieces.join('')).toBe(text);
    expect(first.text).toBe(text);
    pieces.length = 0;
    await model.call(request('b'), { signal, onText });
    expect(pieces).toEqual(['from ', 'a ', 'function']);
  });

  it('streams nothing for a response with no text', async () => {
    const model = scriptedModel([callTool('read_log', {}), pause()]);
    const pieces: string[] = [];
    const onText = (piece: string) => {
      pieces.push(piece);
    };
    await model.call(request('a'), { signal, onText });
    await model.call(request('b'), { signal, onText });
    expect(pieces).toEqual([]);
  });
});

describe('pause', () => {
  it('builds a paused response with no tool calls', () => {
    const paused = pause('Searching.', { usage: { inputTokens: 3, outputTokens: 4 } });
    expect(paused).toMatchObject({
      stop: 'paused',
      text: 'Searching.',
      toolCalls: [],
      usage: { inputTokens: 3, outputTokens: 4 },
      model: 'scripted',
    });
    expect(pause().text).toBe('');
  });
});
