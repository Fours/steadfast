// An eval's results as Markdown (decision 0018): what needs a person first, then the score table,
// then one line that says whether anything failed. Pure, so the same results always print the
// same report, and a test can read it.

import type { CaseResult, EvalResults, Scores } from './evaluate.js';

/** What a case's result asks of a person, if anything. */
type Miss =
  | { readonly kind: 'diverged'; readonly line: string }
  | { readonly kind: 'failure'; readonly line: string }
  | { readonly kind: 'notRun'; readonly line: string };

/**
 * Renders an eval's results as Markdown: the misses first (cases that left their recordings and
 * need recording again, errors, rehearsal failures with their replay lines, and failed boolean
 * scores), then a table of every case's scores, then a line counting failures, which reads
 * `0 failures` when there are none.
 */
export function report<S extends Scores>(results: EvalResults<S>): string {
  const { config, cases } = results;
  const lines: string[] = [];
  const how = config.mode === 'replay' ? 'replayed' : `run live as ${config.id ?? ''}`;
  lines.push(`# Evals: ${plural(cases.length, 'case')}, ${how}`, '');
  const about = [`Steadfast ${config.steadfast}`];
  if (config.rehearse !== undefined) {
    const { from, count } = config.rehearse;
    about.push(`rehearsed on seeds ${String(from)} to ${String(from + count - 1)}`);
  }
  if (config.assume !== undefined && config.assume.length > 0) {
    about.push(`assuming the model would answer the same despite: ${config.assume.join(', ')}`);
  }
  lines.push(`${about.join(', ')}.`, '');
  if (results.stopped !== undefined) {
    lines.push(
      `Stopped early on case ${results.stopped.case}'s error, which every case would hit: ` +
        results.stopped.message,
      '',
    );
  }

  const misses = cases.flatMap(missesOf);
  lines.push(`## Misses (${String(misses.length)})`, '');
  if (misses.length === 0) lines.push('None.');
  for (const m of misses) lines.push(`- ${m.line}`);
  lines.push('');

  lines.push('## Scores', '');
  const metrics = [...new Set(cases.flatMap((c) => Object.keys(c.scores ?? {})))];
  const rehearsed = cases.some((c) => c.rehearsal !== undefined);
  const head = ['case', 'outcome', ...metrics, 'tokens', ...(rehearsed ? ['rehearsal'] : [])];
  lines.push(`| ${head.join(' | ')} |`);
  lines.push(`|${head.map((_, i) => (i < 2 ? '---' : '---:')).join('|')}|`);
  for (const c of cases) {
    const row = [
      c.name,
      c.outcome.kind,
      ...metrics.map((m) => cell(c.scores?.[m])),
      c.usage === undefined ? '' : String(c.usage.inputTokens + c.usage.outputTokens),
      ...(rehearsed ? [rehearsalCell(c)] : []),
    ];
    lines.push(`| ${row.join(' | ')} |`);
  }
  lines.push('');
  if (cases.some((c) => c.recording !== undefined)) {
    lines.push('Each finished case has a new recording in the results.', '');
  }

  const failures = misses.filter((m) => m.kind === 'failure').length;
  const diverged = misses.filter((m) => m.kind === 'diverged').length;
  const total = plural(failures, 'failure');
  lines.push(diverged === 0 ? total : `${String(diverged)} to record again, ${total}`);
  return `${lines.join('\n')}\n`;
}

function missesOf<S extends Scores>(c: CaseResult<S>): Miss[] {
  const { outcome } = c;
  const name = `**${c.name}**`;
  switch (outcome.kind) {
    case 'diverged': {
      const via = outcome.via.at(-1);
      const where =
        via === undefined
          ? ''
          : ` in ${outcome.runId}, which step ${String(via.step)} of ${via.runId} delegated to`;
      return [
        {
          kind: 'diverged',
          line:
            `${name} left its recording at step ${String(outcome.step)}${where}: ` +
            `${outcome.reason.message}. It needs recording again, with a live run.`,
        },
      ];
    }
    case 'error':
      return [{ kind: 'failure', line: `${name} errored: ${outcome.message}` }];
    case 'notRun':
      return [{ kind: 'notRun', line: `${name} wasn't run: ${outcome.message}.` }];
    case 'matched':
    case 'finished': {
      const failed = Object.entries(c.scores ?? {})
        .filter(([, v]) => v === false)
        .map(([metric]): Miss => ({ kind: 'failure', line: `${name} fails ${metric}.` }));
      const rehearsal = (c.rehearsal?.failures ?? []).map((f): Miss => ({
        kind: 'failure',
        line:
          `${name}, seed ${String(f.seed)}, fails ${f.invariant}: ${f.message}. Shrunk from ` +
          `${plural(f.faults, 'fault')} to ${String(f.shrunk.length)}: ` +
          `\`${JSON.stringify(f.shrunk)}\`. Replay: \`${f.replay}\``,
      }));
      return [...failed, ...rehearsal];
    }
  }
}

function cell(value: number | boolean | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'pass' : 'fail';
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function rehearsalCell(c: CaseResult): string {
  const r = c.rehearsal;
  if (r === undefined) return '';
  const expected = r.expected === 0 ? '' : `, ${String(r.expected)} ended as expected`;
  return `${plural(r.seeds, 'seed')}, ${plural(r.failures.length, 'failure')}${expected}`;
}

function plural(n: number, word: string): string {
  return `${String(n)} ${word}${n === 1 ? '' : 's'}`;
}
