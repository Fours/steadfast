// The incident's scripted models, paced like real ones, for runs on a cluster. One model serves
// every run on a node, so it answers by the step a call is for, not by how many calls it has had:
// a call made again after a failover, on another node, gets the same answer. Each call takes one
// to four seconds, the same for the same run and step on any node, waited on the node's own timers.
import { ModelError, type Model } from '@kylewillett/steadfast';
import { scriptedModel, type ScriptEntry } from '@kylewillett/steadfast/testkit';
import { ANALYST, TRIAGE } from '../incident-triage/incident/script.ts';

/** The shortest and longest a call takes at a pace of 1, in ms. */
export const PACE_MS = { min: 1_000, max: 4_000 } as const;

/** A number from 0 to 1 for a string, the same every time: FNV-1a, folded. */
function unit(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0xffffffff;
}

/** How long the call for `runId`'s `step` of `agent` takes, in ms, at `pace`. */
export function paceOf(agent: string, runId: string, step: number, pace: number): number {
  const ms = PACE_MS.min + unit(`${agent}|${runId}|${String(step)}`) * (PACE_MS.max - PACE_MS.min);
  return Math.round(ms * pace);
}

/** Waits `ms`, or rejects once `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ModelError('the call was stopped', { retryable: true }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ModelError('the call was stopped', { retryable: true }));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** A model call as it starts or ends, for the node to record and say. */
export interface ModelCallSeen {
  readonly agent: string;
  readonly runId: string;
  readonly step: number;
  readonly ms: number;
}

/** What {@link pacedModel} takes. */
export interface PacedModelOptions {
  /** A scale on {@link PACE_MS}. */
  readonly pace: number;
  /** Awaited as a call starts, before it waits. */
  readonly onStart?: (call: ModelCallSeen) => Promise<void>;
  /** Called once a call has its answer, before it returns it. */
  readonly onAnswer?: (call: ModelCallSeen) => void;
  /** Waits `ms`, or rejects when `signal` aborts. Default {@link sleep}. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** A model that answers `agent`'s calls from `script`, by step, at a pace. */
export function pacedModel(
  agent: string,
  script: readonly ScriptEntry[],
  options: PacedModelOptions,
): Model {
  const wait = options.wait ?? sleep;
  return {
    name: `scripted:${agent}`,
    async call(request, callOptions) {
      const { runId, step, signal } = callOptions;
      const entry = step === undefined ? undefined : script[step - 1];
      if (runId === undefined || step === undefined || entry === undefined) {
        throw new ModelError(`${agent} has no answer for step ${String(step)}`, {
          retryable: false,
        });
      }
      const call = { agent, runId, step, ms: paceOf(agent, runId, step, options.pace) };
      await options.onStart?.(call);
      await wait(call.ms, signal);
      // A script of one entry answers it, as it would in order: streaming, and functions of the
      // request, such as the last step's look at how the page went, work as they do there.
      const response = await scriptedModel([entry]).call(request, callOptions);
      options.onAnswer?.(call);
      return response;
    },
  };
}

/** The triage agent's and the log analyst's models. */
export function pacedModels(options: PacedModelOptions): {
  readonly triage: Model;
  readonly analyst: Model;
} {
  return {
    triage: pacedModel('triage', TRIAGE, options),
    analyst: pacedModel('log-analyst', ANALYST, options),
  };
}
