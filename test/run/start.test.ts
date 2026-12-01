// Milestone 5, T2: starting a run by message (the spec's "Starting a run by message"), the run
// tag, and what a run that's a sharded entity does on its own: stop once it has reported, and stop
// when nobody starts it. On one system, with the testkit.

import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runActor } from '../../src/run/actor.ts';
import {
  foldRun,
  readRun,
  RUN_TAG,
  type RunEvent,
  type RunMsg,
  type RunReport,
  type RunStatus,
  type StartReply,
} from '../../src/index.ts';
import { say, scriptedModel } from '../../src/testkit/index.ts';
import {
  deferred,
  drive,
  INPUT,
  journalOf,
  makeAgent,
  recordedPersistence,
  RUN_ID,
  statusOf,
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

describe('a run with no input', () => {
  it('waits for a start, which journals runStarted with its input and limits, and replies', async () => {
    const model = scriptedModel([say('Roll back.')]);
    const a = makeAgent(kit, recorded.persistence, model);
    const reporter = kit.probe<RunReport>();
    const ref = kit.system.spawn(a.run(RUN_ID, { reportTo: reporter.ref }), RUN_ID);
    await kit.advance(120_000);
    expect(await journalOf(recorded.persistence, a)).toEqual([]);
    expect(await statusOf(kit, ref)).toMatchObject({ phase: 'new' });
    expect(model.requests).toEqual([]);

    const replies = kit.probe<StartReply>();
    ref.tell({ type: 'start', input: INPUT, limits: { maxTokens: 500 }, replyTo: replies.ref });
    await kit.settle();
    replies.expectMessage({ started: true });
    reporter.expectMessage((m) => m.outcome === 'completed');
    const [started] = await journalOf(recorded.persistence, a);
    expect(started).toMatchObject({ type: 'runStarted', input: INPUT, limits: { maxTokens: 500 } });
    // A run that isn't sharded stays, as runs on one system always have.
    expect(stoppedRuns()).toBe(0);
  });

  it('answers a second start, without journaling, with whether its input was the same', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const ref = kit.system.spawn(a.run(RUN_ID, {}), RUN_ID);
    const replies = kit.probe<StartReply>();
    ref.tell({ type: 'start', input: INPUT, replyTo: replies.ref });
    ref.tell({ type: 'start', input: INPUT, replyTo: replies.ref });
    ref.tell({ type: 'start', input: 'Another incident.', replyTo: replies.ref });
    await kit.settle();
    replies.expectMessage({ started: true });
    replies.expectMessage({ started: false, reason: 'alreadyStarted', sameInput: true });
    replies.expectMessage({ started: false, reason: 'alreadyStarted', sameInput: false });
    const events = await journalOf(recorded.persistence, a);
    expect(events.filter((e) => e.type === 'runStarted')).toHaveLength(1);
  });

  it('drops a start it can’t journal, with a warning and no reply', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const ref = kit.system.spawn(a.run(RUN_ID, {}), RUN_ID);
    const replies = kit.probe<StartReply>();
    // As a caller elsewhere might send, decoded from JSON.
    const bad = [
      { type: 'start', input: 42, replyTo: replies.ref },
      { type: 'start', input: INPUT, limits: { maxTokens: 0 }, replyTo: replies.ref },
      { type: 'start', input: INPUT, limits: { budget: 1 }, replyTo: replies.ref },
      { type: 'start', input: INPUT, limits: 'none', replyTo: replies.ref },
    ];
    for (const msg of bad) ref.tell(msg as unknown as RunMsg);
    await kit.settle();
    replies.expectNoMessage();
    expect(await journalOf(recorded.persistence, a)).toEqual([]);
    const warnings = kit.logs.filter(
      (l) => l.level === 'warn' && l.msg.includes('a start was dropped'),
    );
    expect(warnings.map((w) => w.msg.replace(/^.*dropped: /, ''))).toEqual([
      'input must be a string',
      'start: limits.maxTokens must be an integer of at least 1, got 0',
      'start: limits: unknown option "budget"',
      'start: limits must be an object',
    ]);
  });

  it('cancelled before it starts, journals runFinished alone, and can’t start later', async () => {
    const model = scriptedModel([say('Roll back.')]);
    const a = makeAgent(kit, recorded.persistence, model);
    const reporter = kit.probe<RunReport>();
    const ref = kit.system.spawn(a.run(RUN_ID, { reportTo: reporter.ref }), RUN_ID);
    ref.tell({ type: 'cancel', reason: 'A duplicate.' });
    await kit.settle();
    reporter.expectMessage((m) => m.outcome === 'cancelled');
    const replies = kit.probe<StartReply>();
    ref.tell({ type: 'start', input: INPUT, replyTo: replies.ref });
    await kit.settle();
    replies.expectMessage({ started: false, reason: 'alreadyStarted', sameInput: false });
    expect(model.requests).toEqual([]);

    const events = await journalOf(recorded.persistence, a);
    expect(events).toEqual<RunEvent[]>([
      { type: 'runFinished', outcome: 'cancelled', text: 'Cancelled: A duplicate.' },
    ]);
    // Both readers read a journal with no runStarted.
    expect(foldRun(a, RUN_ID, events).state).toMatchObject({
      phase: 'finished',
      outcome: 'cancelled',
      input: '',
      transcript: [],
    });
    const timeline = await readRun(a, RUN_ID);
    expect(timeline.state.outcome).toBe('cancelled');
    expect(timeline.steps).toEqual([]);
  });
});

describe('the run tag', () => {
  it('is on runStarted and runFinished, and nothing else', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    kit.system.spawn(a.run(RUN_ID, { input: INPUT }), RUN_ID);
    await kit.settle();
    const tagged = await recorded.persistence.journal.readByTag(RUN_TAG, 0, 100);
    expect(tagged.map((e) => (e.event as RunEvent).type)).toEqual(['runStarted', 'runFinished']);
    expect(RUN_TAG).toBe('steadfast.run');
  });
});

describe('a sharded run', () => {
  const sharded = { sharded: { idleMs: 60_000 } };

  it('stops itself once it has finished and reported', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const reporter = kit.probe<RunReport>();
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    // A sharded run's listeners are its watches (decision 0021).
    ref.tell({ type: 'watch', reportTo: reporter.ref, forMs: 60_000 });
    ref.tell({ type: 'start', input: INPUT });
    await kit.settle();
    reporter.expectMessage((m) => m.outcome === 'completed');
    expect(stoppedRuns()).toBe(1);
  });

  it('started again once it has finished, answers what was sent to it, reports, and stops again', async () => {
    const model = scriptedModel([say('Roll back.')]);
    const a = makeAgent(kit, recorded.persistence, model);
    const first = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    first.tell({ type: 'start', input: INPUT });
    await kit.settle();
    expect(stoppedRuns()).toBe(1);

    const reporter = kit.probe<RunReport>();
    const again = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    // Sent before it has recovered, so they wait behind the recovery.
    again.tell({ type: 'watch', reportTo: reporter.ref, forMs: 60_000 });
    const status = again.ask<RunStatus>((replyTo) => ({ type: 'status', replyTo }), {
      timeoutMs: 1_000,
    });
    await kit.settle();
    expect(await status).toMatchObject({ phase: 'finished', outcome: 'completed' });
    reporter.expectMessage((m) => m.outcome === 'completed');
    expect(stoppedRuns()).toBe(2);
    expect(model.requests).toHaveLength(1);
  });

  it('stops itself when nobody starts it within idleMs', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([]));
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, { sharded: { idleMs: 5_000 } }), RUN_ID);
    // A stray status is what wakes such an entity. It's answered, and doesn't keep it.
    expect(await statusOf(kit, ref)).toMatchObject({ phase: 'new' });
    await kit.advance(4_999);
    expect(stoppedRuns()).toBe(0);
    await kit.advance(1);
    expect(stoppedRuns()).toBe(1);
    expect(await journalOf(recorded.persistence, a)).toEqual([]);
  });

  it('started before idleMs, carries on past it', async () => {
    const gate = deferred<undefined>();
    const model = scriptedModel([() => gate.promise.then(() => say('Roll back.'))]);
    const a = makeAgent(kit, recorded.persistence, model);
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, { sharded: { idleMs: 5_000 } }), RUN_ID);
    await drive(kit);
    ref.tell({ type: 'start', input: INPUT });
    await drive(kit, () => model.requests.length === 1);
    // Its idle timer is cancelled, and an `idle` sent anyway changes nothing while it runs.
    ref.tell({ type: 'idle' });
    await drive(kit);
    kit.scheduler.advanceTo(10_000);
    await drive(kit);
    expect(stoppedRuns()).toBe(0);
    expect((await journalOf(recorded.persistence, a)).map((e) => e.type)).toEqual(['runStarted']);

    gate.resolve(undefined);
    await kit.settle();
    expect((await journalOf(recorded.persistence, a)).at(-1)).toMatchObject({
      type: 'runFinished',
      outcome: 'completed',
    });
    expect(stoppedRuns()).toBe(1);
  });

  it('ignores idle when it isn’t sharded', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const ref = kit.system.spawn(a.run(RUN_ID, { input: INPUT }), RUN_ID);
    await kit.settle();
    ref.tell({ type: 'idle' });
    await kit.settle();
    expect(stoppedRuns()).toBe(0);
  });
});
