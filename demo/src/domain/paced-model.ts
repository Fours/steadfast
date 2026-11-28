// The demo's model: the incident's script, answered by step, and paced on the system's virtual
// time. It waits before its first word and between words, at a reading pace, so text streams at
// 1×, freezes when the demo is paused, and a kill cuts it off mid-sentence (decision 0013).

import { ModelError, type Model, type ModelRequest } from '@kylewillett/steadfast';
import type { ScriptEntry } from '@kylewillett/steadfast/testkit';
import type { Faults } from './faults.ts';
import type { Process } from './process.ts';

/** How fast the model writes, in virtual ms. */
export interface Pace {
  /** Before the first word: the model thinking. */
  readonly firstWordMs: number;
  /** Between words. */
  readonly wordMs: number;
}

/** About a minute and a half for the incident at 1× (milestone 3's open question 6). */
export const READING_PACE: Pace = { firstWordMs: 3_000, wordMs: 450 };

/** A request the model was given, and the process that asked. */
export interface RecordedRequest {
  readonly generation: number;
  readonly request: ModelRequest;
}

/** Every request a model of the demo was given, across processes, for the tests. */
export interface RequestLog {
  readonly requests: readonly RecordedRequest[];
  record(request: RecordedRequest): void;
}

/** An empty {@link RequestLog}. */
export function requestLog(): RequestLog {
  const requests: RecordedRequest[] = [];
  return {
    requests,
    record(request) {
      requests.push(request);
    },
  };
}

/** What {@link pacedModel} answers from, and on what. */
export interface PacedModelOptions {
  /** The answer for each step, from step 1. */
  readonly script: readonly ScriptEntry[];
  /** The process it runs in, whose clock it waits on. */
  readonly process: Process;
  readonly faults: Faults;
  /** Where it records each request it answers. */
  readonly log: RequestLog;
  readonly pace?: Pace;
}

/**
 * The step a request is for: one more than the responses in its transcript, as `faultyModel`
 * counts it. So a run resumed after a kill gets the answer for the step it's on.
 */
export function stepOf(request: ModelRequest): number {
  return request.transcript.filter((turn) => turn.role === 'assistant').length + 1;
}

/** `text` as a stream sends it: each word with the whitespace after it, as `scriptedModel` cuts it. */
function wordsOf(text: string): string[] {
  return text.match(/\s*\S+\s*|\s+/g) ?? [];
}

/** A model that answers each step from `script`, a word at a time on the process's clock. */
export function pacedModel(options: PacedModelOptions): Model {
  const { script, process, faults, log } = options;
  const pace = options.pace ?? READING_PACE;
  return {
    name: 'scripted',
    async call(request, { signal, onText }) {
      process.check();
      const fault = faults.takeModelFault();
      if (fault !== undefined) throw fault;
      log.record({ generation: process.generation, request });
      const step = stepOf(request);
      const entry = script[step - 1];
      if (entry === undefined) {
        throw new ModelError(`The script has no answer for step ${String(step)}`, {
          retryable: false,
        });
      }
      const response = typeof entry === 'function' ? await entry(request, step) : entry;
      try {
        await process.wait(pace.firstWordMs, signal);
        const words = wordsOf(response.text);
        for (const [i, word] of words.entries()) {
          if (i > 0) await process.wait(pace.wordMs, signal);
          onText?.(word);
        }
      } catch (error) {
        // Every failure of a model is a ModelError. The call was cut off, so trying it again is
        // fine, though a stopped call's error is never heard.
        throw new ModelError('The call was cut off', { retryable: true, cause: error });
      }
      return response;
    },
  };
}
