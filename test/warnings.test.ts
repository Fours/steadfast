// Milestone 6, T7, and milestone 7's stretch goal: Audition's rounds (0030) found agents reading
// dist/*.js, or getting a test wrong, for what a declaration's TSDoc didn't say. Each fix is a
// warning on the declaration the agent was reading when it went wrong, and this keeps each one there.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { exportsOf, program, root } from './helpers/exports.js';

/** By entry point's subpath: a name, or `Name.member`, and what its TSDoc must say. */
const WARNINGS: Readonly<Record<string, readonly (readonly [string, RegExp])[]>> = {
  '.': [
    ['ToolDef', /doesn't count an `interface` as one/],
    ['ToolDef.idempotent', /never run again once it may have started/],
    ['ToolContext.idempotencyKey', /rather than one built from the input/],
    ['ToolContext.idempotencyKey', /is a new call with a new key/],
    ['ToolDef.run', /A throw becomes an error result/],
    ['Budget.maxSteps', /tools it asks for don't run/],
    ['delegate', /sees nothing of the parent's transcript/],
    ['delegate', /The sub-agent stopped: <outcome>/],
    ['startRun', /in a map by run id/],
    ['RunHandle.decide', /a decision sent as the run finishes/],
    ['readRun', /settle or advance the kit first/],
    ['readRun', /hasn't reached the run when `settle`\s+returns/],
    [
      'ContextOptions.compactAt',
      /the summarizing call is that request and its prompt, not twice it/,
    ],
    ['ContextOptions.compactAt', /room for up to about 190,000/],
  ],
  './testkit': [
    ['scriptedModel', /never resolves is a call that never answers/],
    ['scriptedModel', /give a `summary`/],
    ['ScriptedModelOptions.summary', /Summaries then take no entries from the script/],
    ['ScriptEntry', /isn't given the call's options/],
    ['scriptedModel', /which isn't part of the API/],
  ],
  './evals': [
    ['replay', /a model named otherwise leaves the replay at step 1/],
    ['replay', /not the persistence and clock it was built with/],
    ['ReplayOptions.assume', /a changed budget needs no assumption/],
    ['AgentEnv.model', /Use it as given/],
    ['RecordedRun.events', /e\.event/],
  ],
  './cluster': [
    ['shardRuns', /start about 30/],
    ['ShardRunsOptions.handoffMs', /Raise them together/],
    ['ShardRunsOptions.handoffMs', /The defaults don't/],
  ],
};

const prog = program(ENTRY_POINTS.map((e) => `${root}${e.source}`));
const checker = prog.getTypeChecker();

function docOf(subpath: string, path: string): string {
  const entry = ENTRY_POINTS.find((e) => e.subpath === subpath);
  if (entry === undefined) throw new Error(`no entry point ${subpath}`);
  const [name = '', member] = path.split('.');
  let symbol = exportsOf(prog, `${root}${entry.source}`).get(name);
  if (symbol === undefined) throw new Error(`${subpath} doesn't export ${name}`);
  if (member !== undefined) {
    symbol = symbol.members?.get(ts.escapeLeadingUnderscores(member));
    if (symbol === undefined) throw new Error(`${name} has no member ${member}`);
  }
  const tags = symbol
    .getJsDocTags(checker)
    .map((t) => `@${t.name} ${ts.displayPartsToString(t.text)}`);
  return [ts.displayPartsToString(symbol.getDocumentationComment(checker)), ...tags]
    .join(' ')
    .replace(/\s+/g, ' ');
}

describe('the warnings the rounds asked for', () => {
  const cases = Object.entries(WARNINGS).flatMap(([subpath, list]) =>
    list.map(([path, says]) => [subpath, path, says] as const),
  );

  it.each(cases)('%s %s says %s', (subpath, path, says) => {
    expect(docOf(subpath, path)).toMatch(says);
  });
});
