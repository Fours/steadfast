// The long case (milestone 7, T4, decision 0033): incident 4318, where the log analyst reads
// fourteen logs, recorded without compaction and with. The committed recordings are what the
// scripted models make today, each replays to a match and holds under the rehearsal's faults, and
// comparing them says what compaction saved, which `npm run example:eval -- --case
// long-investigation` prints.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analystFacts,
  compareLong,
  LONG_CASE,
  LONG_COMPACT_AT,
  LONG_RECORDINGS,
  LONG_RUN_ID,
  LONG_VARIANTS,
  longAgents,
  longCase,
  longReport,
  recordLong,
  type LongComparison,
  type LongVariant,
} from '../../examples/incident-triage/evals/long-case.ts';
import { ANALYST_AGENT } from '../../examples/incident-triage/incident/agents.ts';
import {
  LONG_READS,
  longSummary,
  requestTokens,
} from '../../examples/incident-triage/incident/long-script.ts';
import { evaluate, foldRecording, replay, type Recording } from '../../src/evals/index.ts';

function load(variant: LongVariant): Recording {
  const file = fileURLToPath(
    new URL(
      `../../examples/incident-triage/evals/recordings/${LONG_RECORDINGS[variant]}.json`,
      import.meta.url,
    ),
  );
  return JSON.parse(readFileSync(file, 'utf8')) as Recording;
}

/** The analyst's run in a recording, folded. */
function analyst(recording: Recording) {
  const run = recording.runs.find((r) => r.agent === ANALYST_AGENT);
  if (run === undefined) throw new Error('The recording has no analyst run.');
  return foldRecording(recording, run.runId);
}

/** Both variants replayed, as `--case long-investigation` compares them. */
async function replayed(): Promise<LongComparison> {
  const run = (variant: LongVariant) =>
    evaluate([longCase({ variant, recording: load(variant) })], { mode: 'replay' });
  return {
    without: await run('uncompacted'),
    with: await run('compacted'),
    analysts: {
      uncompacted: { [LONG_CASE]: analystFacts(load('uncompacted')) },
      compacted: { [LONG_CASE]: analystFacts(load('compacted')) },
    },
  };
}

describe.each(LONG_VARIANTS)('the long case, %s', (variant) => {
  it('is committed as the scripted models record it now (npm run example:record)', async () => {
    expect(load(variant)).toEqual(await recordLong(variant));
  });

  it('ends naming the cause, after the analyst reads every log, with platform paged once', () => {
    const recording = load(variant);
    expect(recording.root.runId).toBe(LONG_RUN_ID);
    const root = foldRecording(recording, LONG_RUN_ID);
    expect(root.state.outcome).toBe('completed');
    expect(root.state.text).toMatch(/pc-7731.*512mb/);
    const reads = analyst(recording).steps.flatMap((s) => s.tools.map((t) => t.input));
    expect(reads).toEqual(LONG_READS.map((r) => ({ service: r.service, lines: 40 })));
    const pages = root.steps.flatMap((s) => s.tools).filter((t) => t.name === 'page_oncall');
    expect(pages.map((p) => p.result?.ok)).toEqual([true]);
  });

  it('counts each response’s input tokens from the request it answered', () => {
    for (const step of analyst(load(variant)).steps) {
      expect(step.response?.usage.inputTokens).toBe(requestTokens(step.request));
    }
  });

  it('replays against the example’s agents to a match', async () => {
    const result = await replay(load(variant), longAgents(variant));
    expect(result.kind).toBe('matched');
  });
});

describe('the long case, compacted', () => {
  it('compacts twice, before the analyst’s 8th step and its 15th, where usage reached compactAt', () => {
    const run = analyst(load('compacted'));
    expect(run.compactions.map((c) => c.step)).toEqual([8, 15]);
    for (const c of run.compactions) {
      const before = run.steps.find((s) => s.step === c.step - 1)?.response?.usage;
      expect((before?.inputTokens ?? 0) + (before?.outputTokens ?? 0)).toBeGreaterThanOrEqual(
        LONG_COMPACT_AT,
      );
    }
    // The steps before each compaction stayed under it, or it would have come sooner.
    const under = run.steps.filter((s) => s.step < 7 || (s.step > 8 && s.step < 14));
    for (const s of under) {
      const usage = s.response?.usage;
      expect((usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0)).toBeLessThan(LONG_COMPACT_AT);
    }
  });

  it('carries on from a summary that keeps every log read so far', () => {
    const run = analyst(load('compacted'));
    expect(run.compactions.map((c) => c.summary)).toEqual([longSummary(7), longSummary(14)]);
    const after = run.steps.find((s) => s.step === 8)?.request.transcript;
    expect(after).toHaveLength(1);
    expect(after?.[0]).toMatchObject({ role: 'user' });
    const text = after?.[0]?.role === 'user' ? after[0].text : '';
    for (const read of LONG_READS.slice(0, 7)) expect(text).toContain(read.found);
  });

  it('diverges with compaction against agents that never compact', async () => {
    const result = await replay(load('compacted'), longAgents('uncompacted'));
    expect(result.kind).toBe('diverged');
    if (result.kind !== 'diverged') return;
    expect(result.reason).toMatchObject({ kind: 'compaction', recorded: 8 });
  });

  it('holds on 200 seeds of the rehearsal', { timeout: 60_000 }, async () => {
    const results = await evaluate(
      [longCase({ variant: 'compacted', recording: load('compacted') })],
      {
        mode: 'replay',
        rehearse: { seeds: { from: 1, count: 200 } },
      },
    );
    const [only] = results.cases;
    expect(only?.outcome.kind).toBe('matched');
    expect(only?.rehearsal?.failures).toEqual([]);
  });
});

describe('npm run example:eval -- --case long-investigation', () => {
  it('pairs the case, and finds compaction saves tokens with the same outcome and steps', async () => {
    const comparison = compareLong(await replayed());
    expect(comparison.paired).toEqual([LONG_CASE]);
    expect(comparison.regressions).toEqual([]);
    const metric = (name: string) => comparison.metrics.find((m) => m.metric === name);
    for (const name of ['completed', 'namesCause', 'pageAsDecided', 'steps']) {
      expect(metric(name)?.difference).toBe(0);
    }
    const tokens = metric('tokens');
    expect(tokens?.difference).toBeLessThan(0);
    expect(tokens?.interval).toEqual([tokens?.difference, tokens?.difference]);
    expect(tokens?.after).toBeLessThan((tokens?.before ?? 0) * 0.7);
  });

  it('prints the scores paired, then what the analyst did', async () => {
    const text = longReport(await replayed(), 'Replayed');
    expect(text).toContain(`compacts at ${String(LONG_COMPACT_AT)} tokens`);
    expect(text).toMatch(/\| tokens \| \d+ \| \d+ \| -\d+ \| -\d+ to -\d+ \|/);
    expect(text).toContain('so each difference is exact and its interval is a point');
    expect(text).toContain('| compactions | 0 | 2 |');
    expect(text).toMatch(/\| model steps \| 15 \| 15 \|/);
    const { largestRequest: without } = analystFacts(load('uncompacted'));
    const { largestRequest: withIt } = analystFacts(load('compacted'));
    expect(withIt).toBeLessThan(without);
    expect(text).toContain(
      `| largest request, input tokens | ${String(without)} | ${String(withIt)} |`,
    );
  });
});
