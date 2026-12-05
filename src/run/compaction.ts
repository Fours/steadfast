// Compaction as pure functions (decision 0031): when a run compacts, what the summarizing call is
// asked, what makes its answer a summary, and the turn a summary becomes. The fold builds that
// turn from the journaled summary, so the wording of `summaryTurn` is part of every compacted
// journal once a release has written one: changing it changes what a resumed run sends.

import type { ModelResponse, Turn } from '../model.js';
import type { RunState } from './types.js';

/**
 * The last turn the run asks the model for a summary with. It names what a run needs to carry on,
 * and ends by saying not to call a tool, since a summary that calls one is a failed attempt.
 */
export const COMPACTION_PROMPT =
  'This conversation is about to be replaced by a summary that you write now, so the work can ' +
  'carry on from the summary alone: nothing before it will be sent again. Write it as notes to ' +
  'yourself. Keep the task as it was given; what has been found so far, and where; what has been ' +
  'tried and failed; the decisions made, and why; the questions still open; and the next step. ' +
  'Quote exactly any identifiers, numbers and lines that will matter. Answer with the summary ' +
  'only, and do not call any tool.';

/**
 * Whether the run compacts before its next model call: it's waiting on the model, and the last
 * response in its transcript used at least `compactAt` tokens, input and output together. A
 * compacted transcript has no response in it, so a run never compacts twice in a row, and a
 * paused response is resumed first, since the provider carries on from it.
 */
export function compactionDue(state: RunState, compactAt: number): boolean {
  // Only a running run waits on the model: the fold sets `none` when it finishes.
  if (state.pending.kind !== 'model') return false;
  return transcriptDue(state.transcript, compactAt);
}

/**
 * Whether a run about to ask the model with `transcript` compacts first, as
 * {@link compactionDue} says: what a replay checks a call's transcript with, against the agent as
 * it is now (decision 0034).
 */
export function transcriptDue(transcript: readonly Turn[], compactAt: number): boolean {
  const last = transcript.findLast((turn) => turn.role === 'assistant');
  if (last?.role !== 'assistant' || last.response.stop === 'paused') return false;
  const { usage } = last.response;
  return usage.inputTokens + usage.outputTokens >= compactAt;
}

/**
 * Why `response` isn't a summary, or undefined if it is: it must end its turn with text, and call
 * no tool. Anything else is a failed attempt, and tried again.
 */
export function summaryProblem(response: ModelResponse): string | undefined {
  if (response.toolCalls.length > 0) {
    const names = response.toolCalls.map((c) => c.name).join(', ');
    return `The summary called a tool (${names}) instead of answering with text.`;
  }
  if (response.stop !== 'endTurn') {
    return `The summary stopped with "${response.stop}" instead of ending its turn.`;
  }
  if (response.text.trim() === '') return 'The summary was empty.';
  return undefined;
}

/** The one user turn a compacted transcript holds: the run's input, then the summary. */
export function summaryTurn(input: string, summary: string): Turn {
  return {
    role: 'user',
    text:
      `${input}\n\n` +
      'The conversation about this task grew too long, so it was replaced by this summary of ' +
      'the work so far, written by you. Carry on from it.\n\n' +
      `<summary>\n${summary}\n</summary>`,
  };
}
