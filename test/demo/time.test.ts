// The demo's time: the same seed and the same presses at the same virtual times tell the same
// story, journals and all, and the speed buttons change only how fast virtual time passes.

import { afterEach, describe, expect, it } from 'vitest';
import { MAX_TICK_MS, type Speed } from '../../demo/src/domain/clock.ts';
import type { DemoEvent, IncidentDemo } from '../../demo/src/domain/incident-demo.ts';
import { approveAll, finishedIn, journalOf, streamsOf, testDemo, until } from './helpers.ts';

const demos: IncidentDemo[] = [];

afterEach(async () => {
  for (const demo of demos.splice(0)) await demo.dispose();
});

/** Lets virtual time reach `at`, then presses. */
async function at(demo: IncidentDemo, time: number, press: () => Promise<unknown>): Promise<void> {
  await until(demo.clock, () => demo.clock.now() >= time);
  await press();
}

/** Every press there is, at fixed virtual times, and what the storage holds at the end. */
async function story(seed: number) {
  const { demo, events } = testDemo({ seed });
  demos.push(demo);
  approveAll(demo);
  const runId = await demo.start();
  await at(demo, 2_000, () => demo.rateLimit());
  await at(demo, 15_000, () => demo.toolOutage());
  await at(demo, 30_000, () => demo.kill());
  await at(demo, 50_000, () => demo.rateLimit());
  await until(demo.clock, () => finishedIn(events, runId));
  const streams = streamsOf(runId);
  return {
    // With the journal's own timestamps, which come from virtual time.
    triage: await demo.persistence.journal.read(streams.triage, 1, 1_000),
    analyst: await demo.persistence.journal.read(streams.analyst, 1, 1_000),
    narration: events.flatMap((e) =>
      e.type === 'narration' && e.narration.kind === 'line' ? [e.narration.words] : [],
    ),
    pages: demo.pages,
    end: demo.clock.now(),
  };
}

const texts = (events: readonly DemoEvent[]): number =>
  events.filter((e) => e.type === 'progress' && e.progress.type === 'text').length;

describe('Determinism', () => {
  it('gives identical journals for the same seed and the same presses at the same times', async () => {
    const first = await story(7);
    const second = await story(7);
    expect(second).toEqual(first);
    // Every press landed: a rate limit, an outage and a kill, each in the journals.
    const failed = [...first.triage, ...first.analyst].filter(
      (e) => (e.event as { type: string }).type === 'attemptFailed',
    );
    expect(failed.length).toBeGreaterThanOrEqual(3);
    expect(first.narration).toContainEqual(
      expect.stringMatching(/^The triage agent comes back from its journal, at event \d+\.$/),
    );
    expect(
      (await journalOf(demos[0] as IncidentDemo, streamsOf('incident-4211').triage)).at(-1),
    ).toMatchObject({ type: 'runFinished', outcome: 'completed' });
  });
});

describe('Speed', () => {
  it('stops the system while paused, text included, and carries on where it was', async () => {
    const { demo, events } = testDemo({ speed: 0 });
    demos.push(demo);
    await demo.start();
    for (let i = 0; i < 40; i++) await demo.clock.tick(MAX_TICK_MS);
    expect(demo.clock.now()).toBe(0);
    expect(texts(events)).toBe(0);

    demo.clock.speed = 1;
    while (texts(events) < 3) await demo.clock.tick(MAX_TICK_MS);
    demo.clock.speed = 0;
    const now = demo.clock.now();
    const shown = events.length;
    for (let i = 0; i < 40; i++) await demo.clock.tick(MAX_TICK_MS);
    expect(demo.clock.now()).toBe(now);
    expect(events).toHaveLength(shown);

    demo.clock.speed = 1;
    await demo.clock.tick(MAX_TICK_MS);
    expect(demo.clock.now()).toBe(now + MAX_TICK_MS);
  });

  it('passes virtual time at ¼×, 1× and 4× the real time, and the text keeps up', async () => {
    const after = async (speed: Speed) => {
      const { demo, events } = testDemo({ speed });
      demos.push(demo);
      await demo.start();
      // Eight seconds of real time, in frames of 100 ms.
      for (let i = 0; i < 80; i++) await demo.clock.tick(100);
      return { now: demo.clock.now(), texts: texts(events) };
    };
    const quarter = await after(0.25);
    const one = await after(1);
    const four = await after(4);
    expect([quarter.now, one.now, four.now]).toEqual([2_000, 8_000, 32_000]);
    expect(quarter.texts).toBe(0);
    expect(one.texts).toBeGreaterThan(0);
    expect(four.texts).toBeGreaterThan(one.texts * 2);
  });
});
