// Shared setup for the rehearsals' tests: the example's committed recordings, a scenario for each,
// and ways to read a run's history.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { History, HistoryEntry, NoteEntry } from '@kylewillett/troupe/rehearsal';
import { caseAgents, type CaseName } from '../../examples/incident-triage/evals/cases.ts';
import type { Recording } from '../../src/evals/index.ts';
import {
  rehearseRun,
  rehearseRunWith,
  type RehearseRunOptions,
} from '../../src/evals/rehearse-run.ts';
import type { Plant } from '../../src/internal/plants.ts';
import type { Agent, RunEvent } from '../../src/index.ts';

/** A committed recording of the example's, as the evals read it. */
export function loadCase(name: CaseName): Recording {
  const file = fileURLToPath(
    new URL(`../../examples/incident-triage/evals/recordings/${name}.json`, import.meta.url),
  );
  return JSON.parse(readFileSync(file, 'utf8')) as Recording;
}

/** A case's scenario, with a bug planted if `plant` is given. */
export function caseScenario(
  recording: Recording,
  options: Omit<RehearseRunOptions, 'recording' | 'agents'> & {
    readonly plant?: Plant;
    readonly deadlineMs?: number;
    /** The agents to rehearse, in place of the example's. */
    readonly agents?: readonly Agent[];
  } = {},
) {
  const { plant, deadlineMs, agents: given, ...rest } = options;
  const agents = given ?? caseAgents(deadlineMs === undefined ? {} : { deadlineMs });
  const opts = { recording, agents, ...rest };
  return plant === undefined ? rehearseRun(opts) : rehearseRunWith(opts, { plant });
}

/** The history's notes of one name. */
export function notesOf(history: History, name: string): NoteEntry[] {
  return history.filter((e: HistoryEntry): e is NoteEntry => e.kind === 'note' && e.name === name);
}

/** One run's events as the journal held them at the end, in order. */
export function journalOf(history: History, persistenceId: string): RunEvent[] {
  const last = history.at(-1);
  if (last?.kind !== 'journal') return [];
  return last.events
    .filter((e) => e.persistenceId === persistenceId)
    .sort((a, b) => a.seq - b.seq)
    .map((e) => e.event as RunEvent);
}

/** When the append that wrote `seq` of a stream was applied, in ms of simulation time. */
export function writtenAt(history: History, persistenceId: string, seq: number): number {
  for (const e of history) {
    if (e.kind !== 'db' || e.op !== 'journal.append' || !e.applied) continue;
    const [stream, rest] = [
      e.target.slice(0, e.target.lastIndexOf('@')),
      e.target.slice(e.target.lastIndexOf('@') + 1),
    ];
    const [after, count] = rest.split('+').map(Number) as [number, number];
    if (stream === persistenceId && seq > after && seq <= after + count) return e.time;
  }
  throw new Error(`${persistenceId}#${String(seq)} was never written`);
}

/** The triage run's stream, and the analyst's. */
export const TRIAGE_STREAM = 'run-triage-incident-4211';
export const ANALYST_STREAM = 'run-log-analyst-incident-4211/2.0';
