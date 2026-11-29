// Shared setup for the eval harness's tests: the example's cases on their committed recordings,
// models that answer the example's script by step, and a way to run a live eval to its end on the
// testkit's virtual time.

import type { TestKit } from '@kylewillett/troupe/testkit';
import { CASES, type CaseName } from '../../examples/incident-triage/evals/cases.ts';
import { incidentCases, type Change } from '../../examples/incident-triage/evals/eval-cases.ts';
import { TRIAGE_AGENT } from '../../examples/incident-triage/incident/agents.ts';
import { ANALYST, TRIAGE } from '../../examples/incident-triage/incident/script.ts';
import type { Recording } from '../../src/evals/index.ts';
import type { Model, ModelCallOptions, ModelRequest, ModelResponse } from '../../src/index.ts';
import type { ScriptEntry } from '../../src/testkit/index.ts';
import { loadCase } from './rehearsal-helpers.ts';

/** Every case's committed recording, by name. */
export function recordings(): Record<CaseName, Recording> {
  return Object.fromEntries(CASES.map((n) => [n, loadCase(n)])) as Record<CaseName, Recording>;
}

/** The example's cases on their committed recordings. */
export function cases(change?: Change) {
  return incidentCases({ recordings: recordings(), ...(change === undefined ? {} : { change }) });
}

/** A model call, as {@link stepModels} saw it. */
export interface Call {
  readonly case: string;
  readonly agent: string;
  readonly runId: string;
  readonly step: number;
}

/** What a test can do to a model call before it's answered. */
export type Hook = (call: Call, signal: AbortSignal) => Promise<void> | void;

/**
 * Models that answer the example's script by the step they're asked for, not by how many calls
 * came before, so a resumed run is answered right with no counting. Named as the scripted models
 * are, so their recordings replay against the example's agents. Every call goes in `calls`.
 */
export function stepModels(calls: Call[], hook?: Hook) {
  return (caseName: string, agent: string): Model => {
    const script = agent === TRIAGE_AGENT ? TRIAGE : ANALYST;
    return {
      name: 'scripted',
      call: async (request: ModelRequest, options: ModelCallOptions): Promise<ModelResponse> => {
        const step = options.step ?? 0;
        const call = { case: caseName, agent, runId: options.runId ?? '', step };
        calls.push(call);
        await hook?.(call, options.signal);
        const entry = script[step - 1] as ScriptEntry;
        return typeof entry === 'function' ? entry(request, step) : entry;
      },
    };
  };
}

/** Event-loop turns to wait, with no timer left, for a case's journal reads to come back. */
const IDLE_TURNS = 20;

/**
 * Runs the kit's virtual time until `done` settles, or until `until` says to stop. Between one
 * case and the next, the harness reads the finished run's journal and records it, which settles
 * on the event loop rather than the kit's dispatcher, so with no timer left it yields a turn of
 * the loop, with no time passing, before deciding there's nothing more to run.
 */
export async function drive<T>(
  kit: TestKit,
  done: Promise<T>,
  until: () => boolean = () => false,
): Promise<{ settled: boolean }> {
  const state = { settled: false };
  done.then(
    () => (state.settled = true),
    () => (state.settled = true),
  );
  await kit.settle();
  let idle = 0;
  while (!state.settled && !until()) {
    const next = kit.scheduler.nextTimerAt();
    if (next === undefined) {
      if (idle++ === IDLE_TURNS) break;
      await new Promise((resolve) => setImmediate(resolve));
      await kit.settle();
      continue;
    }
    idle = 0;
    await kit.advance(Math.max(0, next - kit.scheduler.now()));
    await kit.settle();
  }
  return state;
}
