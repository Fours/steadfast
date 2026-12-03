// Milestone 6, T6: open unions (0028). A minor version can add a kind of history entry (Troupe's
// 0039) or a type of run event, so the invariants skip what they don't know rather than throw or
// fail on it. The one exception is journalFolds, whose job is to say a journal can't be folded,
// and a journal with an event the fold doesn't know can't be.

import type { JsonValue } from '@kylewillett/troupe';
import type { History, HistoryEntry, Invariant } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import { clusterInvariants } from '../../src/evals/cluster-invariants.ts';
import { agentRunInvariants } from '../../src/evals/invariants.ts';
import type { Agent } from '../../src/index.ts';
import { caseScenario, loadCase } from './rehearsal-helpers.ts';

const recording = loadCase('4211-approved');
const ROOT_STREAM = `run-triage-${recording.root.runId}`;
const FINISH_WITHIN = 120_000;

/** An entry of a kind no version of Troupe has, every few entries through `history`. */
function withUnknownEntries(history: History): History {
  return history.flatMap((entry, i): HistoryEntry[] => {
    if (i === 0 || i % 5 !== 0) return [entry];
    const unknown = { kind: 'somethingNew', time: entry.time, node: 'node-1' };
    return [unknown as unknown as HistoryEntry, entry];
  });
}

/** `history` with an event of a type no version of Steadfast has, after the root's last. */
function withUnknownEvent(history: History): History {
  const last = history.at(-1);
  if (last?.kind !== 'journal') throw new Error('the history has no journal');
  const root = last.events.filter((e) => e.persistenceId === ROOT_STREAM);
  const seq = Math.max(...root.map((e) => e.seq)) + 1;
  const event = { type: 'contextCompacted', step: 1 } as JsonValue;
  return [
    ...history.slice(0, -1),
    { ...last, events: [...last.events, { persistenceId: ROOT_STREAM, seq, event }] },
  ];
}

function invariantsFor(history: History, nodes: number): Invariant[] {
  const first = history[0];
  if (first?.kind !== 'run') throw new Error('the history has no run entry');
  const agents = caseAgents();
  const options = { recording, agents, quietFrom: first.quietFrom, finishWithinMs: FINISH_WITHIN };
  const forRuns = agentRunInvariants(options);
  if (nodes === 1) return forRuns;
  const journalFolds = forRuns.find((i) => i.name === 'journalFolds');
  if (journalFolds === undefined) throw new Error('no journalFolds');
  return clusterInvariants({
    root: agents[0] as Agent,
    agents,
    quietFrom: first.quietFrom,
    finishWithinMs: FINISH_WITHIN,
    handoffMs: 2_000,
    journalFolds,
  });
}

const checked = (invariants: readonly Invariant[], history: History) =>
  invariants.map((i) => ({ name: i.name, violations: i.check(history) }));

describe.each([1, 3])('the invariants on %i node(s)', (nodes) => {
  // Seeds with faults, so the invariants have kills, appends and notes to read.
  it.each([1, 2, 3])('skip history entries of a kind they don’t know, at seed %i', async (seed) => {
    const run = await caseScenario(recording, { nodes }).run({ seed });
    const invariants = invariantsFor(run.history, nodes);
    const unknown = withUnknownEntries(run.history);
    expect(unknown.length).toBeGreaterThan(run.history.length);
    expect(checked(invariants, unknown)).toEqual(checked(invariants, run.history));
  });
});

describe('the invariants for agent runs', () => {
  it('skip a run event they don’t know, but journalFolds, which says the journal can’t fold', async () => {
    const run = await caseScenario(recording, { nodes: 1 }).run({ seed: 1 });
    const invariants = invariantsFor(run.history, 1);
    const before = checked(invariants, run.history);
    const after = checked(invariants, withUnknownEvent(run.history));
    const others = (results: typeof before) => results.filter((r) => r.name !== 'journalFolds');
    expect(others(after)).toEqual(others(before));
    const folds = after.find((r) => r.name === 'journalFolds')?.violations ?? [];
    expect(folds).toHaveLength(1);
    expect(folds[0]?.message).toContain('an event of type "contextCompacted"');
  });
});
