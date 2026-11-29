// The incident-triage example's evals (milestone 4, T5): what `npm run example:eval` prints, and
// how the demo's two changes change it. The script runs the same cases through the same calls, so
// these run them in-process, from src/, with no build. CI runs the script itself too.

import { describe, expect, it } from 'vitest';
import { evaluate, report } from '../../src/evals/index.ts';
import { evaluateWith } from '../../src/evals/evaluate.ts';
import { VERSION } from '../../src/version.ts';
import { cases } from '../evals/eval-helpers.ts';

const OPTIONS = { mode: 'replay', rehearse: { seeds: { from: 1, count: 200 } } } as const;

// 600 seeds take about 2 s on a laptop and longer on CI's runners, as T4's long rehearsals do.
describe('npm run example:eval', { timeout: 60_000 }, () => {
  it('replays every case to a match, holds on 200 seeds each, and prints 0 failures', async () => {
    const text = report(await evaluate(cases(), OPTIONS));
    expect(text).toContain('# Evals: 3 cases, replayed');
    expect(text).toContain(`Steadfast ${VERSION}, rehearsed on seeds 1 to 200.`);
    expect(text).toContain('## Misses (0)\n\nNone.');
    expect(text).toContain(
      '| case | outcome | completed | namesCause | pageAsDecided | steps | tokens | rehearsal |',
    );
    expect(text).toMatch(
      /\| 4211-approved \| matched \| pass \| pass \| pass \| 5 \| 13170 \| 200 seeds, 0 failures/,
    );
    expect(text).toMatch(/\| 4211-denied \| matched \| pass \| pass \| pass \| 5 \| 13182 \|/);
    expect(text).toMatch(/\| 4211-timed-out \| matched \| pass \| pass \| pass \| 5 \| 13182 \|/);
    expect(text.trimEnd().split('\n').at(-1)).toBe('0 failures');
  });

  it('with query_metrics rounding its values, says each case left its recording at step 2', async () => {
    const text = report(await evaluate(cases('round-metrics'), OPTIONS));
    for (const name of ['4211-approved', '4211-denied', '4211-timed-out']) {
      expect(text).toContain(
        `**${name}** left its recording at step 2: query_metrics returned a different result. ` +
          'It needs recording again, with a live run.',
      );
    }
    expect(text.trimEnd().split('\n').at(-1)).toBe('3 to record again, 0 failures');
  });

  it('with retry-unsafe-tool planted, finds a seed that fails atMostOnceEffects, shrunk to one kill', async () => {
    const results = await evaluateWith(cases(), OPTIONS, { plant: 'retry-unsafe-tool' });
    const [approved, ...rest] = results.cases;
    const [failure] = approved?.rehearsal?.failures ?? [];
    expect(failure).toMatchObject({ seed: 142, invariant: 'atMostOnceEffects' });
    expect(failure?.shrunk).toEqual([expect.objectContaining({ kill: 'node' })]);
    // The kill lands while the page is going out: after it started, before it returned.
    expect(failure?.message).toMatch(/page_oncall, which isn't idempotent, ran again/);
    // A denied page never runs, so there's nothing to retry.
    for (const c of rest) expect(c.rehearsal?.failures).toEqual([]);
    const text = report(results);
    expect(text).toContain('**4211-approved**, seed 142, fails atMostOnceEffects: page_oncall');
    expect(text).toContain(`Replay: \`${failure?.replay ?? ''}\``);
    expect(text.trimEnd().split('\n').at(-1)).toBe('1 failure');
  });
});
