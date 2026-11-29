// Comparing two evals' results (decision 0018), as log-triage's `compare` does: case by case, so
// each metric's difference is taken where both results scored the same case, which is far tighter
// than two separate intervals, since most cases are easy for both. Each mean difference comes with
// a 95% bootstrap interval from a random seeded by the metric's name, so a comparison is the same
// every time it's run, and a case that passed a boolean score before and fails it now is named.

import type { CaseResult, EvalResults, Scores } from './evaluate.js';
import { bootstrapMean, mean, type Interval } from './stats.js';

/** One metric's paired difference, `after` less `before`, over the cases both scored. */
export interface MetricDifference {
  /** The score's name. */
  readonly metric: string;
  /** How many cases both results scored it on. */
  readonly cases: number;
  /** Its mean before, a boolean counted as 1 for a pass and 0 for a fail. */
  readonly before: number;
  /** Its mean after. */
  readonly after: number;
  /** The mean of each case's difference. */
  readonly difference: number;
  /** The difference's 95% bootstrap interval, resampling cases. */
  readonly interval: Interval;
  /** Whether the interval leaves out zero, so the difference is more than noise. */
  readonly significant: boolean;
}

/** A case that passed a boolean score before and fails it now. */
export interface Regression {
  /** The case. */
  readonly case: string;
  /** The boolean score it now fails. */
  readonly metric: string;
}

/** What {@link compare} found. */
export interface Comparison {
  /** The cases both results scored, by name, in `after`'s order. */
  readonly paired: readonly string[];
  /** Cases scored in only one of the two: diverged, errored, not run, or new. */
  readonly unpaired: { readonly before: readonly string[]; readonly after: readonly string[] };
  /** Each metric both results scored with the same type, in `after`'s order of first appearance. */
  readonly metrics: readonly MetricDifference[];
  /** Every case that went from passing a boolean score to failing it. */
  readonly regressions: readonly Regression[];
}

/**
 * Compares two evals' results as paired differences, case by case: each metric's mean difference,
 * `after` less `before`, with a seeded 95% bootstrap interval, and every case that passed a
 * boolean score in `before` and fails it in `after`. Cases are paired by name, and only those
 * scored in both count.
 * @throws TypeError if either isn't an eval's results.
 */
export function compare<S extends Scores>(
  before: EvalResults<S>,
  after: EvalResults<S>,
): Comparison {
  check(before, 'before');
  check(after, 'after');
  const was = new Map<string, Scores>(scored(before).map((c) => [c.name, c.scores]));
  const pairs = scored(after).flatMap((c) => {
    const old = was.get(c.name);
    const now: Scores = c.scores;
    return old === undefined ? [] : [{ name: c.name, before: old, after: now }];
  });
  const paired = new Set(pairs.map((p) => p.name));

  const metrics: MetricDifference[] = [];
  const names = [...new Set(pairs.flatMap((p) => Object.keys(p.after)))];
  for (const metric of names) {
    const values = pairs.flatMap((p) => {
      const a = p.before[metric];
      const b = p.after[metric];
      if (a === undefined || b === undefined || typeof a !== typeof b) return [];
      return [{ a: Number(a), b: Number(b) }];
    });
    if (values.length === 0) continue;
    const differences = values.map((v) => v.b - v.a);
    const interval = bootstrapMean(differences, `paired:${metric}`);
    metrics.push({
      metric,
      cases: values.length,
      before: mean(values.map((v) => v.a)),
      after: mean(values.map((v) => v.b)),
      difference: mean(differences),
      interval,
      significant: interval[0] > 0 || interval[1] < 0,
    });
  }

  const regressions = pairs.flatMap((p) =>
    Object.entries(p.after)
      .filter(([metric, now]) => now === false && p.before[metric] === true)
      .map(([metric]) => ({ case: p.name, metric })),
  );

  return {
    paired: [...paired],
    unpaired: {
      before: before.cases.filter((c) => !paired.has(c.name)).map((c) => c.name),
      after: after.cases.filter((c) => !paired.has(c.name)).map((c) => c.name),
    },
    metrics,
    regressions,
  };
}

function scored<S extends Scores>(
  results: EvalResults<S>,
): (CaseResult<S> & { readonly scores: S })[] {
  return results.cases.filter((c): c is CaseResult<S> & { readonly scores: S } => {
    return c.scores !== undefined;
  });
}

function check(results: unknown, which: string): void {
  const r = results as Partial<EvalResults> | null;
  if (typeof r !== 'object' || r === null || r.format !== 1 || !Array.isArray(r.cases)) {
    throw new TypeError(`compare: ${which} must be an eval's results, format 1`);
  }
}
