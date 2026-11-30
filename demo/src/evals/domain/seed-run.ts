// One rehearsed seed's runs, for the run view (milestone 4, T6). The seed's history ends with the
// journal as it stood (Troupe's JournalEntry), and says when each event was written. Put back
// together as a recording, with the recorded agents' specs, the run view opens it with
// `foldRecording` and `recordedAgents`, exactly as it opens any recording (decision 0015), with no
// live system and nothing new in the package. The moment a run broke is the last event its journal
// held at the violation's time. What happened outside the journal comes with it (happenings.ts).
import type { History, JournalEvent, Violation } from '@kylewillett/troupe/rehearsal';
import type { Agent, RunEvent } from '@kylewillett/steadfast';
import type { RecordedRun, Recording } from '@kylewillett/steadfast/evals';
import { happenings, type Happening } from './happenings.ts';

/** A seed's runs, and where the run view opens them. */
export interface SeedRun {
  /** The seed's run tree, as a recording with the recorded one's agents. */
  readonly recording: Recording;
  /** The run that broke: the one the violation names, or the root. */
  readonly runId: string;
  /** The last event that run had journaled when it broke, from 1. */
  readonly seq: number;
  /** When it broke, in ms of the run. */
  readonly time: number;
  /** What happened in that run, written down and not, in order, with where it broke marked. */
  readonly happenings: readonly Happening[];
}

/**
 * The seed's runs as a recording, opened at `violation`, or at the root's end with none.
 * @param recorded the recording the seed rehearsed, whose agents and root it keeps
 * @param agents the rehearsed agents, whose streams name each run
 */
export function seedRun(
  history: History,
  recorded: Recording,
  agents: readonly Agent[],
  violation?: Violation,
): SeedRun {
  const written = writtenAt(history);
  const streams = journalStreams(history);
  // The longest name first, so an agent named `a-b` isn't taken for `a`.
  const named = [...agents].sort((a, b) => b.name.length - a.name.length);
  const order = new Map(recorded.runs.map((r, i) => [r.runId, i]));
  const runs: RecordedRun[] = [];
  const streamOf = new Map<string, string>();
  for (const [stream, events] of streams) {
    const agent = named.find((a) => stream.startsWith(a.persistenceId('')));
    if (agent === undefined) continue;
    streamOf.set(stream.slice(agent.persistenceId('').length), stream);
    runs.push({
      agent: agent.name,
      runId: stream.slice(agent.persistenceId('').length),
      events: events.map((e) => ({
        seq: e.seq,
        timestamp: written.get(`${stream}@${String(e.seq)}`) ?? 0,
        event: e.event as unknown as RunEvent,
      })),
    });
  }
  // The recording's order, root first, then any run it didn't have, by when it began.
  const rank = (r: RecordedRun) => order.get(r.runId) ?? recorded.runs.length;
  runs.sort(
    (a, b) => rank(a) - rank(b) || (a.events[0]?.timestamp ?? 0) - (b.events[0]?.timestamp ?? 0),
  );
  const recording: Recording = { ...recorded, runs };
  const rootId = recorded.root.runId;
  const end = history.at(-1)?.time ?? 0;
  const time = violation?.time ?? end;
  const runId = violation === undefined ? rootId : brokenRun(violation.message, runs, rootId);
  const run = runs.find((r) => r.runId === runId);
  const held = run?.events.filter((e) => e.timestamp <= time).length ?? 0;
  const last = history.at(-1);
  const stream = streamOf.get(runId);
  const happened =
    run === undefined || stream === undefined || last?.kind !== 'journal'
      ? []
      : happenings(history, recorded, { agent: run.agent, runId, stream }, last.events, violation);
  return { recording, runId, seq: Math.max(1, held), time, happenings: happened };
}

/** The run a violation's message names, the longest id first so a sub-run isn't its parent. */
function brokenRun(message: string, runs: readonly RecordedRun[], rootId: string): string {
  const ids = runs.map((r) => r.runId).sort((a, b) => b.length - a.length);
  return ids.find((id) => message.includes(id)) ?? rootId;
}

/** Each stream's events at the run's end, in `seq` order. */
function journalStreams(history: History): Map<string, JournalEvent[]> {
  const streams = new Map<string, JournalEvent[]>();
  const last = history.at(-1);
  if (last?.kind !== 'journal') return streams;
  for (const e of last.events) {
    const list = streams.get(e.persistenceId) ?? [];
    list.push(e);
    streams.set(e.persistenceId, list);
  }
  for (const list of streams.values()) list.sort((a, b) => a.seq - b.seq);
  return streams;
}

/**
 * When each event was first written, by `<stream>@<seq>`, from the database's applied appends,
 * whose target is `<stream>@<after>+<count>`.
 */
function writtenAt(history: History): Map<string, number> {
  const at = new Map<string, number>();
  for (const e of history) {
    if (e.kind !== 'db' || e.op !== 'journal.append' || !e.applied) continue;
    const where = e.target.lastIndexOf('@');
    const plus = e.target.lastIndexOf('+');
    if (where < 0 || plus < where) continue;
    const stream = e.target.slice(0, where);
    const after = Number(e.target.slice(where + 1, plus));
    const count = Number(e.target.slice(plus + 1));
    for (let i = 1; i <= count; i++) {
      const k = `${stream}@${String(after + i)}`;
      if (!at.has(k)) at.set(k, e.time);
    }
  }
  return at;
}
