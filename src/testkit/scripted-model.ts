// A model that answers from a script, for tests that never call a real model.

import type { Model, ModelCallOptions, ModelRequest, ModelResponse } from '../model.js';
import { ModelError } from '../model.js';
import { atStep } from './responses.js';

/**
 * One answer: a response, or a function of the request and the call's number, from 1, counting the
 * calls that took an entry. A function isn't given the call's options, so to answer a run's
 * summarizing call wherever it comes, give `scriptedModel` a `summary`.
 */
export type ScriptEntry =
  ModelResponse | ((request: ModelRequest, call: number) => ModelResponse | Promise<ModelResponse>);

/** Options for {@link scriptedModel}. */
export interface ScriptedModelOptions {
  /** The model's name, recorded in `runStarted`. Default `'scripted'`. */
  readonly name?: string;
  /**
   * Answers every call that has `compacting: true` in its options: a run's summarizing call
   * (`context.compactAt`). A response, or a function of the request and the call's options, whose
   * `step` is the step the run compacts before. Summaries then take no entries from the script,
   * so the script stays one entry per step wherever the run compacts. Without it, a summarizing
   * call takes the next entry, as any call does.
   */
  readonly summary?:
    | ModelResponse
    | ((
        request: ModelRequest,
        options: ModelCallOptions,
      ) => ModelResponse | Promise<ModelResponse>);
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
 * run of hundreds of steps, give a `summary`, as below: it answers every call that reads
 * `compacting: true` from its options, and the script keeps one entry per step. Don't find the
 * summarizing call by the wording of its prompt, which isn't part of the API.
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
 * @example Answering the summary wherever the run compacts
 * ```ts
 * import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';
 *
 * // Reads a page at each of 20 steps, then answers, and summarizes whenever the run asks.
 * const model = scriptedModel(
 *   [
 *     ...Array.from({ length: 20 }, (_, i) => callTool('read_page', { page: i + 1 })),
 *     say('Read all 20 pages: nothing unusual.'),
 *   ],
 *   { summary: (_request, { step = 1 }) => say(`Read pages 1 to ${String(step - 1)}.`) },
 * );
 * ```
 * @throws TypeError if `summary` is neither a response nor a function.
 */
export function scriptedModel(
  script: readonly ScriptEntry[],
  options: ScriptedModelOptions = {},
): ScriptedModel {
  const { summary } = options;
  // Read as unknown, since JavaScript callers can pass anything the type rules out.
  const given: unknown = summary;
  if (
    given !== undefined &&
    typeof given !== 'function' &&
    (typeof given !== 'object' || given === null)
  ) {
    throw new TypeError('scriptedModel: summary must be a response or a function');
  }
  const entries = [...script];
  const requests: ModelRequest[] = [];
  // Calls that took an entry. Summaries don't, when `summary` answers them.
  let call = 0;
  return {
    name: options.name ?? 'scripted',
    requests,
    async call(request, callOptions) {
      const { onText, step } = callOptions;
      requests.push(request);
      let built: ModelResponse;
      if (summary !== undefined && callOptions.compacting === true) {
        built = typeof summary === 'function' ? await summary(request, callOptions) : summary;
      } else {
        call += 1;
        const entry = entries[call - 1];
        if (entry === undefined) {
          throw new ModelError(
            `scriptedModel: call ${String(call)}, but the script has ${String(entries.length)} entries`,
            { retryable: false },
          );
        }
        built = typeof entry === 'function' ? await entry(request, call) : entry;
      }
      // A call id left to its default takes the run's step, so it's unique within the run.
      const response = step === undefined ? built : stepIds(built, step);
      if (onText !== undefined) for (const piece of wordsOf(response.text)) onText(piece);
      return response;
    },
  };
}
