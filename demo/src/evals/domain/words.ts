// The invariants for agent runs (decision 0017), in plain words, for a reader who doesn't read the
// code. Each says what a run must do, so "seed 142 broke it" reads as what went wrong.
//
// From the invariants' own file rather than /evals, so the page's own chunk doesn't load
// Rehearsal, which only its worker runs.
import { INVARIANTS, type AgentRunInvariant } from '../../../../src/evals/invariants.ts';

/** What each invariant asks of every seed's run. */
export const INVARIANT_WORDS: Readonly<Record<AgentRunInvariant, string>> = {
  endsAsRecorded: 'It ends as its recording did, with the same answer.',
  noRepeatedCalls: 'It never asks the model again for an answer it already wrote down.',
  atMostOnceEffects: 'A tool that isn’t safe to repeat, such as paging someone, never runs twice.',
  stableIdempotencyKeys: 'A tool call keeps its idempotency key when it’s retried.',
  journalFolds: 'Its journal reads back as a run, with no event missing or out of place.',
  budgetsHold: 'It keeps to its budget of steps, tokens and time.',
  finishes: 'It finishes once the faults are over.',
  approvalsSurvive: 'A tool that needs a person’s say-so never runs without it.',
  compactsCleanly:
    'It summarizes its conversation only between steps, and carries on from the summary.',
};

/** Every invariant, in the order they're checked, with its words. */
export const CHECKS: readonly { readonly name: AgentRunInvariant; readonly words: string }[] =
  INVARIANTS.map((name) => ({ name, words: INVARIANT_WORDS[name] }));

/** An invariant's words, or its name for one this page doesn't know, such as a stalled run. */
export function invariantWords(name: string): string {
  if (name === 'stalled') return 'It keeps moving: a run that stalls breaks this.';
  return (INVARIANT_WORDS as Readonly<Record<string, string>>)[name] ?? name;
}
