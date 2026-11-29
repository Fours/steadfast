// Comparing two evals' results (milestone 4, T5, decision 0018): paired by case, the same intervals
// on every run, a pass that became a fail named as a regression, and a difference whose interval
// spans zero never called one.

import { describe, expect, it } from 'vitest';
import { compare, type CaseResult, type EvalResults, type Scores } from '../../src/evals/index.ts';
import { bootstrapMean, seededRandom } from '../../src/evals/stats.ts';

function results(scores: readonly (Scores | undefined)[], names?: readonly string[]): EvalResults {
  const cases = scores.map((s, i): CaseResult => ({
    name: names?.[i] ?? `case-${String(i + 1)}`,
    outcome:
      s === undefined ? { kind: 'error', message: 'broke' } : { kind: 'finished', runId: 'r' },
    agents: {},
    ...(s === undefined ? {} : { scores: s }),
  }));
  return { format: 1, config: { steadfast: '0.1.1', mode: 'live' }, cases };
}

/** `n` cases, each scored by `f` of its index. */
function many(n: number, f: (i: number) => Scores): EvalResults {
  return results(Array.from({ length: n }, (_, i) => f(i)));
}

describe('compare', () => {
  it('gives the same intervals every time it’s run', () => {
    const before = many(40, (i) => ({ tokens: 1_000 + ((i * 37) % 101), pass: i % 3 !== 0 }));
    const after = many(40, (i) => ({ tokens: 1_000 + ((i * 53) % 97), pass: i % 4 !== 0 }));
    const first = compare(before, after);
    expect(compare(before, after)).toEqual(first);
    expect(compare(before, after)).toEqual(first);
    const tokens = first.metrics.find((m) => m.metric === 'tokens');
    expect(tokens?.interval[0]).toBeLessThanOrEqual(tokens?.difference ?? 0);
    expect(tokens?.interval[1]).toBeGreaterThanOrEqual(tokens?.difference ?? 0);
  });

  it('lists a case that went from pass to fail as a regression', () => {
    const before = results([{ pass: true }, { pass: true }, { pass: false }]);
    const after = results([{ pass: true }, { pass: false }, { pass: true }]);
    expect(compare(before, after).regressions).toEqual([{ case: 'case-2', metric: 'pass' }]);
  });

  it('doesn’t call a difference whose interval spans zero one', () => {
    // Half the cases got better and half got worse, by the same amount: noise.
    const before = many(30, () => ({ score: 5 }));
    const after = many(30, (i) => ({ score: i % 2 === 0 ? 6 : 4 }));
    const [score] = compare(before, after).metrics;
    expect(score?.difference).toBe(0);
    expect(score?.interval[0]).toBeLessThan(0);
    expect(score?.interval[1]).toBeGreaterThan(0);
    expect(score?.significant).toBe(false);
  });

  it('calls a difference whose interval leaves out zero one', () => {
    const before = many(30, (i) => ({ score: i }));
    const after = many(30, (i) => ({ score: i + 1 + (i % 3) }));
    const [score] = compare(before, after).metrics;
    expect(score).toMatchObject({ metric: 'score', cases: 30, difference: 2, significant: true });
    expect(score?.interval[0]).toBeGreaterThan(0);
  });

  it('pairs cases by name, counting a boolean as 1 or 0, and only those both scored', () => {
    const before = results(
      [{ pass: true, steps: 4 }, { pass: true, steps: 5 }, { pass: true }],
      ['a', 'b', 'gone'],
    );
    const after = results(
      [{ pass: false, steps: 6 }, undefined, { pass: true }],
      ['a', 'b', 'new'],
    );
    const c = compare(before, after);
    expect(c.paired).toEqual(['a']);
    expect(c.unpaired).toEqual({ before: ['b', 'gone'], after: ['b', 'new'] });
    expect(c.metrics).toEqual([
      expect.objectContaining({ metric: 'pass', before: 1, after: 0, difference: -1 }),
      expect.objectContaining({ metric: 'steps', before: 4, after: 6, difference: 2 }),
    ]);
  });

  it('skips a metric whose type changed', () => {
    const c = compare(results([{ pass: true }]), results([{ pass: 1 }]));
    expect(c.metrics).toEqual([]);
  });

  it('refuses what isn’t an eval’s results', () => {
    expect(() => compare({} as never, results([]))).toThrow(/before must be an eval's results/);
    expect(() => compare(results([]), null as never)).toThrow(/after must be/);
  });
});

describe('the bootstrap', () => {
  it('is the same for the same seed, and another for another', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8];
    expect(bootstrapMean(xs, 'a')).toEqual(bootstrapMean(xs, 'a'));
    expect(seededRandom('a')()).not.toBe(seededRandom('b')());
    expect(bootstrapMean([], 'a')).toEqual([0, 0]);
  });

  it('draws evenly from [0, 1)', () => {
    const next = seededRandom('even');
    const draws = Array.from({ length: 10_000 }, next);
    expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...draws)).toBeLessThan(1);
    const low = draws.filter((d) => d < 0.5).length;
    expect(low).toBeGreaterThan(4_800);
    expect(low).toBeLessThan(5_200);
  });
});
