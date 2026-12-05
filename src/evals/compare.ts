// How a replay says where a run left its recording (decision 0016): the kinds of divergence, and
// the pure comparisons that find them. Each divergence is data, for a report to group and count,
// and a sentence, for a person, which reads after "left its recording at step 2: ".

import type { JsonValue } from '../json.js';
import type { ToolResult, ToolSpec, Turn } from '../model.js';
import { canonicalJson } from '../run/fingerprint.js';
import type { Outcome } from '../run/types.js';

/** How a run ended: its outcome and its final text. */
export interface Ending {
  /** How it finished. */
  readonly outcome: Outcome;
  /** Its final text, or why it stopped. */
  readonly text: string;
}

/**
 * What a replay may carry on past, as if the model would answer as it did (decision 0016). A
 * minor version can add assumptions, so a `switch` over one needs a `default` (decision 0028).
 * `'compaction'` replays each agent with its recorded `context`, so the runs compact where the
 * recording's did, whatever the agent's `compactAt` is now (decision 0034).
 */
export type ReplayAssumption = 'system' | 'tools' | 'model' | 'compaction';

/**
 * Why a replay left its recording: what was recorded, and what happened now. A minor version can
 * add kinds, and fields to one, so a `switch` over `kind` needs a `default` (decision 0028).
 */
export type Divergence =
  /** A call's result isn't the one the recording's next request was made with. */
  | {
      readonly kind: 'toolResult';
      readonly message: string;
      /** The call whose result differs. */
      readonly callId: string;
      /** The tool it called. */
      readonly tool: string;
      /** The result the recording has. */
      readonly recorded: ToolResult;
      /** The result the replay got. */
      readonly now: ToolResult;
    }
  /** The tool's `parse` now rejects the input the recorded response gave it. */
  | {
      readonly kind: 'inputRejected';
      readonly message: string;
      readonly callId: string;
      readonly tool: string;
      /** Why `parse` rejected it, as the model would be told. */
      readonly error: string;
    }
  /** The recorded response calls a tool the agent no longer has. */
  | {
      readonly kind: 'toolRemoved';
      readonly message: string;
      readonly callId: string;
      readonly tool: string;
    }
  /** A call that needed no approval when it was recorded needs one now. */
  | {
      readonly kind: 'approvalNeeded';
      readonly message: string;
      readonly callId: string;
      readonly tool: string;
    }
  /** A call that waited for approval when it was recorded needs none now. */
  | {
      readonly kind: 'approvalNotNeeded';
      readonly message: string;
      readonly callId: string;
      readonly tool: string;
    }
  /** The run now stops on its budget where the recording didn't. */
  | {
      readonly kind: 'budget';
      readonly message: string;
      /** How the run ends now: `stepsExceeded`, `tokensExceeded` or `deadlineExceeded`. */
      readonly now: Ending;
      /** How the recorded run ended, if it had by then. */
      readonly recorded?: Ending;
    }
  /** The system prompt isn't the one the recorded request was made with. */
  | {
      readonly kind: 'system';
      readonly message: string;
      readonly recorded: string;
      readonly now: string;
    }
  /** The tools the model is told about aren't the ones it was told about. */
  | {
      readonly kind: 'tools';
      readonly message: string;
      /** What changed first: a tool's description or input schema, a tool added or gone, or their order. */
      readonly change: 'description' | 'input' | 'added' | 'removed' | 'order';
      /** The tool it changed in. Missing for `order`. */
      readonly tool?: string;
    }
  /** Another model would answer: the agent's model's name isn't the recorded one. */
  | {
      readonly kind: 'model';
      readonly message: string;
      readonly recorded: string;
      readonly now: string;
    }
  /** The run asked for a step its recording never reached. */
  | {
      readonly kind: 'pastRecording';
      readonly message: string;
      /** How the recorded run ended instead. */
      readonly recorded?: Ending;
    }
  /** The run ended another way, or never ended, for a reason none of the other kinds names. */
  | {
      readonly kind: 'ending';
      readonly message: string;
      readonly recorded?: Ending;
      /** Missing when the run never finished. */
      readonly now?: Ending;
    }
  /** The transcript differs somewhere other than a call's result. */
  | { readonly kind: 'transcript'; readonly message: string; readonly turn: number }
  /**
   * The run compacts its transcript where its recording didn't, or doesn't where it did
   * (decision 0034): its agent's `context` has changed.
   */
  | {
      readonly kind: 'compaction';
      readonly message: string;
      /**
       * The step the recording compacted before, from the step the run left at on. Missing when it
       * didn't compact again.
       */
      readonly recorded?: number;
      /** The step the run now compacts before. Missing when it now doesn't compact there. */
      readonly now?: number;
    };

/** Whether two JSON values are the same value, whatever their keys' order. */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a as JsonValue) === canonicalJson(b as JsonValue);
}

/** Where a request's transcript first departs from the recorded one. */
export interface TranscriptDeparture {
  /** The index of the first turn that differs. */
  readonly turn: number;
  /** When it's a batch of results: the first call whose result differs. */
  readonly call?: {
    readonly callId: string;
    readonly tool: string;
    readonly recorded: ToolResult;
    readonly now: ToolResult;
  };
}

/** The first turn at which `now` differs from `recorded`, or undefined when they're the same. */
export function transcriptDeparture(
  recorded: readonly Turn[],
  now: readonly Turn[],
): TranscriptDeparture | undefined {
  const length = Math.max(recorded.length, now.length);
  for (let turn = 0; turn < length; turn++) {
    const was = recorded[turn];
    const is = now[turn];
    if (sameJson(was, is)) continue;
    if (was?.role !== 'toolResults' || is?.role !== 'toolResults') return { turn };
    const asked = recorded[turn - 1];
    const calls = asked?.role === 'assistant' ? asked.response.toolCalls : [];
    for (const result of was.results) {
      const other = is.results.find((r) => r.callId === result.callId);
      if (other !== undefined && sameJson(result.result, other.result)) continue;
      if (other === undefined) return { turn };
      const tool = calls.find((c) => c.id === result.callId)?.name ?? '';
      return {
        turn,
        call: { callId: result.callId, tool, recorded: result.result, now: other.result },
      };
    }
    return { turn };
  }
  return undefined;
}

/** A transcript departure as a divergence, for a call that isn't a delegation's. */
export function departureDivergence(departure: TranscriptDeparture): Divergence {
  const { call } = departure;
  if (call === undefined) {
    return {
      kind: 'transcript',
      message: `the transcript differs at turn ${String(departure.turn)}`,
      turn: departure.turn,
    };
  }
  return {
    kind: 'toolResult',
    message: `${call.tool} returned a different result`,
    ...call,
  };
}

/** What changed first between the recorded tool specs and the ones the model is told about now. */
export function toolsChange(
  recorded: readonly ToolSpec[],
  now: readonly ToolSpec[],
): Divergence | undefined {
  const tools = (
    change: 'description' | 'input' | 'added' | 'removed',
    tool: string,
    what: string,
  ) => ({ kind: 'tools', message: what, change, tool }) as const;
  for (const was of recorded) {
    const is = now.find((t) => t.name === was.name);
    if (is === undefined) return tools('removed', was.name, `the agent no longer has ${was.name}`);
  }
  for (const is of now) {
    if (!recorded.some((t) => t.name === is.name)) {
      return tools('added', is.name, `the agent has a new tool, ${is.name}`);
    }
  }
  for (const was of recorded) {
    // Every recorded name is in `now`, checked above.
    const is = now.find((t) => t.name === was.name) as ToolSpec;
    if (was.description !== is.description) {
      return tools('description', was.name, `${was.name}'s description has changed`);
    }
    if (!sameJson(was.input, is.input)) {
      return tools('input', was.name, `${was.name}'s input schema has changed`);
    }
  }
  if (recorded.some((t, i) => t.name !== now[i]?.name)) {
    return { kind: 'tools', message: 'the tools are in another order', change: 'order' };
  }
  return undefined;
}

const BUDGETS: ReadonlySet<Outcome> = new Set([
  'stepsExceeded',
  'tokensExceeded',
  'deadlineExceeded',
]);

/** How a run's ending departs from its recorded one, or undefined when they're the same. */
export function endingChange(
  recorded: Ending | undefined,
  now: Ending | undefined,
): Divergence | undefined {
  if (sameJson(recorded ?? null, now ?? null)) return undefined;
  const was = recorded === undefined ? {} : { recorded };
  if (now === undefined) {
    return { kind: 'ending', message: 'the run no longer finishes', ...was };
  }
  if (BUDGETS.has(now.outcome) && recorded?.outcome !== now.outcome) {
    return { kind: 'budget', message: `the run now stops on its budget: ${now.text}`, now, ...was };
  }
  const message =
    recorded === undefined
      ? `the run now ends ${now.outcome}, where its recording never ended`
      : recorded.outcome === now.outcome
        ? `the run still ends ${now.outcome}, but with other text`
        : `the run now ends ${now.outcome}, not ${recorded.outcome}`;
  return { kind: 'ending', message, ...was, now };
}

/**
 * How a run's compaction before `step` departs from its recording's: it compacts now and the
 * recording didn't, or the other way round. `recordedSteps` are the steps the recording compacted
 * before, in order. Undefined when they agree.
 */
export function compactionChange(
  step: number,
  recordedSteps: readonly number[],
  compactsNow: boolean,
): Divergence | undefined {
  const recordedHere = recordedSteps.includes(step);
  if (recordedHere === compactsNow) return undefined;
  const at = (n: number) => `before step ${String(n)}`;
  if (!compactsNow) {
    return {
      kind: 'compaction',
      message: `the recording compacted ${at(step)}, and the run now doesn't`,
      recorded: step,
    };
  }
  const next = recordedSteps.find((s) => s > step);
  return {
    kind: 'compaction',
    message:
      next === undefined
        ? `the run now compacts ${at(step)}, and the recording didn't compact there`
        : `the run now compacts ${at(step)}, and the recording compacted ${at(next)}`,
    ...(next === undefined ? {} : { recorded: next }),
    now: step,
  };
}
