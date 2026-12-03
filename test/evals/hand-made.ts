// Histories built by hand, entry by entry, for the invariants' edge tests (decision 0029). A
// rehearsal makes histories its own way, and never at the edges these tests need, such as two
// things in the same ms, so each entry here is placed by hand. The journal is the committed 4211
// recording's, which ends as the recording did, so `endsAsRecorded` holds unless a test changes it.

import type { JsonValue } from '@kylewillett/troupe';
import type {
  Fault,
  History,
  HistoryEntry,
  JournalEvent,
  RunEntry,
} from '@kylewillett/troupe/rehearsal';
import type { Recording } from '../../src/evals/index.ts';
import type { RunEvent } from '../../src/index.ts';

/** The leases every hand-made run has: a fast ttl, so failover bounds stay small. */
export const LEASES = { ttlMs: 1_000, renewMs: 300, marginMs: 100 } as const;

/** The run entry a hand-made history starts with. */
export function runEntry(over: Partial<RunEntry> = {}): RunEntry {
  return {
    kind: 'run',
    time: 0,
    seed: 1,
    mode: 'contract',
    nodes: ['node-1', 'node-2', 'node-3'],
    spares: [],
    clients: [],
    durationMs: 200_000,
    quietFrom: 100_000,
    leases: LEASES,
    plan: [],
    ...over,
  };
}

/** A history: its run entry, `entries` in time order, then the journal as it ended at `end`. */
export function history(
  entries: readonly HistoryEntry[],
  journal: readonly JournalEvent[] = [],
  options: { readonly run?: Partial<RunEntry>; readonly end?: number } = {},
): History {
  const sorted = [...entries].sort((a, b) => a.time - b.time);
  const end = options.end ?? Math.max(0, ...entries.map((e) => e.time));
  return [runEntry(options.run), ...sorted, { kind: 'journal', time: end, events: journal }];
}

/** An append of `count` events to `stream`, from `seq` on, applied at `time`. */
export function appended(
  time: number,
  stream: string,
  seq: number,
  count = 1,
  node = 'node-1',
): HistoryEntry {
  return {
    kind: 'db',
    time,
    node,
    op: 'journal.append',
    target: `${stream}@${String(seq - 1)}+${String(count)}`,
    applied: true,
    ok: true,
    reply: 'delivered',
  };
}

/** An append of each of `journal`'s events, one at a time, all at `time`. */
export function allAppended(journal: readonly JournalEvent[], time: number): HistoryEntry[] {
  return journal.map((e) => appended(time, e.persistenceId, e.seq));
}

/** A note a scenario's code made. */
export function note(
  time: number,
  name: string,
  data: Record<string, unknown>,
  node = 'node-1',
  inc = 0,
): HistoryEntry {
  return { kind: 'note', time, node, inc, name, data } as HistoryEntry;
}

/** A fault's beginning or end. */
export function fault(time: number, index: number, phase: 'begin' | 'end', f: Fault): HistoryEntry {
  return { kind: 'fault', time, index, phase, fault: f };
}

/** Both ends of a fault, from `from` to `to`. */
export function faultSpan(index: number, from: number, to: number, f: Fault): HistoryEntry[] {
  return [fault(from, index, 'begin', f), fault(to, index, 'end', f)];
}

/** The path of a run entity: `/system/sharding/run-<agent>/<shard>/<id>`. */
export function runPath(id: string, agent = 'triage', shard = 3): string {
  return `/system/sharding/run-${agent}/${String(shard)}/${id}`;
}

/** A system event from one node incarnation. */
export function event(
  time: number,
  node: string,
  inc: number,
  e: { readonly type: string } & Record<string, unknown>,
): HistoryEntry {
  return { kind: 'event', time, node, inc, event: { at: time, ...e } };
}

/** An entity spawned at `path`. */
export function spawned(time: number, node: string, inc: number, path: string): HistoryEntry {
  return event(time, node, inc, { type: 'spawned', path });
}

/** An entity at `path` stopped. */
export function stopped(time: number, node: string, inc: number, path: string): HistoryEntry {
  return event(time, node, inc, { type: 'stopped', path });
}

/** A node incarnation started. */
export function start(time: number, node: string, inc: number, driftPpm = 0): HistoryEntry {
  return { kind: 'start', time, node, inc, uid: inc + 1, driftPpm };
}

/** A node incarnation's process ended. */
export function stop(
  time: number,
  node: string,
  inc: number,
  why: 'killed' | 'exited' = 'exited',
): HistoryEntry {
  return { kind: 'stop', time, node, inc, why };
}

/**
 * The recording's journal, every run's events in order, with each run id passed through `rename`,
 * so one recording can stand for several copies of a tree.
 */
export function recordedJournal(
  recording: Recording,
  rename: (runId: string) => string = (id) => id,
  change: (runId: string, event: RunEvent, seq: number) => RunEvent = (_id, e) => e,
): JournalEvent[] {
  return recording.runs.flatMap((run) =>
    run.events.map((e) => {
      const runId = rename(run.runId);
      return {
        persistenceId: `run-${run.agent}-${runId}`,
        seq: e.seq,
        // A run event is JSON, though its optional fields keep TypeScript from seeing it.
        event: change(runId, e.event, e.seq) as unknown as JsonValue,
      };
    }),
  );
}
