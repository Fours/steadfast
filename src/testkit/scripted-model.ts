// A model that answers from a script, for tests that never call a real model.

import type { Model, ModelRequest, ModelResponse } from '../model.js';
import { ModelError } from '../model.js';
import { atStep } from './responses.js';

/**
 * One answer: a response, or a function of the request and the call's number, from 1. A function
 * isn't given the call's options, so it can't tell a run's summarizing call from a step's.
 */
export type ScriptEntry =
  ModelResponse | ((request: ModelRequest, call: number) => ModelResponse | Promise<ModelResponse>);

/** Options for {@link scriptedModel}. */
export interface ScriptedModelOptions {
  /** The model's name, recorded in `runStarted`. Default `'scripted'`. */
  readonly name?: string;
}

/** A `Model` that answers from a script, and records what it was asked. */
export interface ScriptedModel extends Model {
  /** Every request, in the order it came, including any past the end of the script. */
  readonly requests: readonly ModelRequest[];
}

/**
 * `text` in the pieces a stream would send: each word with the whitespace after it, so the pieces
 * join back into exactly `text`. Whitespace before the first word goes with it.
 */
function wordsOf(text: string): string[] {
  // Text that's all whitespace is one piece, so the pieces always join back into the text.
  return text.match(/\s*\S+\s*|\s+/g) ?? [];
}

/** `response` with its default call ids at `step`, or a `ModelError` if one collides. */
function stepIds(response: ModelResponse, step: number): ModelResponse {
  try {
    return atStep(response, step);
  } catch (error) {
    throw new ModelError((error as Error).message, { retryable: false });
  }
}

/**
 * A model that answers each call with the next entry of `script`. It streams each response's text
 * to `onText` a word at a time, with no delay, before it answers, so tests see streamed text on
 * virtual time. A call past the end throws a `ModelError` that isn't retryable, so a run
 * that calls the model more than expected ends `failed` and its test notices. A tool call whose
 * id a script left to its default is given the run's step, as `<name>_<step>_<n>`.
 *
 * An entry can be a function, and one that never resolves is a call that never answers: a run
 * held mid-step, for a test that stops it there. Entries are used in the order of calls, not
 * steps, so a model made for after a restart starts at the step the run resumes at.
 *
 * A run that compacts (`context.compactAt`) asks for its summary with a call of its own, which
 * takes the next entry. Where a test knows the step, put a `say` there. Where it doesn't, as in a
 * run of hundreds of steps, write a `Model` whose `call` reads `compacting: true` from its options,
 * as the README's "Long runs" does. Don't find the summarizing call by the wording of its prompt,
 * which isn't part of the API.
 * @example A run stopped mid-step, and resumed with a new model
 * ```ts
 * import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';
 *
 * // Step 1 asks for a tool, and step 2's call never answers.
 * const before = scriptedModel([
 *   callTool('refund', { orderId: 'o-1' }),
 *   () => new Promise<never>(() => undefined),
 * ]);
 * // After the restart, the run resumes at step 2, which this model answers.
 * const after = scriptedModel([say('Refunded order o-1.')]);
 * ```
 */
export function scriptedModel(
  script: readonly ScriptEntry[],
  options: ScriptedModelOptions = {},
): ScriptedModel {
  const entries = [...script];
  const requests: ModelRequest[] = [];
  return {
    name: options.name ?? 'scripted',
    requests,
    async call(request, { onText, step }) {
      requests.push(request);
      const call = requests.length;
      const entry = entries[call - 1];
      if (entry === undefined) {
        throw new ModelError(
          `scriptedModel: call ${String(call)}, but the script has ${String(entries.length)} entries`,
          { retryable: false },
        );
      }
      const built = typeof entry === 'function' ? await entry(request, call) : entry;
      // A call id left to its default takes the run's step, so it's unique within the run.
      const response = step === undefined ? built : stepIds(built, step);
      if (onText !== undefined) for (const piece of wordsOf(response.text)) onText(piece);
      return response;
    },
  };
}
