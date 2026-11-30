import { describe, expect, it } from 'vitest';
import { eventWords, type Happening } from '../../demo/src/evals/domain/happenings.ts';
import { Rehearser } from '../../demo/src/evals/domain/rehearser.ts';
import type { RunEvent } from '../../src/index.ts';
import { loadCase } from '../evals/rehearsal-helpers.ts';

// The Run tab's "What happened, in order": what a seed's run wrote down, and what happened outside
// its journal, which the run view can't show. A planted bug's break is marked where it happened.

const rehearser = new Rehearser(loadCase('4211-approved'));
const line = (h: Happening) => `${h.kind}: ${h.words}`;

describe('what happened in a seed’s run', () => {
  it('shows retry-unsafe-tool’s second page, after the kill, as where seed 142 broke', async () => {
    const { run } = await rehearser.open(142, 'retry-unsafe-tool');
    const lines = run.happenings.map(line);
    const pages = lines.filter((l) => l.startsWith('tool: page_oncall did its work'));
    expect(pages).toEqual([
      'tool: page_oncall did its work, which isn’t safe to repeat',
      'tool: page_oncall did its work again, which isn’t safe to repeat',
    ]);
    // The journal has the page's result once, after the second page.
    expect(lines.filter((l) => l === 'written: page_oncall’s result')).toHaveLength(1);
    const first = lines.indexOf(pages[0] ?? '');
    const second = lines.indexOf(pages[1] ?? '');
    expect(lines.slice(first + 1, second)).toEqual([
      'process: The process was killed',
      'process: The process started again, and read the journal back',
    ]);
    const broke = run.happenings.filter((h) => h.broke === true);
    expect(broke).toEqual([expect.objectContaining({ kind: 'tool', time: run.time })]);
    expect(broke[0]?.words).toContain('again');
    // In time order, and every event the run wrote down is there once, in seq order.
    const times = run.happenings.map((h) => h.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const seqs = run.happenings.flatMap((h) => (h.seq === undefined ? [] : [h.seq]));
    const root = run.recording.runs.find((r) => r.runId === run.runId);
    expect(seqs).toEqual(root?.events.map((e) => e.seq));
  });

  it('marks forget-response’s repeated model call, and forget-approval’s unapproved result', async () => {
    const response = await rehearser.open(2, 'forget-response');
    const repeated = response.run.happenings.find((h) => h.broke === true);
    expect(repeated).toMatchObject({ kind: 'model', words: 'Asked the model again for step 4' });

    const approval = await rehearser.open(2, 'forget-approval');
    const unapproved = approval.run.happenings.find((h) => h.broke === true);
    expect(unapproved).toMatchObject({ kind: 'written', words: 'page_oncall’s result, an error' });
    // A graceful restart says so, before the run starts again.
    const lines = approval.run.happenings.map(line);
    const restart = lines.indexOf('process: The process started again, and read the journal back');
    expect(lines[restart - 1]).toMatch(/^process: The process (was killed|shut down cleanly)$/);
  });

  it('marks nothing in a seed that held', async () => {
    const { run } = await rehearser.open(3);
    expect(run.happenings.length).toBeGreaterThan(10);
    expect(run.happenings.some((h) => h.broke === true)).toBe(false);
  });
});

describe('a journaled event in words', () => {
  const tools = new Map([['toolu_04', 'page_oncall']]);
  const words = (event: object) => eventWords(event as RunEvent, tools);

  it('says each kind of event', () => {
    expect(words({ type: 'runStarted' })).toBe('The run started');
    expect(words({ type: 'modelResponded', step: 2 })).toBe('The model’s answer to step 2');
    expect(words({ type: 'toolFinished', callId: 'toolu_04', result: { ok: true } })).toBe(
      'page_oncall’s result',
    );
    expect(words({ type: 'toolFinished', callId: 'other', result: { ok: false } })).toBe(
      'A tool’s result, an error',
    );
    expect(words({ type: 'attemptFailed', step: 3 })).toBe('A failed attempt at step 3');
    expect(words({ type: 'approvalRequested', tool: 'page_oncall' })).toBe(
      'Asked a person to approve page_oncall',
    );
    expect(
      words({ type: 'approvalDecided', callId: 'toolu_04', approved: false, by: 'lead' }),
    ).toBe('lead denied page_oncall');
    expect(words({ type: 'approvalDecided', callId: 'x', timedOut: true })).toBe(
      'Nobody decided the call in time',
    );
    expect(words({ type: 'runFinished', outcome: 'completed' })).toBe(
      'The run finished: completed',
    );
  });
});
