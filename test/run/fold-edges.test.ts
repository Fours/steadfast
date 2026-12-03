// Milestone 6, T4: the fold and what it derives, at the edges real runs rarely reach (decision
// 0029). Each test here kills mutants that the run tests let survive: events for another step, a
// response that stops for one reason with tool calls for another, fields that must be missing
// rather than `undefined`, and the approval checks' inputs that no scripted run sends.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { describe, expect, it } from 'vitest';
import {
  agent,
  delegate,
  tool,
  type JsonValue,
  type ModelResponse,
  type RunEvent,
  type RunState,
  type Tool,
  type ToolCall,
} from '../../src/index.ts';
import { checkApprovals, denied, isWaiting, pendingApprovals } from '../../src/run/approvals.ts';
import { deadlinePassed } from '../../src/run/budget.ts';
import { initialState, onEvent, outcomeOf } from '../../src/run/state.ts';
import { say, scriptedModel } from '../../src/testkit/index.ts';
import { VERSION } from '../../src/version.ts';

const fold = (events: readonly RunEvent[], from: RunState = initialState): RunState =>
  events.reduce(onEvent, from);

function response(
  calls: readonly ToolCall[],
  stop: ModelResponse['stop'] = 'toolUse',
): ModelResponse {
  return {
    stop,
    text: '',
    toolCalls: calls,
    usage: { inputTokens: 1, outputTokens: 1 },
    model: 'scripted',
    raw: null,
  };
}

const call = (id: string, name = 'page', input: JsonValue = {}): ToolCall => ({ id, name, input });

const started: RunEvent = {
  type: 'runStarted',
  agent: 'triage',
  input: 'go',
  model: 'scripted',
  startedAt: 0,
};

const responded = (step: number, calls: readonly ToolCall[]): RunEvent => ({
  type: 'modelResponded',
  step,
  response: response(calls),
});

const requested = (step: number, callId: string, timeoutMs?: number): RunEvent => ({
  type: 'approvalRequested',
  runId: 'r',
  step,
  callId,
  tool: 'page',
  input: {},
  requestedAt: 5,
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

const decided = (step: number, callId: string, approved = true): RunEvent => ({
  type: 'approvalDecided',
  step,
  callId,
  approved,
  by: 'kyle',
  decidedAt: 9,
});

const finished = (callId: string, usage?: { inputTokens: number; outputTokens: number }) =>
  ({
    type: 'toolFinished',
    step: 1,
    callId,
    result: { ok: true, output: callId },
    ...(usage === undefined ? {} : { usage }),
  }) satisfies RunEvent;

describe('the fold, at its edges', () => {
  it('leaves out a version, a timeout and nothing else when the events have none', () => {
    const state = fold([started, responded(1, [call('a')]), requested(1, 'a')]);
    expect(state).not.toHaveProperty('version');
    expect(state.approvals['a']).not.toHaveProperty('timeoutMs');
    expect(state.approvals['a']).toStrictEqual({ status: 'waiting', requestedAt: 5 });
  });

  it('ends a run on a response that stops for another reason, even with tool calls in it', () => {
    const state = fold([
      started,
      { type: 'modelResponded', step: 1, response: response([call('a')], 'endTurn') },
    ]);
    expect(state.pending).toEqual({ kind: 'none' });
  });

  it('fails a run whose model stopped to use a tool and called none', () => {
    expect(outcomeOf('toolUse')).toBe('failed');
  });

  it('ignores an approval asked or decided for another step, or for a call nobody asked about', () => {
    const asked = fold([started, responded(1, [call('a'), call('b')]), requested(1, 'a', 50)]);
    expect(onEvent(asked, requested(2, 'b'))).toBe(asked);
    expect(onEvent(asked, decided(2, 'a'))).toBe(asked);
    expect(onEvent(asked, decided(1, 'b'))).toBe(asked);
  });

  it('decides one call without touching the others waiting', () => {
    const state = fold([
      started,
      responded(1, [call('a'), call('b')]),
      requested(1, 'a', 50),
      requested(1, 'b'),
      decided(1, 'a', false),
    ]);
    expect(state.approvals).toStrictEqual({
      a: { status: 'denied', requestedAt: 5, timeoutMs: 50 },
      b: { status: 'waiting', requestedAt: 5 },
    });
  });

  it('counts no usage for a result it isn’t waiting on', () => {
    const state = fold([started, responded(1, [call('a')])]);
    expect(onEvent(state, finished('z', { inputTokens: 100, outputTokens: 100 }))).toBe(state);
  });

  describe('a closed sub-run’s report (0028)', () => {
    const closed = (callId: string, inputTokens = 5): RunEvent => ({
      type: 'subRunClosed',
      callId,
      runId: `r/1.0`,
      usage: { inputTokens, outputTokens: 2, cacheReadTokens: 1 },
    });
    const cancelled: RunEvent = { type: 'runFinished', outcome: 'cancelled', text: 'Cancelled' };
    const closing = () => fold([started, responded(1, [call('a'), call('b')]), cancelled]);

    it('counts its usage in the tree’s, not the run’s, and stops closing it', () => {
      const before = closing();
      expect(before.unfinished).toEqual(['a', 'b']);
      const after = onEvent(before, closed('b'));
      expect(after.unfinished).toEqual(['a']);
      expect(after.treeUsage).toEqual({ inputTokens: 6, outputTokens: 3, cacheReadTokens: 1 });
      expect(after.usage).toEqual(before.usage);
      expect(after.phase).toBe('finished');
      expect(after.outcome).toBe('cancelled');
      expect(onEvent(after, closed('a', 10)).unfinished).toEqual([]);
    });

    it('changes nothing for a call the run isn’t closing, or before it has finished', () => {
      const state = closing();
      expect(onEvent(state, closed('z'))).toBe(state);
      const running = fold([started, responded(1, [call('a')])]);
      expect(onEvent(running, closed('a'))).toBe(running);
      // Once counted, a second report of the same sub-run counts nothing.
      const once = onEvent(state, closed('a'));
      expect(onEvent(once, closed('a'))).toBe(once);
    });
  });

  it('puts a later step’s results in its own calls’ order, whichever finished first', () => {
    const state = fold([
      started,
      responded(1, [call('a')]),
      finished('a'),
      responded(2, [call('b'), call('c')]),
      { ...finished('c'), step: 2 },
      { ...finished('b'), step: 2 },
    ]);
    const last = state.transcript.at(-1);
    expect(last?.role === 'toolResults' ? last.results.map((r) => r.callId) : []).toEqual([
      'b',
      'c',
    ]);
  });

  it('refuses an event it doesn’t know with the whole message', () => {
    const unknown = { type: 'contextCompacted' } as unknown as RunEvent;
    expect(() => fold([{ ...started, version: '1.1.0' }, unknown])).toThrow(
      new Error(
        `Steadfast ${VERSION} can't fold this run's journal: it has an event of type ` +
          `"contextCompacted", which ${VERSION} doesn't know, in a run started by Steadfast ` +
          `1.1.0. A journal from a newer version can't be read by an older one.`,
      ),
    );
  });
});

/** A tool the approval checks can ask about, with a schema that wants `{ team: string }`. */
function page(needsApproval: Tool['needsApproval']): Tool {
  return tool({
    name: 'page',
    description: 'Page someone.',
    input: { type: 'object', required: ['team'] },
    parse: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) =>
          typeof value === 'object' &&
          value !== null &&
          typeof (value as { team?: unknown }).team === 'string'
            ? { value: value as JsonValue }
            : { issues: [{ message: 'team must be a string' }] },
      },
    },
    needsApproval,
    run: () => Promise.resolve(null),
  });
}

const tools = (...list: Tool[]): ReadonlyMap<string, Tool> => new Map(list.map((t) => [t.name, t]));

describe('which calls need approval', () => {
  it('asks about nothing in a response that doesn’t want tools, or with no tool that might ask', () => {
    const ask = tools(page(true));
    expect(checkApprovals(ask, response([call('a', 'page', { team: 'x' })], 'endTurn'))).toBe(
      undefined,
    );
    // An unknown tool, and one that never asks, even with an input it would refuse.
    expect(checkApprovals(ask, response([call('a', 'unknown')]))).toBe(undefined);
    expect(checkApprovals(tools(page(false)), response([call('a', 'page', 7)]))).toBe(undefined);
    // Arguments the adapter couldn't read are an error result, never a question.
    const unreadable = { ...call('a', 'page', { team: 'x' }), inputError: 'Not JSON' };
    expect(checkApprovals(ask, response([unreadable]))).toBe(undefined);
  });

  it('reports an input its tool refuses, and asks about one it takes', async () => {
    const results = await checkApprovals(
      tools(page(true)),
      response([call('a', 'page', { team: 3 }), call('b', 'page', { team: 'x' })]),
    );
    expect(results).toEqual([
      { callId: 'a', invalid: expect.stringContaining('team must be a string') as string },
      { callId: 'b', ask: true },
    ]);
  });

  it('asks about a delegation only when its input has a task as a string', async () => {
    const child = agent({
      name: 'child',
      model: scriptedModel([say('done')]),
      system: '',
      persistence: inMemoryPersistence(),
    });
    const d = delegate(child, { name: 'hand_off', description: 'Hand off.', needsApproval: true });
    const inputs: JsonValue[] = [
      null,
      [],
      'task',
      {},
      { task: 7 },
      [{ task: 'x' }] as JsonValue,
      { task: 'x' },
    ];
    const results = await checkApprovals(
      tools(d),
      response(inputs.map((input, i) => call(String(i), 'hand_off', input))),
    );
    expect(results).toEqual([{ callId: '6', ask: true }]);
  });

  it('tells the model who denied a call, and says so when they left no note', () => {
    expect(denied('kyle', undefined)).toBe('A person denied this call. kyle: (no note)');
  });
});

describe('what a run is waiting on', () => {
  const twoSteps = fold([
    started,
    responded(1, [call('a')]),
    finished('a'),
    responded(2, [call('b')]),
    requested(2, 'b', 30),
  ]);

  it('lists the current step’s calls, with a timeout only when one was asked for', () => {
    expect(pendingApprovals(twoSteps, 'r')).toStrictEqual([
      { runId: 'r', step: 2, callId: 'b', tool: 'page', input: {}, requestedAt: 5, timeoutMs: 30 },
    ]);
    const untimed = fold([started, responded(1, [call('a')]), requested(1, 'a')]);
    expect(pendingApprovals(untimed, 'r')).toStrictEqual([
      { runId: 'r', step: 1, callId: 'a', tool: 'page', input: {}, requestedAt: 5 },
    ]);
  });

  it('waits only in a running run that is waiting on its tools', () => {
    expect(isWaiting(twoSteps, 'b')).toBe(true);
    expect(isWaiting({ ...twoSteps, phase: 'finished' }, 'b')).toBe(false);
    expect(isWaiting({ ...twoSteps, pending: { kind: 'model' } }, 'b')).toBe(false);
    expect(isWaiting(twoSteps, 'a')).toBe(false);
  });
});

describe('a deadline passed', () => {
  const budget = { maxSteps: 5, maxAttemptsPerStep: 3, maxDepth: 2 };

  it('names the deadline the run was started with when its own budget has none', () => {
    expect(deadlinePassed(budget, { deadlineAt: 400 }, 0).text).toBe(
      'The run passed the deadline it was started with, at 400 ms.',
    );
  });

  it('names the run’s own deadline when it’s the earlier one', () => {
    expect(deadlinePassed({ ...budget, deadlineMs: 300 }, { deadlineAt: 400 }, 0).text).toBe(
      'The run passed its deadline of 300 ms.',
    );
    expect(deadlinePassed({ ...budget, deadlineMs: 300 }, { deadlineAt: 200 }, 0).text).toBe(
      'The run passed the deadline it was started with, at 200 ms.',
    );
  });
});
