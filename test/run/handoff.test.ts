// Milestone 5, T4: what a run does with a handoff on its own (decision 0022), on one system with
// the testkit. The cluster's leaves and rebalances are in test/cluster/handoff.test.ts.

import type { Journal, Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUN_BACKOFF, runActor } from '../../src/run/actor.ts';
import type { RunReport } from '../../src/index.ts';
import { say, scriptedModel } from '../../src/testkit/index.ts';
import {
  deferred,
  drive,
  INPUT,
  journalOf,
  makeAgent,
  recordedPersistence,
  RUN_ID,
  type Recorded,
} from './helpers.ts';

let kit: TestKit;
let recorded: Recorded;

beforeEach(() => {
  kit = createTestKit();
  recorded = recordedPersistence(() => kit.scheduler.now());
});

afterEach(async () => {
  await kit.shutdown();
});

const stoppedRuns = () =>
  kit.events.filter((e) => e.type === 'stopped' && e.path === `/user/${RUN_ID}`).length;

/** A journal whose appends fail while `failing.on` holds, as one that's down does. */
function flaky(base: Persistence): { persistence: Persistence; failing: { on: boolean } } {
  const failing = { on: false };
  const journal: Journal = {
    append: (id, expectedSeq, events) =>
      failing.on
        ? Promise.reject(new Error('the journal is down'))
        : base.journal.append(id, expectedSeq, events),
    read: (id, fromSeq, limit) => base.journal.read(id, fromSeq, limit),
    readByTag: (tag, afterOffset, limit) => base.journal.readByTag(tag, afterOffset, limit),
  };
  return { persistence: { ...base, journal }, failing };
}

describe('a handoff', () => {
  const sharded = { sharded: { idleMs: 60_000 }, handoffMs: 10_000 };

  it('is ignored, with a warning, by a run that isn’t on a cluster, and so is its bound', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const reporter = kit.probe<RunReport>();
    const ref = kit.system.spawn(a.run(RUN_ID, { reportTo: reporter.ref }), RUN_ID);
    ref.tell({ type: 'handoff' });
    ref.tell({ type: 'handoffTimedOut' });
    await kit.settle();
    expect(stoppedRuns()).toBe(0);
    expect(kit.logs.filter((l) => l.level === 'warn').map((l) => l.msg)).toEqual([
      `run-triage-${RUN_ID}: a handoff was ignored: the run isn't on a cluster`,
    ]);
    ref.tell({ type: 'start', input: INPUT });
    await kit.settle();
    reporter.expectMessage((m) => m.outcome === 'completed');
  });

  it('stops a new run at once, with nothing journaled', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([]));
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    await kit.settle();
    ref.tell({ type: 'handoff' });
    await kit.settle();
    expect(stoppedRuns()).toBe(1);
    expect(await journalOf(recorded.persistence, a)).toEqual([]);
  });

  it('restarted while it drains, starts nothing, and stops', async () => {
    const gate = deferred<undefined>();
    const model = scriptedModel([
      () => gate.promise.then(() => say('Roll back.')),
      say('Never asked.'),
    ]);
    const { persistence, failing } = flaky(recorded.persistence);
    const a = makeAgent(kit, persistence, model);
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID, {
      supervision: RUN_BACKOFF,
    });
    ref.tell({ type: 'start', input: INPUT });
    await drive(kit, () => model.requests.length === 1);
    ref.tell({ type: 'handoff' });
    await drive(kit);
    expect(stoppedRuns()).toBe(0);

    // The response can't be journaled, so the run fails and restarts. Its next incarnation is
    // still being handed off, so it asks nothing, and goes.
    failing.on = true;
    gate.resolve(undefined);
    await drive(kit);
    failing.on = false;
    await kit.advance(5_000);
    expect(stoppedRuns()).toBe(1);
    expect(model.requests).toHaveLength(1);
    expect((await journalOf(recorded.persistence, a)).map((e) => e.type)).toEqual(['runStarted']);
  });
});
