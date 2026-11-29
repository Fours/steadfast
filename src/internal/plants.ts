// Planted bugs (milestone 4, T4), for tests only: each one puts a known mistake back into the run,
// so the invariant named for it is proven to catch what it's there for, as Troupe's 0040 does.
// Nothing public can plant one. A bug is planted on an agent, never globally, so a planted
// rehearsal and a clean one can run side by side. Never exported from an entry point.

import type { Agent } from '../agent.js';

/** A bug a test can plant in an agent's runs, by the mistake it puts back. */
export type Plant =
  /** Recovery runs a tool that isn't idempotent again, instead of telling the model it may have run. */
  | 'retry-unsafe-tool'
  /** The idempotency key includes the attempt, so it changes when a call is retried. */
  | 'key-per-attempt'
  /** Recovery derives the pending step from the wrong event, and asks the model for a step again. */
  | 'forget-response'
  /** A wait for approval isn't rebuilt after a restart, so the tool runs undecided. */
  | 'forget-approval'
  /** A recovered run measures its deadline from the new incarnation's start. */
  | 'ignore-deadline';

/** Every plant, with the invariant that must find it. */
export const PLANTS: Readonly<Record<Plant, string>> = Object.freeze({
  'retry-unsafe-tool': 'atMostOnceEffects',
  'key-per-attempt': 'stableIdempotencyKeys',
  'forget-response': 'noRepeatedCalls',
  'forget-approval': 'approvalsSurvive',
  'ignore-deadline': 'budgetsHold',
});

const planted = new WeakMap<Agent, Plant>();

/** Plants `plant` in every run of `agent`, from its next spawn. */
export function plantIn(agent: Agent, plant: Plant): void {
  planted.set(agent, plant);
}

/** Whether `plant` is planted in `agent`'s runs. */
export function isPlanted(agent: Agent, plant: Plant): boolean {
  return planted.get(agent) === plant;
}
