// The arithmetic behind `compare` (decision 0018): a percentile bootstrap of a mean, drawn from a
// random seeded by name, so a comparison gives the same intervals every time it's run, as
// log-triage's does. Nothing here reads the system's random, which src/ never does.

/** A 95% interval: its low and high ends. */
export type Interval = readonly [low: number, high: number];

/** Resamples per interval, as log-triage takes. */
const RESAMPLES = 4_000;

/** The mean of `xs`, or 0 for none. */
export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * The 95% percentile-bootstrap interval for the mean of `xs`: resample `xs` with replacement, take
 * each resample's mean, and read the 2.5th and 97.5th percentiles. `seed` names the stream, so the
 * same values and seed always give the same interval.
 */
export function bootstrapMean(xs: readonly number[], seed: string): Interval {
  if (xs.length === 0) return [0, 0];
  const next = seededRandom(seed);
  const means: number[] = [];
  for (let r = 0; r < RESAMPLES; r++) {
    let sum = 0;
    for (let i = 0; i < xs.length; i++) sum += xs[Math.floor(next() * xs.length)] ?? 0;
    means.push(sum / xs.length);
  }
  means.sort((a, b) => a - b);
  return [quantile(means, 0.025), quantile(means, 0.975)];
}

function quantile(sorted: readonly number[], q: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i] ?? 0;
}

/**
 * A random in [0, 1) from a name: mulberry32, seeded by the name's 32-bit FNV-1a. Small and fast,
 * and good enough to resample a few hundred cases. It only has to be the same everywhere.
 */
export function seededRandom(seed: string): () => number {
  let state = fnv1a32(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
