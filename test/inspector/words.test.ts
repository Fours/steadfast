// T4: the run view's words. A run's status reads as what it's doing, through faults, an approval
// and its end, and each event says what it changed, which the scrubbed view marks.

import { afterEach, describe, expect, it } from 'vitest';
import { createRunStore } from '../../inspector/src/store/store.ts';
import {
  changeOf,
  eventTime,
  OUTCOME_WORDS,
  resultWords,
  statusOf,
  timeOf,
  tokensOf,
} from '../../inspector/src/words.ts';
import { onceAFrame } from '../../inspector/src/frame.ts';
import { readRun, type RunEvent, type TimelineStep } from '../../src/index.ts';
import type { IncidentDemo } from '../../demo/src/domain/incident-demo.ts';
import { approveAll, finishedIn, testDemo, until } from '../demo/helpers.ts';

const demos: IncidentDemo[] = [];

afterEach(async () => {
  for (const demo of demos.splice(0)) await demo.dispose();
});

describe('statusOf', () => {
  it('reads as what each run is doing, from start to end', async () => {
    const { demo, events } = testDemo();
    demos.push(demo);
    const store = createRunStore({
      agents: [demo.readers.triage, demo.readers.analyst],
      read: (agent, runId, upTo) => readRun(agent, runId, upTo === undefined ? {} : { upTo }),
    });
    const seen = new Map<string, string[]>();
    store.subscribe(() => {
      for (const run of store.view().runs) {
        const said = seen.get(run.agent) ?? [];
        const status = statusOf(run);
        if (said.at(-1) !== status) said.push(status);
        seen.set(run.agent, said);
      }
    });
    demo.subscribe((event) => {
      if (event.type === 'progress') store.progress(event.progress);
    });
    // Each card is decided in the clock's next turn, as a click would be, so the wait is seen.
    approveAll(demo);
    await demo.rateLimit();
    await demo.toolOutage();
    const runId = await demo.start();
    store.add(demo.readers.triage, runId);
    await until(demo.clock, () => finishedIn(events, runId), 100);
    await store.idle();

    const triage = seen.get('triage') ?? [];
    expect(triage[0]).toBe('Starting');
    expect(triage).toContain('Thinking');
    expect(triage).toContain('Backing off, to ask the model again');
    expect(triage).toContain('Calling tools');
    expect(triage).toContain('Backing off, to try a tool again');
    expect(triage).toContain('Waiting for a person');
    expect(triage.at(-1)).toBe('Finished');
    expect(seen.get('log-analyst')?.at(-1)).toBe('Finished');
  });

  it('says how a run ended, for every outcome', () => {
    expect(Object.keys(OUTCOME_WORDS)).toHaveLength(8);
    expect(OUTCOME_WORDS.cancelled).toBe('Cancelled');
    expect(OUTCOME_WORDS.deadlineExceeded).toBe('Stopped: it ran out of time');
  });
});

describe('changeOf', () => {
  const steps: TimelineStep[] = [
    {
      step: 1,
      request: { system: '', transcript: [], tools: [] },
      attempts: [],
      tools: [{ callId: 'c1', name: 'read_log', input: {}, attempts: [] }],
    },
  ];
  const response = {
    stop: 'toolUse' as const,
    text: '',
    toolCalls: [{ id: 'c1', name: 'read_log', input: {} }],
    usage: { inputTokens: 1, outputTokens: 1 },
    model: 'm',
    raw: null,
  };

  const cases: [RunEvent, ReturnType<typeof changeOf>][] = [
    [
      { type: 'runStarted', agent: 'a', model: 'm', input: 'x', startedAt: 0 },
      { words: 'The run started' },
    ],
    [
      { type: 'modelResponded', step: 1, response },
      { step: 1, words: 'The model answered step 1, and asked for read_log' },
    ],
    [
      { type: 'modelResponded', step: 2, response: { ...response, toolCalls: [] } },
      { step: 2, words: 'The model answered step 2' },
    ],
    [
      { type: 'attemptFailed', step: 1, target: { kind: 'model' }, error: { message: '429' } },
      { step: 1, words: 'The model call failed, and will be tried again' },
    ],
    [
      {
        type: 'attemptFailed',
        step: 1,
        target: { kind: 'tool', callId: 'c1' },
        error: { message: 'down' },
      },
      { step: 1, callId: 'c1', words: 'read_log failed, and will be tried again' },
    ],
    [
      {
        type: 'toolFinished',
        step: 1,
        callId: 'c1',
        result: { ok: false, error: 'cut off', interrupted: true },
      },
      { step: 1, callId: 'c1', words: 'read_log may or may not have run' },
    ],
    [
      {
        type: 'approvalRequested',
        runId: 'r',
        step: 1,
        callId: 'c9',
        tool: 'page_oncall',
        input: {},
        requestedAt: 5,
      },
      { step: 1, callId: 'c9', words: 'A person is asked to approve page_oncall' },
    ],
    [
      {
        type: 'approvalDecided',
        step: 1,
        callId: 'c1',
        approved: false,
        by: 'visitor',
        decidedAt: 6,
      },
      { step: 1, callId: 'c1', words: 'visitor denied read_log' },
    ],
    [
      {
        type: 'approvalDecided',
        step: 1,
        callId: 'c1',
        approved: false,
        by: 'timeout',
        decidedAt: 6,
        timedOut: true,
      },
      { step: 1, callId: 'c1', words: 'Nobody decided on read_log in time' },
    ],
    [{ type: 'runFinished', outcome: 'cancelled', text: '' }, { words: 'Cancelled' }],
  ];

  it.each(cases)('tells %o', (event, change) => {
    expect(changeOf(event, steps)).toEqual(change);
  });

  it('gives the times events carry, on the agents’ clock', () => {
    expect(eventTime(cases[0]?.[0] as RunEvent)).toBe(0);
    expect(eventTime(cases[6]?.[0] as RunEvent)).toBe(5);
    expect(eventTime(cases[7]?.[0] as RunEvent)).toBe(6);
    expect(eventTime(cases[1]?.[0] as RunEvent)).toBeUndefined();
    expect(timeOf(Date.UTC(2026, 10, 28, 14, 18, 5))).toBe('14:18:05');
  });

  it('says results and tokens short', () => {
    expect(resultWords({ ok: true, output: 1 })).toBe('returned');
    expect(resultWords({ ok: false, error: 'x' })).toBe('failed');
    expect(tokensOf({ inputTokens: 1_200, outputTokens: 34 })).toBe('1,234 tokens');
  });
});

describe('onceAFrame', () => {
  it('runs the listener once in the next frame, however many times it was asked', () => {
    const queued = new Map<number, () => void>();
    let next = 0;
    const frames = {
      request: (callback: () => void) => {
        queued.set(++next, callback);
        return next;
      },
      cancel: (handle: number) => queued.delete(handle),
    };
    let ran = 0;
    const listener = onceAFrame(() => ran++, frames);
    listener();
    listener();
    listener();
    expect(queued.size).toBe(1);
    for (const [handle, run] of [...queued]) {
      queued.delete(handle);
      run();
    }
    expect(ran).toBe(1);
    listener();
    expect(queued.size).toBe(1);
    listener.stop();
    expect(queued.size).toBe(0);
    expect(ran).toBe(1);
  });
});
