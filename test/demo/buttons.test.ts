// The demo's buttons, as milestone 3's "Buttons" says them: Start and New incident, Rate limit,
// Tool outage and Cancel. Kills are in kill.test.ts.

import type { SystemEvent } from '@kylewillett/troupe';
import { afterEach, describe, expect, it } from 'vitest';
import type { IncidentDemo } from '../../demo/src/domain/incident-demo.ts';
import { RETRY_AFTER_MS } from '../../demo/src/domain/faults.ts';
import { approveAll, finishedIn, journalOf, streamsOf, testDemo, until } from './helpers.ts';

const demos: IncidentDemo[] = [];

afterEach(async () => {
  for (const demo of demos.splice(0)) await demo.dispose();
});

/** A demo that approves every page, recording its system's events. */
function approving() {
  const { demo, events } = testDemo();
  demos.push(demo);
  approveAll(demo);
  const system: SystemEvent[] = [];
  demo.onSystem((s) => s.events.subscribe((e) => system.push(e)));
  return { demo, events, system };
}

describe('Start and New incident', () => {
  it('runs incident 4211 to completed, then 4212 on a journal of its own', async () => {
    const { demo, events } = approving();
    expect(await demo.start()).toBe('incident-4211');
    expect(demo.running).toBe('incident-4211');
    await expect(demo.start()).rejects.toThrow('incident-4211 is still running');
    const took = await until(demo.clock, () => finishedIn(events, 'incident-4211'), 1_000);
    // About a minute and a half at 1× (milestone 3's open question 6).
    expect(took).toBeGreaterThan(75_000);
    expect(took).toBeLessThan(105_000);
    expect(events).toContainEqual({
      type: 'finished',
      runId: 'incident-4211',
      outcome: 'completed',
    });
    expect(demo.pages.map((p) => p.team)).toEqual(['payments']);

    expect(await demo.start()).toBe('incident-4212');
    await until(demo.clock, () => finishedIn(events, 'incident-4212'), 1_000);
    expect(demo.incidents).toEqual(['incident-4211', 'incident-4212']);
    for (const runId of demo.incidents) {
      const triage = await journalOf(demo, streamsOf(runId).triage);
      expect(triage.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'completed' });
      expect(triage[0]).toMatchObject({ type: 'runStarted' });
    }
  });
});

describe('Rate limit', () => {
  it('answers the next model call with a 429, and the step waits its retry-after', async () => {
    const { demo, events, system } = approving();
    await demo.rateLimit();
    const runId = await demo.start();
    await until(demo.clock, () => finishedIn(events, runId), 1_000);

    const triage = await journalOf(demo, streamsOf(runId).triage);
    expect(triage.filter((e) => e.type === 'attemptFailed')).toEqual([
      {
        type: 'attemptFailed',
        step: 1,
        target: { kind: 'model' },
        error: { message: 'Rate limited (429), retry-after: 5 s' },
        failedAt: expect.any(Number) as never,
      },
    ]);
    // The model-call child is restarted once, after at least the retry-after, not its usual 1 s.
    // Troupe's minDelayFor raises the backoff to it, and the 20% jitter applies on top.
    const restarts = system.filter((e) => e.type === 'restarted');
    expect(restarts).toHaveLength(1);
    const delay = restarts[0]?.delayMs ?? 0;
    expect(delay).toBeGreaterThanOrEqual(RETRY_AFTER_MS);
    expect(delay).toBeLessThanOrEqual(RETRY_AFTER_MS * 1.2);
    expect(triage.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'completed' });
    // Used up: the next calls weren't limited.
    expect(demo.faults.armed.rateLimits).toBe(0);
  });
});

describe('Tool outage', () => {
  it('fails the next two read-only calls, restarting the tool with backoff, and the third works', async () => {
    const { demo, events, system } = approving();
    await demo.toolOutage();
    const runId = await demo.start();
    await until(demo.clock, () => finishedIn(events, runId), 1_000);

    const triage = await journalOf(demo, streamsOf(runId).triage);
    const message = 'query_metrics is down (503)';
    expect(triage.filter((e) => e.type === 'attemptFailed')).toEqual([
      {
        type: 'attemptFailed',
        step: 1,
        target: { kind: 'tool', callId: 'toolu_01' },
        error: { message },
        failedAt: expect.any(Number) as never,
      },
      {
        type: 'attemptFailed',
        step: 1,
        target: { kind: 'tool', callId: 'toolu_01' },
        error: { message },
        failedAt: expect.any(Number) as never,
      },
    ]);
    expect(triage.find((e) => e.type === 'toolFinished')).toMatchObject({
      callId: 'toolu_01',
      result: { ok: true },
    });
    // Backoff, with the seeded jitter: about 1 s, then about 2 s.
    const restarts = system.filter((e) => e.type === 'restarted');
    expect(restarts).toHaveLength(2);
    const [first, second] = restarts.map((e) => e.delayMs);
    expect(first).toBeGreaterThanOrEqual(800);
    expect(first).toBeLessThanOrEqual(1_200);
    expect(second).toBeGreaterThanOrEqual(1_600);
    expect(second).toBeLessThanOrEqual(2_400);
    expect(triage.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'completed' });
  });
});

describe('Cancel', () => {
  it('cancels the running incident, and every run under it finishes cancelled', async () => {
    const { demo, events } = approving();
    const runId = await demo.start();
    const streams = streamsOf(runId);
    // While the log analyst is reading logs.
    await until(demo.clock, () =>
      events.some(
        (e) =>
          e.type === 'progress' &&
          e.progress.runId.includes('/') &&
          e.progress.type === 'journaled' &&
          e.progress.event.type === 'modelResponded',
      ),
    );
    await demo.cancel();
    await until(demo.clock, () => finishedIn(events, runId));

    expect(events).toContainEqual({ type: 'finished', runId, outcome: 'cancelled' });
    // The analyst's report comes after the triage run's end, with what its tree used (0028).
    expect((await journalOf(demo, streams.triage)).slice(-2)).toMatchObject([
      { type: 'runFinished', outcome: 'cancelled' },
      { type: 'subRunClosed' },
    ]);
    expect((await journalOf(demo, streams.analyst)).at(-1)).toMatchObject({
      type: 'runFinished',
      outcome: 'cancelled',
    });
    expect(demo.pages).toEqual([]);
    expect(demo.running).toBeUndefined();
  });
});
