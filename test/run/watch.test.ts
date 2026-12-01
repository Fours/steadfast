// Milestone 5, T3: a sharded run's watches (decision 0021), and the reply to `cancel`, on one
// system with the testkit. The cluster tests in test/cluster/follow.test.ts run them across nodes.

import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runActor } from '../../src/run/actor.ts';
import {
  delegate,
  tool,
  type CancelReply,
  type DecideReply,
  type RunProgress,
  type RunReport,
  type Tool,
} from '../../src/index.ts';
import { callTool, say, scriptedModel } from '../../src/testkit/index.ts';
import {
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

const sharded = { sharded: { idleMs: 60_000 } };

const page: Tool = tool({
  name: 'page',
  description: 'Pages a team.',
  input: { type: 'object' },
  needsApproval: true,
  run: () => Promise.resolve('paged'),
});

/** A run that asks for approval to page, then finishes. */
function pagingAgent() {
  return makeAgent(
    kit,
    recorded.persistence,
    scriptedModel([callTool('page', { team: 'checkout' }, { id: 'call_p' }), say('Paged.')]),
    [page],
  );
}

/** What a listener heard, less streamed text, which is a preview and never ordered. */
const types = (heard: readonly RunProgress[]) =>
  heard.flatMap((p) =>
    p.type === 'text' ? [] : [p.type === 'journaled' ? `${String(p.seq)} ${p.event.type}` : p.type],
  );

describe('a sharded run’s watch', () => {
  it('hears where it joins, then every event and the report, and a later one joins where the run is', async () => {
    const a = pagingAgent();
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    const early = kit.probe<RunProgress>();
    const reports = kit.probe<RunReport>();
    ref.tell({ type: 'watch', progressTo: early.ref, reportTo: reports.ref, forMs: 60_000 });
    ref.tell({ type: 'start', input: INPUT });
    await kit.settle();
    expect(early.messages()).toEqual([
      { type: 'resumed', runId: RUN_ID, seq: 0 },
      ...(await journalOf(recorded.persistence, a)).map((event, i) => ({
        type: 'journaled',
        runId: RUN_ID,
        seq: i + 1,
        event,
      })),
    ]);

    const late = kit.probe<RunProgress>();
    ref.tell({ type: 'watch', progressTo: late.ref, forMs: 60_000 });
    await kit.settle();
    // Everything up to seq 3 is in the journal already.
    late.expectMessage({ type: 'resumed', runId: RUN_ID, seq: 3 });

    const decided = kit.probe<DecideReply>();
    ref.tell({
      type: 'decide',
      runId: RUN_ID,
      callId: 'call_p',
      approved: true,
      by: 'oncall',
      replyTo: decided.ref,
    });
    await kit.settle();
    decided.expectMessage({ ok: true });
    expect(types(late.messages())).toEqual([
      '4 approvalDecided',
      '5 toolFinished',
      '6 modelResponded',
      '7 runFinished',
    ]);
    reports.expectMessage((r) => r.outcome === 'completed');
    reports.expectNoMessage();
  });

  it('hears a sub-run’s progress too', async () => {
    const sub = makeAgent(kit, recorded.persistence, scriptedModel([say('Found it.')]), [], {
      name: 'investigator',
    });
    const root = makeAgent(
      kit,
      recorded.persistence,
      scriptedModel([callTool('investigate', { task: 'Look.' }, { id: 'call_d' }), say('Done.')]),
      [delegate(sub, { name: 'investigate', description: 'Investigates.' })],
    );
    const ref = kit.system.spawn(runActor(root, RUN_ID, {}, sharded), RUN_ID);
    const heard = kit.probe<RunProgress>();
    ref.tell({ type: 'watch', progressTo: heard.ref, forMs: 60_000 });
    ref.tell({ type: 'start', input: INPUT });
    await kit.settle();
    const runIds = new Set(heard.messages().map((p) => p.runId));
    expect([...runIds]).toEqual([RUN_ID, `${RUN_ID}/1.0`]);
  });

  it('lapses unless it’s renewed, and hears nothing after', async () => {
    const ref = kit.system.spawn(runActor(pagingAgent(), RUN_ID, {}, sharded), RUN_ID);
    const lapsing = kit.probe<RunProgress>();
    const renewed = kit.probe<RunProgress>();
    ref.tell({ type: 'start', input: INPUT });
    await kit.settle();
    ref.tell({ type: 'watch', progressTo: lapsing.ref, forMs: 1_000 });
    ref.tell({ type: 'watch', progressTo: renewed.ref, forMs: 1_000 });
    await kit.advance(600);
    ref.tell({ type: 'watch', progressTo: renewed.ref, forMs: 1_000 });
    await kit.advance(600);
    lapsing.expectMessage({ type: 'resumed', runId: RUN_ID, seq: 3 });
    // A renewal is the same watch: it doesn't hear where it joins again.
    renewed.expectMessage({ type: 'resumed', runId: RUN_ID, seq: 3 });

    ref.tell({ type: 'decide', runId: RUN_ID, callId: 'call_p', approved: true, by: 'oncall' });
    await kit.settle();
    lapsing.expectNoMessage();
    expect(types(renewed.messages())).toContain('4 approvalDecided');
  });

  it('woken by a watch once it has finished and stopped, reports to it before it stops again', async () => {
    const a = makeAgent(kit, recorded.persistence, scriptedModel([say('Roll back.')]));
    const first = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    first.tell({ type: 'start', input: INPUT });
    await kit.settle();
    const stopped = () =>
      kit.events.filter((e) => e.type === 'stopped' && e.path === `/user/${RUN_ID}`).length;
    expect(stopped()).toBe(1);

    // As a renewal wakes a finished entity: it recovers finished, and stops once it's idle. The
    // watch is ahead of `idle` in its mailbox, so the watchers pass the report on before closing.
    const again = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    const reports = kit.probe<RunReport>();
    again.tell({ type: 'watch', reportTo: reports.ref, forMs: 60_000 });
    await kit.settle();
    reports.expectMessage((r) => r.outcome === 'completed' && r.text === 'Roll back.');
    expect(stopped()).toBe(2);
  });

  it('drops a watch it can’t keep, with a warning', async () => {
    const ref = kit.system.spawn(runActor(pagingAgent(), RUN_ID, {}, sharded), RUN_ID);
    const probe = kit.probe<RunProgress>();
    ref.tell({ type: 'start', input: INPUT });
    ref.tell({ type: 'watch', progressTo: probe.ref, forMs: 0 });
    ref.tell({ type: 'watch', progressTo: probe.ref, forMs: 1.5 });
    ref.tell({ type: 'watch', forMs: 1_000 });
    ref.tell({ type: 'watch', progressTo: 'me' as never, forMs: 1_000 });
    ref.tell({ type: 'watch', reportTo: {} as never, forMs: 1_000 });
    await kit.settle();
    probe.expectNoMessage();
    const warnings = kit.logs.filter(
      (l) => l.level === 'warn' && l.msg.includes('a watch was dropped'),
    );
    expect(warnings.map((w) => w.msg.replace(/^.*dropped: /, ''))).toEqual([
      'forMs must be a positive integer',
      'forMs must be a positive integer',
      'give reportTo or progressTo',
      'progressTo must be a ref',
      'reportTo must be a ref',
    ]);
  });

  it('is ignored by a run that isn’t on a cluster, which has its listeners from its spawn', async () => {
    const a = pagingAgent();
    const ref = kit.system.spawn(a.run(RUN_ID, { input: INPUT }), RUN_ID);
    const probe = kit.probe<RunProgress>();
    ref.tell({ type: 'watch', progressTo: probe.ref, forMs: 60_000 });
    await kit.settle();
    probe.expectNoMessage();
    expect(kit.logs.some((l) => l.level === 'warn' && l.msg.includes('a watch was ignored'))).toBe(
      true,
    );
  });
});

describe('cancel’s reply', () => {
  it('says ok once the cancel is journaled, finished after, and unknownRun for no live sub-run', async () => {
    const a = pagingAgent();
    const ref = kit.system.spawn(a.run(RUN_ID, { input: INPUT }), RUN_ID);
    await kit.settle();
    const replies = kit.probe<CancelReply>();
    ref.tell({ type: 'cancel', reason: 'No.', runId: `${RUN_ID}/1.0`, replyTo: replies.ref });
    ref.tell({ type: 'cancel', reason: 'Not needed.', replyTo: replies.ref });
    ref.tell({ type: 'cancel', reason: 'Again.', runId: RUN_ID, replyTo: replies.ref });
    await kit.settle();
    expect(replies.messages()).toEqual([
      { ok: false, reason: 'unknownRun' },
      { ok: true },
      { ok: false, reason: 'finished' },
    ]);
    const events = await journalOf(recorded.persistence, a);
    expect(events.filter((e) => e.type === 'runFinished')).toHaveLength(1);
  });

  it('comes from the sub-run a cancel is forwarded to', async () => {
    const sub = makeAgent(
      kit,
      recorded.persistence,
      scriptedModel([callTool('page', { team: 'checkout' }, { id: 'call_p' }), say('Paged.')]),
      [page],
      { name: 'investigator' },
    );
    const root = makeAgent(
      kit,
      recorded.persistence,
      scriptedModel([callTool('investigate', { task: 'Look.' }, { id: 'call_d' }), say('Done.')]),
      [delegate(sub, { name: 'investigate', description: 'Investigates.' })],
    );
    const ref = kit.system.spawn(root.run(RUN_ID, { input: INPUT }), RUN_ID);
    await kit.settle();
    const replies = kit.probe<CancelReply>();
    ref.tell({
      type: 'cancel',
      reason: 'Not needed.',
      runId: `${RUN_ID}/1.0`,
      replyTo: replies.ref,
    });
    await kit.settle();
    replies.expectMessage({ ok: true });
    const subEvents = await journalOf(recorded.persistence, sub, `${RUN_ID}/1.0`);
    expect(subEvents.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'cancelled' });
  });

  it('says ok for a run cancelled before it started', async () => {
    const a = pagingAgent();
    const ref = kit.system.spawn(runActor(a, RUN_ID, {}, sharded), RUN_ID);
    const replies = kit.probe<CancelReply>();
    ref.tell({ type: 'cancel', reason: 'A duplicate.', replyTo: replies.ref });
    await kit.settle();
    replies.expectMessage({ ok: true });
    expect(await journalOf(recorded.persistence, a)).toEqual([
      { type: 'runFinished', outcome: 'cancelled', text: 'Cancelled: A duplicate.' },
    ]);
  });
});
