// What happened in a seed's run, in order, for the Run tab: what the run wrote down in its journal,
// and what happened outside it. The run view shows only the journal, which holds what the run
// learned, never a tool doing its work. A bug like `retry-unsafe-tool` sends a page twice with one
// result written down, so only this, read from the seed's history as the invariants read it
// (decision 0017), shows the second page.
import type { History, JournalEvent, Violation } from '@kylewillett/troupe/rehearsal';
import type { RunEvent } from '@kylewillett/steadfast';
import type { Recording } from '@kylewillett/steadfast/evals';

/** One thing that happened, as the Run tab lists it. */
export interface Happening {
  /** In ms of the run. */
  readonly time: number;
  /** Written down in the journal, a call or a tool outside it, or the process stopping or starting. */
  readonly kind: 'written' | 'model' | 'tool' | 'process';
  /** What happened, in a short sentence with no full stop. */
  readonly words: string;
  /** For something written down: the event's place in the journal, which the run view scrubs to. */
  readonly seq?: number;
  /** The moment the run broke what it must keep to. */
  readonly broke?: true;
}

/** The notes the rehearsal makes outside the journal (src/evals/rehearse-run.ts). */
const MODEL_CALL = 'modelCall';
const TOOL_EFFECT = 'toolEffect';

/**
 * What happened in one run of a seed, in the order it happened: each event its journal took, each
 * call to its model and each of its tools doing its work, and the process killed and started
 * again or shut down. With a violation, the run's own happening at its time is where it broke.
 * @param run the run, by its agent, its id and its journal stream
 * @param journal the journal as the seed ended, which holds each event that was written
 */
export function happenings(
  history: History,
  recording: Recording,
  run: { readonly agent: string; readonly runId: string; readonly stream: string },
  journal: readonly JournalEvent[],
  violation?: Violation,
): Happening[] {
  const events = new Map<number, RunEvent>();
  for (const e of journal) {
    if (e.persistenceId === run.stream) events.set(e.seq, e.event as unknown as RunEvent);
  }
  const tools = new Map<string, string>();
  for (const event of events.values()) {
    if (event.type === 'modelResponded') {
      for (const call of event.response.toolCalls) tools.set(call.id, call.name);
    }
  }
  const unsafe = new Set(
    recording.agents
      .find((a) => a.name === run.agent)
      ?.tools.filter((t) => !t.idempotent)
      .map((t) => t.name),
  );
  const out: Happening[] = [];
  const seen = new Set<string>();
  /** "again" the second time the same thing happens. */
  const again = (key: string): string => {
    const repeat = seen.has(key);
    seen.add(key);
    return repeat ? ' again' : '';
  };
  const writtenSeqs = new Set<number>();
  for (const e of history) {
    if (e.kind === 'db' && e.op === 'journal.append' && e.applied) {
      const where = e.target.lastIndexOf('@');
      const plus = e.target.lastIndexOf('+');
      if (where < 0 || plus < where || e.target.slice(0, where) !== run.stream) continue;
      const after = Number(e.target.slice(where + 1, plus));
      const count = Number(e.target.slice(plus + 1));
      for (let seq = after + 1; seq <= after + count; seq++) {
        const event = events.get(seq);
        if (event === undefined || writtenSeqs.has(seq)) continue;
        writtenSeqs.add(seq);
        out.push({ time: e.time, kind: 'written', seq, words: eventWords(event, tools) });
      }
    } else if (e.kind === 'note') {
      const data = (e.data ?? {}) as {
        runId?: unknown;
        step?: unknown;
        tool?: unknown;
        callId?: unknown;
      };
      if (data.runId !== run.runId) continue;
      if (e.name === MODEL_CALL && typeof data.step === 'number') {
        const step = String(data.step);
        out.push({
          time: e.time,
          kind: 'model',
          words: `Asked the model${again(`model ${step}`)} for step ${step}`,
        });
      } else if (e.name === TOOL_EFFECT && typeof data.tool === 'string') {
        const tool = data.tool;
        const safe = unsafe.has(tool) ? ', which isn’t safe to repeat' : '';
        out.push({
          time: e.time,
          kind: 'tool',
          words: `${tool} did its work${again(`tool ${String(data.callId)}`)}${safe}`,
        });
      }
    } else if (e.kind === 'stop') {
      const words = e.why === 'killed' ? 'The process was killed' : 'The process shut down cleanly';
      out.push({ time: e.time, kind: 'process', words });
    } else if (e.kind === 'start' && e.inc > 0) {
      out.push({
        time: e.time,
        kind: 'process',
        words: 'The process started again, and read the journal back',
      });
    }
  }
  if (violation !== undefined) {
    // The run's own happening at the violation's time, the first there, or else the last before.
    // Never the process's: a run breaks in what it does.
    const own = out.flatMap((h, i) => (h.kind === 'process' ? [] : [{ h, i }]));
    const at =
      own.find(({ h }) => h.time === violation.time) ??
      own.filter(({ h }) => h.time < violation.time).at(-1);
    if (at !== undefined) out[at.i] = { ...at.h, broke: true };
  }
  return out;
}

/** A journaled event in plain words. */
export function eventWords(event: RunEvent, tools: ReadonlyMap<string, string>): string {
  switch (event.type) {
    case 'runStarted':
      return 'The run started';
    case 'modelResponded':
      return `The model’s answer to step ${String(event.step)}`;
    case 'toolFinished':
      return `${tools.get(event.callId) ?? 'A tool'}’s result${event.result.ok ? '' : ', an error'}`;
    case 'attemptFailed':
      return `A failed attempt at step ${String(event.step)}`;
    case 'approvalRequested':
      return `Asked a person to approve ${event.tool}`;
    case 'approvalDecided':
      return event.timedOut === true
        ? `Nobody decided ${tools.get(event.callId) ?? 'the call'} in time`
        : `${event.by} ${event.approved ? 'approved' : 'denied'} ${tools.get(event.callId) ?? 'the call'}`;
    case 'runFinished':
      return `The run finished: ${event.outcome}`;
    case 'subRunClosed':
      return 'A sub-run it stopped reported what it used';
    default:
      // A later version can add events (decision 0028).
      return 'Something this page doesn’t know about';
  }
}
