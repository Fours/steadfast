// "Kill the process": a kill at any event of either run, then the new process, ends the tree as
// it would have ended with no kill, and asks the model nothing it had already answered. A kill
// while the approval waits brings the same card back. As milestone 2's T3, with the scripted
// models' requests compared.

import { afterEach, describe, expect, it } from 'vitest';
import type { IncidentDemo } from '../../demo/src/domain/incident-demo.ts';
import type { RecordedRequest } from '../../demo/src/domain/paced-model.ts';
import type { ModelRequest, RunEvent } from '../../src/index.ts';
import {
  answered,
  approveAll,
  finishedIn,
  journalOf,
  streamsOf,
  testDemo,
  until,
} from './helpers.ts';

const demos: IncidentDemo[] = [];

afterEach(async () => {
  for (const demo of demos.splice(0)) await demo.dispose();
});

// The fields that hold wall-clock times. A kill keeps the process down for 2 s, so every time
// after it is later than with no kill.
const TIMES = new Set(['startedAt', 'requestedAt', 'decidedAt', 'deadlineAt']);

/** `value` with every wall-clock time left out. */
function timeless(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(timeless);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([k, v]) => (TIMES.has(k) ? [] : [[k, timeless(v)]])),
  );
}

interface Ending {
  readonly triage: readonly RunEvent[];
  readonly analyst: readonly RunEvent[];
  readonly pages: number;
  readonly requests: {
    readonly triage: readonly RecordedRequest[];
    readonly analyst: readonly RecordedRequest[];
  };
  /** How many events each stream held when the new process started: what the killed one left. */
  readonly left: ReadonlyMap<string, number>;
  readonly killed: boolean;
  /** The virtual time the incident finished at. */
  readonly end: number;
}

/**
 * Incident 4211, approved. With `killAt`, killed once the storage holds that many events. With
 * `killAtMs`, killed at that virtual time instead, wherever the system is: mid-sentence, inside a
 * tool, or waiting out a backoff.
 */
async function incident(killAt?: number, killAtMs?: number): Promise<Ending> {
  const lengths = new Map<string, number>();
  let left: Map<string, number> | undefined;
  const box: { demo?: IncidentDemo } = {};
  const { demo, events } = testDemo({
    onStored: (write) => {
      lengths.set(write.streamId, write.seq);
      if (killAt !== undefined && write.total >= killAt && box.demo?.generation === 0) {
        void box.demo.kill();
      }
    },
  });
  box.demo = demo;
  demos.push(demo);
  approveAll(demo);
  demo.subscribe((event) => {
    if (event.type === 'process' && event.up) left = new Map(lengths);
  });
  const runId = await demo.start();
  if (killAtMs !== undefined) {
    await until(demo.clock, () => demo.clock.now() >= killAtMs, 100);
    await demo.kill();
  }
  await until(demo.clock, () => finishedIn(events, runId), 500);
  const streams = streamsOf(runId);
  return {
    triage: await journalOf(demo, streams.triage),
    analyst: await journalOf(demo, streams.analyst),
    pages: demo.pages.length,
    requests: { triage: demo.requests.triage.requests, analyst: demo.requests.analyst.requests },
    left: left ?? new Map(lengths),
    killed: demo.generation > 0,
    end: demo.clock.now(),
  };
}

/** The baseline every killed run is held to: the incident with no kill. */
async function withNoKill(): Promise<Ending> {
  const baseline = await incident();
  expect(baseline.killed).toBe(false);
  return baseline;
}

const responses = (events: readonly RunEvent[]): number =>
  events.filter((e) => e.type === 'modelResponded').length;

/**
 * The requests that count: the killed process's, up to the responses it journaled, then the new
 * process's. A call cut off by the kill, or answered and never journaled, is asked again, as it
 * should be. One that was journaled never is.
 */
function asked(requests: readonly RecordedRequest[], journaled: number): ModelRequest[] {
  return [
    ...requests.filter((r) => r.generation === 0).slice(0, journaled),
    ...requests.filter((r) => r.generation > 0),
  ].map((r) => r.request);
}

/**
 * Checks that a killed incident ended as `baseline` did, and asked the model nothing it had
 * journaled an answer to. The one exception is a kill between the page's approval and its
 * result: the page may or may not have gone out, and isn't safe to send again, so the model is
 * told so (decision 0003). Says which it was.
 */
function endsAsWithNoKill(baseline: Ending, after: Ending, where: string): 'same' | 'interrupted' {
  const { triage: T, analyst: A } = streamsOf('incident-4211');
  const decided = baseline.triage.findIndex((e) => e.type === 'approvalDecided') + 1;
  expect(after.killed, where).toBe(true);
  const leftTriage = after.left.get(T) ?? 0;
  const leftAnalyst = after.left.get(A) ?? 0;
  const analystAnswered = responses(after.analyst.slice(0, leftAnalyst));
  expect(timeless(after.analyst), where).toEqual(timeless(baseline.analyst));
  expect(asked(after.requests.analyst, analystAnswered), where).toEqual(
    asked(baseline.requests.analyst, Infinity),
  );
  const triageAnswered = responses(after.triage.slice(0, leftTriage));
  const triageAsked = asked(after.requests.triage, triageAnswered);

  if (leftTriage === decided) {
    expect(timeless(after.triage.slice(0, decided)), where).toEqual(
      timeless(baseline.triage.slice(0, decided)),
    );
    expect(after.triage[decided], where).toMatchObject({
      type: 'toolFinished',
      result: { ok: false, interrupted: true },
    });
    expect(after.triage.at(-1), where).toMatchObject({
      type: 'runFinished',
      outcome: 'completed',
      text: expect.stringMatching(/didn't send it again/) as unknown,
    });
    expect(after.pages, where).toBe(0);
    expect(triageAsked.slice(0, 4), where).toEqual(
      asked(baseline.requests.triage, Infinity).slice(0, 4),
    );
    expect(triageAsked, where).toHaveLength(5);
    return 'interrupted';
  }
  expect(timeless(after.triage), where).toEqual(timeless(baseline.triage));
  expect(triageAsked, where).toEqual(asked(baseline.requests.triage, Infinity));
  expect(after.pages, where).toBe(1);
  return 'same';
}

describe('Kill the process', () => {
  it('at any event of either run, ends the tree as with no kill, asking nothing twice', async () => {
    const baseline = await withNoKill();
    const total = baseline.triage.length + baseline.analyst.length;
    expect(total).toBe(20);

    let interrupted = 0;
    for (let killAt = 1; killAt <= total; killAt++) {
      const where = `killed at event ${String(killAt)}`;
      if (endsAsWithNoKill(baseline, await incident(killAt), where) === 'interrupted') {
        interrupted++;
      }
    }
    // The window is one event wide: the kill right after the approval was journaled.
    expect(interrupted).toBe(1);
  });

  it('at any moment, mid-sentence or inside a tool, ends the tree as with no kill', async () => {
    const baseline = await withNoKill();
    let interrupted = 0;
    // Every 1.7 s of virtual time, so the kills land at different points of each step.
    for (let killAtMs = 500; killAtMs < baseline.end; killAtMs += 1_700) {
      const where = `killed at ${String(killAtMs)} ms`;
      if (
        endsAsWithNoKill(baseline, await incident(undefined, killAtMs), where) === 'interrupted'
      ) {
        interrupted++;
      }
    }
    // A kill during page_oncall's 2 s, at least once.
    expect(interrupted).toBeGreaterThanOrEqual(1);
  });

  it('while the approval waits, brings the same card back, and the new process takes the decision', async () => {
    const { demo, events } = testDemo();
    demos.push(demo);
    const runId = await demo.start();
    await until(demo.clock, () => demo.approvals.length > 0);
    const [card] = demo.approvals;
    const asked = demo.requests.triage.requests.length;

    await demo.kill();
    expect(demo.up).toBe(false);
    expect(demo.approvals).toEqual([]);
    // Decisions go nowhere while the process is down.
    expect(await demo.decide(runId, card?.callId ?? '', true)).toEqual({
      ok: false,
      reason: 'unknownRun',
    });
    await until(demo.clock, () => demo.up && demo.approvals.length > 0);
    expect(demo.generation).toBe(1);
    expect(demo.approvals).toEqual([card]);
    // The card came from the journal, not from asking the model again.
    expect(demo.requests.triage.requests).toHaveLength(asked);

    expect(await answered(demo.clock, demo.decide(runId, card?.callId ?? '', true))).toEqual({
      ok: true,
    });
    await until(demo.clock, () => finishedIn(events, runId));
    expect(events).toContainEqual({ type: 'finished', runId, outcome: 'completed' });
    expect(demo.pages).toEqual([expect.objectContaining({ team: 'payments', generation: 1 })]);
    const triage = await journalOf(demo, streamsOf(runId).triage);
    expect(triage.find((e) => e.type === 'approvalDecided')).toMatchObject({
      approved: true,
      by: 'visitor',
    });
    // The one new model call is step 5's, after the decision.
    expect(demo.requests.triage.requests.filter((r) => r.generation === 1)).toHaveLength(1);
  });
});
