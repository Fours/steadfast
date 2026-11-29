// Milestone 4, T3: the pure comparisons a replay finds its divergences with.

import { describe, expect, it } from 'vitest';
import {
  departureDivergence,
  endingChange,
  sameJson,
  toolsChange,
  transcriptDeparture,
} from '../../src/evals/compare.ts';
import type { ToolSpec, Turn } from '../../src/index.ts';
import { callTool } from '../../src/testkit/index.ts';

const spec = (name: string, description = `${name}.`): ToolSpec => ({
  name,
  description,
  input: { type: 'object' },
});

describe('sameJson', () => {
  it('ignores the order of keys, and nothing else', () => {
    expect(sameJson({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
  });
});

describe('transcriptDeparture', () => {
  const asked: Turn = {
    role: 'assistant',
    response: callTool('echo', { said: 'hi' }, { id: 'c1' }),
  };
  const results = (output: string): Turn => ({
    role: 'toolResults',
    results: [{ callId: 'c1', result: { ok: true, output } }],
  });

  it('names the call whose result differs, and the tool it called', () => {
    const recorded = [{ role: 'user', text: 'Go.' } as Turn, asked, results('hi')];
    expect(transcriptDeparture(recorded, recorded)).toBeUndefined();
    const departure = transcriptDeparture(recorded, [recorded[0] as Turn, asked, results('ho')]);
    expect(departure).toEqual({
      turn: 2,
      call: {
        callId: 'c1',
        tool: 'echo',
        recorded: { ok: true, output: 'hi' },
        now: { ok: true, output: 'ho' },
      },
    });
    expect(departure && departureDivergence(departure)).toMatchObject({
      kind: 'toolResult',
      message: 'echo returned a different result',
    });
  });

  it('names only the turn when it isn’t a call’s result', () => {
    const recorded: Turn[] = [{ role: 'user', text: 'Go.' }];
    const departure = transcriptDeparture(recorded, [{ role: 'user', text: 'Stop.' }]);
    expect(departure).toEqual({ turn: 0 });
    expect(departure && departureDivergence(departure)).toEqual({
      kind: 'transcript',
      message: 'the transcript differs at turn 0',
      turn: 0,
    });
    // A batch whose calls differ, rather than their results.
    const other: Turn = { role: 'toolResults', results: [] };
    expect(transcriptDeparture([asked, results('hi')], [asked, other])).toEqual({ turn: 1 });
    expect(transcriptDeparture(recorded, [...recorded, asked])).toEqual({ turn: 1 });
  });
});

describe('toolsChange', () => {
  const tools = [spec('a'), spec('b')];

  it('says what changed first', () => {
    expect(toolsChange(tools, tools)).toBeUndefined();
    expect(toolsChange(tools, [spec('a')])).toMatchObject({ change: 'removed', tool: 'b' });
    expect(toolsChange(tools, [...tools, spec('c')])).toEqual({
      kind: 'tools',
      message: 'the agent has a new tool, c',
      change: 'added',
      tool: 'c',
    });
    expect(toolsChange(tools, [spec('a', 'Other.'), spec('b')])).toMatchObject({
      change: 'description',
      tool: 'a',
    });
    const typed = { ...spec('b'), input: { type: 'object', required: ['x'] } } as ToolSpec;
    expect(toolsChange(tools, [spec('a'), typed])).toEqual({
      kind: 'tools',
      message: "b's input schema has changed",
      change: 'input',
      tool: 'b',
    });
    expect(toolsChange(tools, [spec('b'), spec('a')])).toEqual({
      kind: 'tools',
      message: 'the tools are in another order',
      change: 'order',
    });
  });
});

describe('endingChange', () => {
  const done = { outcome: 'completed', text: 'Done.' } as const;

  it('tells a budget from any other ending', () => {
    expect(endingChange(done, done)).toBeUndefined();
    expect(endingChange(done, undefined)).toEqual({
      kind: 'ending',
      message: 'the run no longer finishes',
      recorded: done,
    });
    expect(endingChange(done, { outcome: 'tokensExceeded', text: 'Out.' })).toMatchObject({
      kind: 'budget',
      message: 'the run now stops on its budget: Out.',
    });
    expect(endingChange(done, { outcome: 'completed', text: 'Other.' })).toMatchObject({
      kind: 'ending',
      message: 'the run still ends completed, but with other text',
    });
    expect(endingChange(done, { outcome: 'refused', text: 'No.' })).toMatchObject({
      message: 'the run now ends refused, not completed',
    });
    expect(endingChange(undefined, { outcome: 'refused', text: 'No.' })).toEqual({
      kind: 'ending',
      message: 'the run now ends refused, where its recording never ended',
      now: { outcome: 'refused', text: 'No.' },
    });
  });
});
