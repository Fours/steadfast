// Milestone 6, T6: what 1.0 promises about its unions (0028). Each union a minor version can add
// to says so in its TSDoc, so a user reading it knows a `switch` over it needs a `default`, and
// `Outcome`, the one that's closed, says it is.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { exportsOf, program, root } from './helpers/exports.js';

/** The open unions, by entry point's subpath. */
const OPEN: Readonly<Record<string, readonly string[]>> = {
  '.': [
    'CancelReply',
    'DecideReply',
    'RunEvent',
    'RunMsg',
    'RunProgress',
    'StartReply',
    'StopReason',
    'Turn',
  ],
  './evals': [
    'AgentRunInvariant',
    'CaseOutcome',
    'CLUSTER_INVARIANTS',
    'ClusterInvariant',
    'Divergence',
    'INVARIANTS',
    'ReplayAssumption',
    'STEP_FAULTS',
    'StepFault',
  ],
};

const prog = program(ENTRY_POINTS.map((e) => `${root}${e.source}`));
const checker = prog.getTypeChecker();

function docOf(subpath: string, name: string): string {
  const entry = ENTRY_POINTS.find((e) => e.subpath === subpath);
  if (entry === undefined) throw new Error(`no entry point ${subpath}`);
  const symbol = exportsOf(prog, `${root}${entry.source}`).get(name);
  if (symbol === undefined) throw new Error(`${subpath} doesn't export ${name}`);
  return ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/\s+/g, ' ');
}

describe('open unions', () => {
  const cases = Object.entries(OPEN).flatMap(([subpath, names]) =>
    names.map((name) => [subpath, name] as const),
  );

  it.each(cases)('%s %s says a minor version can add to it', (subpath, name) => {
    expect(docOf(subpath, name)).toMatch(/A minor version can add/);
  });

  it('Outcome says it’s closed, and a new one waits for a major version', () => {
    const doc = docOf('.', 'Outcome');
    expect(doc).toMatch(/Closed/);
    expect(doc).toMatch(/a new outcome waits for a major version/);
    expect(doc).not.toMatch(/A minor version can add/);
  });
});
