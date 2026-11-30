import { describe, expect, it } from 'vitest';
import type { FromWorker } from '../../demo/src/evals/domain/messages.ts';
import * as page from '../../demo/src/evals/domain/page.ts';
import type { Found, SeedResult } from '../../demo/src/evals/domain/rehearser.ts';
import { INVARIANTS } from '../../src/evals/invariants.ts';
import { CHECKS, invariantWords } from '../../demo/src/evals/domain/words.ts';

// Milestone 4, T6: the evals page's state, as the worker's messages build it. The worker's own
// results are test/demo/evals-rehearser.test.ts's; the page drawing them is e2e/evals.spec.ts's.

const held = (seed: number): SeedResult => ({ seed, faults: [], untilMs: 160_000 });
const broke = (seed: number, invariant: string): SeedResult => ({
  ...held(seed),
  plant: 'retry-unsafe-tool',
  broke: { invariant, message: 'it broke' },
});
const seeds = (session: number, results: SeedResult[], running = true): FromWorker => ({
  t: 'seeds',
  session,
  results,
  running,
});

describe("the evals page's state", () => {
  it('starts from seed 1, and a new plant starts again, dropping what the last one found', () => {
    const first = page.start(page.INITIAL, undefined);
    expect(first.send).toEqual([{ t: 'start', session: 1, from: 1, pace: 'steady' }]);
    let state = page.received(first.state, seeds(1, [held(1), held(2)])).state;
    expect(state).toMatchObject({ runs: 2, broken: 0, running: true });
    expect(state.recent.map((s) => s.seed)).toEqual([2, 1]);

    const planted = page.start(state, 'retry-unsafe-tool');
    expect(planted.send).toEqual([
      { t: 'start', session: 2, from: 1, pace: 'steady', plant: 'retry-unsafe-tool' },
    ]);
    state = planted.state;
    expect(state).toMatchObject({ runs: 0, recent: [], plant: 'retry-unsafe-tool' });
    // Seeds the old start posted after the new one began are dropped.
    expect(page.received(state, seeds(1, [held(3)])).state).toBe(state);
  });

  it("hunts and opens the first seed that breaks the plant's own invariant, once", () => {
    let state = page.start(page.INITIAL, 'retry-unsafe-tool').state;
    // Another invariant broken first is counted and listed, but isn't the one it's hunting.
    let next = page.received(state, seeds(1, [broke(5, 'endsAsRecorded')]));
    expect(next.send).toEqual([]);
    expect(next.state).toMatchObject({ broken: 1 });
    next = page.received(next.state, seeds(1, [held(141), broke(142, 'atMostOnceEffects')]));
    expect(next.send).toEqual([
      { t: 'hunt', seed: 142, plant: 'retry-unsafe-tool' },
      { t: 'open', seed: 142, plant: 'retry-unsafe-tool' },
    ]);
    expect(next.state).toMatchObject({ hunting: 142, opening: 142, broken: 2 });
    expect(next.state.failing.map((s) => s.seed)).toEqual([5, 142]);
    // A later failure while it's hunting asks for nothing more.
    next = page.received(next.state, seeds(1, [broke(204, 'atMostOnceEffects')]));
    expect(next.send).toEqual([]);

    const found: Found = {
      seed: 142,
      plant: 'retry-unsafe-tool',
      invariant: 'atMostOnceEffects',
      message: 'it broke',
      drawn: [],
      shrunk: [],
      runs: 65,
      replay: 'line',
    };
    state = page.received(next.state, { t: 'found', found }).state;
    expect(state.found).toBe(found);
    expect(state.hunting).toBeUndefined();
    // Found, it isn't hunted again.
    expect(page.received(state, seeds(1, [broke(207, 'atMostOnceEffects')])).send).toEqual([]);
    // A shrink for another plant is for a page that's gone.
    const other = page.received(state, {
      t: 'found',
      found: { ...found, plant: 'forget-response' },
    });
    expect(other.state).toBe(state);
  });

  it('with no bug planted, hunts the first seed that breaks anything', () => {
    const state = page.start(page.INITIAL, undefined).state;
    const next = page.received(
      state,
      seeds(1, [{ ...held(9), broke: { invariant: 'finishes', message: '' } }]),
    );
    expect(next.send).toEqual([
      { t: 'hunt', seed: 9 },
      { t: 'open', seed: 9 },
    ]);
  });

  it('keeps the latest seeds and the first failures, up to their limits', () => {
    let state = page.start(page.INITIAL, undefined).state;
    const many = Array.from({ length: 50 }, (_, i) => held(i + 1));
    state = page.received(state, seeds(1, many)).state;
    expect(state.recent).toHaveLength(page.RECENT);
    expect(state.recent[0]?.seed).toBe(50);
    const failing = Array.from({ length: 30 }, (_, i) => broke(100 + i, 'finishes'));
    state = page.received(state, seeds(1, failing)).state;
    expect(state.failing).toHaveLength(page.FAILING);
    expect(state.failing[0]?.seed).toBe(100);
    expect(state.broken).toBe(30);
  });

  it('pauses, and carries on from the next seed under a new session', () => {
    let state = page.start(page.INITIAL, 'forget-response').state;
    state = page.received(state, seeds(1, [held(1), held(2)])).state;
    const paused = page.pause(state);
    expect(paused.send).toEqual([{ t: 'stop' }]);
    expect(paused.state.running).toBe(false);
    const resumed = page.pause(paused.state);
    expect(resumed.send).toEqual([
      { t: 'start', session: 2, from: 3, pace: 'steady', plant: 'forget-response' },
    ]);
    expect(resumed.state).toMatchObject({ running: true, runs: 2 });
  });

  it('changes pace, opens a seed, replays the changed tool once at a time, and shows errors', () => {
    let state = page.start(page.INITIAL, undefined).state;
    expect(page.setPace(state, 'flat')).toMatchObject({
      state: { pace: 'flat' },
      send: [{ t: 'pace', pace: 'flat' }],
    });
    expect(page.open(state, 7)).toMatchObject({
      state: { opening: 7 },
      send: [{ t: 'open', seed: 7 }],
    });
    const changing = page.changeTool(state);
    expect(changing.send).toEqual([{ t: 'change' }]);
    expect(page.changeTool(changing.state).send).toEqual([]);
    const change = { kind: 'diverged', runId: 'incident-4211', step: 2, message: 'x' } as const;
    state = page.received(changing.state, { t: 'changed', change }).state;
    expect(state).toMatchObject({ changing: false, change });
    // The change stays when a new plant starts the seeds again.
    expect(page.start(state, 'forget-approval').state.change).toBe(change);
    expect(page.received(state, { t: 'failed', message: 'no' }).state.error).toBe('no');
  });
});

describe("the checks' words", () => {
  it('say every invariant, in order, and a stalled run', () => {
    expect(CHECKS.map((c) => c.name)).toEqual([...INVARIANTS]);
    for (const c of CHECKS) expect(c.words).toMatch(/\.$/);
    expect(invariantWords('stalled')).toMatch(/stalls/);
    expect(invariantWords('somethingNew')).toBe('somethingNew');
  });
});
