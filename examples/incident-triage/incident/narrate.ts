// The incident's narration, built from the run's progress alone: each event once it's journaled,
// by every run in the tree, and model text as it's written. Each event is told two ways: in plain
// words, for the demo's log, and as the terse lines the example prints, which the demo shows a
// click away. It writes nothing itself, so the example prints it to a terminal and the demo to a
// page.

import type {
  JsonValue,
  RunEvent,
  RunProgress,
  RunTimeline,
  TimelineToolCall,
  ToolResult,
} from '@kylewillett/steadfast';

const WIDTH = 96;
/** How far each level of sub-run is indented: under the text of the step that started it. */
export const INDENT = 10;

/** One event, or one recovery, told two ways. */
export interface NarrationLine {
  readonly kind: 'line';
  /** The run it's about. */
  readonly runId: string;
  /** What happened, in a sentence anyone can read. */
  readonly words: string;
  /**
   * The same, as the example prints it: terse lines, without the run's indent. Empty for news the
   * example doesn't print, such as the root's own recovery, which it says in its own words.
   */
  readonly detail: readonly string[];
  /**
   * Set when this event finished a step of the tree, its response and every tool result: how many
   * steps the narrator has seen finish so far, across the tree.
   */
  readonly stepsFinished?: number;
}

/** A piece of model text, as it's written. Only the final response is journaled. */
export interface NarrationText {
  readonly kind: 'text';
  readonly runId: string;
  readonly step: number;
  readonly attempt: number;
  readonly text: string;
}

/** What {@link Narrator.narrate} tells of one progress message. */
export type Narration = NarrationLine | NarrationText;

/** Tells a tree's progress as it happens. */
export interface Narrator {
  /** What the journal says already, for a run this process resumes, so its calls have names. */
  learn(runId: string, timeline: RunTimeline): void;
  /** What one progress message tells, in order. Often nothing, or one line. */
  narrate(progress: RunProgress): Narration[];
}

/** `value`, cut to fit a line. */
export function short(value: JsonValue | string): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > WIDTH ? `${text.slice(0, WIDTH - 1)}…` : text;
}

/** A run's indent: one level for each `/` in its id, since a sub-run's id extends its parent's. */
export function indentOf(runId: string): string {
  return ' '.repeat(INDENT * (runId.split('/').length - 1));
}

function tag(step: number): string {
  return `step ${String(step)}`.padEnd(INDENT);
}

/** Token counts, as the example prints them. */
export function tokens(usage: { inputTokens: number; outputTokens: number }): string {
  return `${usage.inputTokens.toLocaleString('en')} tokens in, ${usage.outputTokens.toLocaleString('en')} out`;
}

/** A tool's result, as the example prints it. */
export function result(r: ToolResult): string {
  if (r.ok) return `ok ${short(r.output)}`;
  return r.interrupted === true ? `INTERRUPTED: ${r.error}` : `error: ${r.error}`;
}

/** Who a run is, in words: the root is the triage agent, and its sub-runs the log analyst. */
export function whoIs(runId: string): string {
  return runId.includes('/') ? 'The log analyst' : 'The triage agent';
}

function possessive(name: string): string {
  return name.endsWith('s') ? `${name}'` : `${name}'s`;
}

function field(input: JsonValue, key: string): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined;
  // An array is ruled out above, but readonly arrays don't narrow away.
  const value = (input as Readonly<Record<string, JsonValue>>)[key];
  return typeof value === 'string' ? value : undefined;
}

/** What a call to `name` with `input` does, in words, as the agent asks for it. */
function asking(name: string, input: JsonValue): string {
  const service = field(input, 'service') ?? 'a service';
  switch (name) {
    case 'read_log':
      return `is reading ${possessive(service)} log`;
    case 'query_metrics':
      return `is checking ${possessive(service)} ${field(input, 'metric') ?? 'metrics'}`;
    case 'page_oncall':
      return `wants to page ${possessive(field(input, 'team') ?? 'a team')} on-call`;
    case 'ask_log_analyst':
      return 'hands log reading to the log analyst';
    default:
      return `calls ${name}`;
  }
}

/** What a call is, in words, for its approval. */
function subject(name: string, input: JsonValue): string {
  return name === 'page_oncall'
    ? `the page to ${possessive(field(input, 'team') ?? 'a team')} on-call`
    : `the call to ${name}`;
}

/** What a call's result says, in words. */
function answered(name: string, input: JsonValue, r: ToolResult): string {
  if (!r.ok) {
    if (r.interrupted === true) {
      return `${name} may or may not have run: it was cut off, and isn't safe to run twice, so the model is told instead.`;
    }
    return `${name} didn't work: ${r.error}`;
  }
  const service = field(input, 'service') ?? 'the service';
  switch (name) {
    case 'read_log':
      return `${possessive(service)} log is in.`;
    case 'query_metrics':
      return `${possessive(service)} ${field(input, 'metric') ?? 'metric'} is in.`;
    case 'page_oncall':
      return `The page to ${possessive(field(input, 'team') ?? 'the team')} on-call went out.`;
    case 'ask_log_analyst':
      return 'The log analyst reported back.';
    default:
      return `${name} answered.`;
  }
}

const OUTCOMES: Readonly<Record<string, string>> = {
  completed: 'finished',
  cancelled: 'was cancelled',
  failed: 'failed',
  refused: 'refused',
  maxOutputTokens: 'ran out of output tokens',
  stepsExceeded: 'ran out of steps',
  tokensExceeded: 'ran out of tokens',
  deadlineExceeded: 'ran out of time',
};

/** Tells a tree's progress as it happens, in words and as the example's lines. */
export function narrator(): Narrator {
  // Tool calls by run and call id, since a tool's result names only its call.
  const calls = new Map<string, { readonly name: string; readonly input: JsonValue }>();
  // How many tool results each run's step still waits on.
  const waiting = new Map<string, number>();
  // Which steps' text has streamed, so it isn't told again with the response.
  const streamed = new Set<string>();
  let finished = 0;

  const key = (runId: string, step: number) => `${runId} ${String(step)}`;

  function journaled(runId: string, event: RunEvent): NarrationLine | undefined {
    const who = whoIs(runId);
    const root = !runId.includes('/');
    const line = (words: string, ...detail: string[]): NarrationLine => ({
      kind: 'line',
      runId,
      words,
      detail,
    });
    const finishStep = (narration: NarrationLine): NarrationLine => ({
      ...narration,
      stepsFinished: ++finished,
    });
    const call = (callId: string) => calls.get(`${runId} ${callId}`);
    const name = (callId: string) => call(callId)?.name ?? callId;
    switch (event.type) {
      case 'runStarted':
        return root
          ? line(
              `${who} takes ${runId}: "${event.input}"`,
              `started on ${event.model}: ${JSON.stringify(event.input)}`,
            )
          : line(
              `${who} starts work: "${short(event.input)}"`,
              `${event.agent} started on ${event.model}: ${short(JSON.stringify(event.input))}`,
            );
      case 'modelResponded': {
        const { response, step } = event;
        for (const c of response.toolCalls) {
          calls.set(`${runId} ${c.id}`, { name: c.name, input: c.input });
        }
        const asks = response.toolCalls.map((c) => c.name).join(', ');
        const detail = [
          `${tag(step)}model (${tokens(response.usage)})` + (asks ? ` asks for ${asks}` : ''),
        ];
        if (response.text !== '' && asks && !streamed.has(key(runId, step))) {
          detail.push(`${' '.repeat(INDENT)}"${short(response.text)}"`);
        }
        if (response.toolCalls.length === 0) {
          return finishStep(line(`${who} has its answer.`, ...detail));
        }
        waiting.set(key(runId, step), response.toolCalls.length);
        const doing = response.toolCalls.map((c) => asking(c.name, c.input)).join(', and ');
        return line(`${who} ${doing}.`, ...detail);
      }
      case 'toolFinished': {
        const c = call(event.callId);
        const told = line(
          answered(c?.name ?? event.callId, c?.input ?? null, event.result),
          `${tag(event.step)}${name(event.callId)} ${result(event.result)}`,
        );
        const left = (waiting.get(key(runId, event.step)) ?? 1) - 1;
        waiting.set(key(runId, event.step), left);
        return left === 0 ? finishStep(told) : told;
      }
      case 'approvalRequested':
        return line(
          `${who} waits for a person to approve ${subject(event.tool, event.input)}.`,
          `${tag(event.step)}${event.tool} waits for a person's approval`,
        );
      case 'approvalDecided': {
        const what = subject(name(event.callId), call(event.callId)?.input ?? null);
        if (event.timedOut === true) {
          return line(
            `Nobody decided on ${what} in time, so it's denied.`,
            `${tag(event.step)}${name(event.callId)}: nobody decided in time`,
          );
        }
        const verdict = event.approved ? 'approved' : 'denied';
        return line(
          `${verdict === 'approved' ? 'Approved' : 'Denied'} by ${event.by}: ${what}.`,
          `${tag(event.step)}${name(event.callId)} ${verdict} by ${event.by}`,
        );
      }
      case 'attemptFailed': {
        const what = event.target.kind === 'model' ? 'model call' : name(event.target.callId);
        const words =
          event.target.kind === 'model'
            ? `${possessive(who)} model call failed (${event.error.message}). It will try again after a wait.`
            : `${what} failed (${event.error.message}). It's restarted with backoff.`;
        return line(
          words,
          `${tag(event.step)}${what} failed: ${event.error.message}. Restarting with backoff.`,
        );
      }
      case 'runFinished':
        return line(
          `${who} ${OUTCOMES[event.outcome] ?? event.outcome}: "${root ? event.text : short(event.text)}"`,
          `finished: ${event.outcome}`,
          `  ${root ? event.text : short(event.text)}`,
        );
      case 'subRunClosed':
        return line(
          `${who} counts what ${whoIs(event.runId)} used before it was stopped.`,
          `closed ${event.runId} (${tokens(event.usage)})`,
        );
      default:
        // A later version can add events (decision 0028), and one this narration doesn't know
        // isn't told.
        return undefined;
    }
  }

  return {
    learn(runId, timeline) {
      for (const s of timeline.steps) {
        for (const c of s.tools)
          calls.set(`${runId} ${c.callId}`, { name: c.name, input: c.input });
        const left = s.tools.filter((t) => t.result === undefined).length;
        if (left > 0) waiting.set(key(runId, s.step), left);
      }
    },
    narrate(progress) {
      switch (progress.type) {
        case 'journaled': {
          const told = journaled(progress.runId, progress.event);
          return told === undefined ? [] : [told];
        }
        case 'text':
          streamed.add(key(progress.runId, progress.step));
          return [{ kind: 'text', ...progress }];
        case 'resumed': {
          if (progress.seq === 0) return [];
          // The example says the root's resumption in its own words. A sub-run's is news.
          const { runId, seq } = progress;
          const detail = runId.includes('/')
            ? [`${runId} resumes from its journal, at event ${String(seq)}`]
            : [];
          return [
            {
              kind: 'line',
              runId,
              words: `${whoIs(runId)} comes back from its journal, at event ${String(seq)}.`,
              detail,
            },
          ];
        }
        case 'compacting':
          return [
            {
              kind: 'line',
              runId: progress.runId,
              words: `${whoIs(progress.runId)} summarizes its work so far, to carry on from the summary.`,
              detail: [],
            },
          ];
        default:
          // A later version can add progress types (decision 0028), and one this narration
          // doesn't know isn't told.
          return [];
      }
    },
  };
}

/** The calls in a run's journal still waiting for a person's decision. */
export function waitingApprovals(timeline: RunTimeline): TimelineToolCall[] {
  if (timeline.state.phase !== 'running') return [];
  return (timeline.steps.at(-1)?.tools ?? []).filter(
    (t) => t.approval !== undefined && t.approval.decision === undefined,
  );
}
