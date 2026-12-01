// What the journal says about runs on a cluster, read back after the processes have stopped, from
// the events and the tag each node put on what it appended (examples/cluster/journal-tap.ts). Pure,
// so test/cluster-example/journal.test.ts checks it on hand-made rows that break it.
import { writerOf } from '../../examples/cluster/journal-tap.ts';

/** One event as the harness reads it back. */
export interface JournalRow {
  readonly id: string;
  readonly seq: number;
  readonly event: Readonly<Record<string, unknown>>;
  readonly tags: readonly string[];
}

function byStream(rows: readonly JournalRow[]): Map<string, JournalRow[]> {
  const streams = new Map<string, JournalRow[]>();
  for (const row of rows) {
    const list = streams.get(row.id) ?? [];
    list.push(row);
    streams.set(row.id, list);
  }
  for (const list of streams.values()) list.sort((a, b) => a.seq - b.seq);
  return streams;
}

/**
 * The ways a stream shows two incarnations of a run live at once: an incarnation that wrote again
 * after a later one had written, so their writes interleave. Also a gap in the sequence numbers,
 * and an event no node tagged. Empty when every stream is clean.
 */
export function overlapProblems(rows: readonly JournalRow[]): string[] {
  const problems: string[] = [];
  for (const [id, list] of byStream(rows)) {
    const done = new Set<string>();
    let current: string | undefined;
    list.forEach((row, i) => {
      if (row.seq !== i + 1) {
        problems.push(`${id}: seq ${String(row.seq)} at position ${String(i + 1)}`);
      }
      const writer = writerOf(row.tags);
      if (writer === undefined) {
        problems.push(`${id}: seq ${String(row.seq)} has no node tag`);
        return;
      }
      if (writer === current) return;
      if (done.has(writer)) {
        problems.push(
          `${id}: ${writer} wrote seq ${String(row.seq)} after a later incarnation had written`,
        );
      }
      if (current !== undefined) done.add(current);
      current = writer;
    });
  }
  return problems;
}

/** How many incarnations wrote to each stream: more than one is a run that moved. */
export function writersByStream(rows: readonly JournalRow[]): Map<string, string[]> {
  const writers = new Map<string, string[]>();
  for (const [id, list] of byStream(rows)) {
    const seen: string[] = [];
    for (const row of list) {
      const writer = writerOf(row.tags);
      if (writer !== undefined && seen.at(-1) !== writer) seen.push(writer);
    }
    writers.set(id, seen);
  }
  return writers;
}

/** Every tool result reported as interrupted: a call a kill or a drain cut off. */
export function interruptedTools(rows: readonly JournalRow[]): string[] {
  return rows
    .filter((row) => {
      const { type, result } = row.event as { type?: unknown; result?: { interrupted?: unknown } };
      return type === 'toolFinished' && result?.interrupted === true;
    })
    .map((row) => `${row.id}: seq ${String(row.seq)}`);
}

/** Each root run's outcome, by its id, from the triage agent's streams. */
export function rootOutcomes(rows: readonly JournalRow[]): Map<string, string> {
  const prefix = 'run-triage-';
  const outcomes = new Map<string, string>();
  for (const row of rows) {
    if (!row.id.startsWith(prefix) || row.id.includes('/')) continue;
    const { type, outcome } = row.event as { type?: unknown; outcome?: unknown };
    if (type === 'runFinished') outcomes.set(row.id.slice(prefix.length), String(outcome));
  }
  return outcomes;
}
