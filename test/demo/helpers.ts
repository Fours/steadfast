// What the demo's tests share: a demo on Node's event loop, recording everything it tells the
// page, and ways to let virtual time pass until something happens.

import type { RunEvent } from '../../src/index.ts';
import type { DrivenClock } from '../../demo/src/domain/clock.ts';
import {
  incidentDemo,
  type ApprovalCard,
  type DemoEvent,
  type IncidentDemo,
  type IncidentDemoOptions,
} from '../../demo/src/domain/incident-demo.ts';

/** One turn of Node's event loop: the tests' `yieldToEventLoop`. Not a timer: no time passes. */
export const nextTurn = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** A demo for a test, recording everything it tells the page. */
export function testDemo(opts: Omit<IncidentDemoOptions, 'yieldToEventLoop'> = {}) {
  const demo = incidentDemo({ yieldToEventLoop: nextTurn, ...opts });
  const events: DemoEvent[] = [];
  demo.subscribe((event) => events.push(event));
  return { demo, events };
}

/** The longest any test lets virtual time run: an hour, far past the incident's deadline. */
const LIMIT_MS = 60 * 60_000;

/**
 * Lets virtual time pass, `stepMs` at a time, until `done` holds, and returns the virtual ms it
 * took. Throws if it never does.
 */
export async function until(
  clock: DrivenClock,
  done: () => boolean,
  stepMs = 100,
): Promise<number> {
  const from = clock.now();
  while (!done()) {
    if (clock.now() - from > LIMIT_MS) throw new Error('gave up waiting');
    await clock.advance(stepMs);
  }
  return clock.now() - from;
}

/**
 * Approves every card as it appears, the way a visitor would. Returns a function that stops.
 */
export function approveAll(demo: IncidentDemo, approved = true): () => void {
  return demo.subscribe((event) => {
    if (event.type !== 'approvals') return;
    for (const card of event.cards) decideLater(demo, card, approved);
  });
}

function decideLater(demo: IncidentDemo, card: ApprovalCard, approved: boolean): void {
  // In the clock's next turn, as a click would be.
  void demo.decide(card.runId, card.callId, approved);
}

/** Every event in a stream of the demo's storage. */
export async function journalOf(demo: IncidentDemo, streamId: string): Promise<RunEvent[]> {
  const stored = await demo.persistence.journal.read(streamId, 1, 10_000);
  return stored.map((e) => e.event as RunEvent);
}

/** The stream ids of incident `runId`'s two runs: the triage agent's, and the analyst's. */
export const streamsOf = (runId: string) => ({
  triage: `run-triage-${runId}`,
  analyst: `run-log-analyst-${runId}/2.0`,
});

/** Whether the demo has told the page that `runId` finished. */
export const finishedIn = (events: readonly DemoEvent[], runId: string): boolean =>
  events.some((e) => e.type === 'finished' && e.runId === runId);

/** Lets virtual time pass, 10 ms at a time, until `promise` settles, and returns its value. */
export async function answered<T>(clock: DrivenClock, promise: Promise<T>): Promise<T> {
  // An object, since TypeScript can't see the callback change a plain local.
  const state = { done: false };
  promise
    .finally(() => {
      state.done = true;
    })
    // Seen by the caller, through the returned promise.
    .catch(() => undefined);
  for (let i = 0; i < 10_000 && !state.done; i++) await clock.advance(10);
  return promise;
}
