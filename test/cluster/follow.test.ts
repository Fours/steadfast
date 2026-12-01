// Milestone 5, T3: following a run on a cluster, and the handle (decision 0021). Three in-memory
// nodes host the runs and a fourth, `client`, hosts nothing, on one ManualScheduler. Frames can be
// lost on purpose, as a kill or a broken connection loses them, since remoting is at most once.

import { actor, type ActorRef } from '@kylewillett/troupe';
import type { Persistence, StoredEvent } from '@kylewillett/troupe/persistence';
import { afterEach, describe, expect, it } from 'vitest';
import { RunConflictError, shardRuns, type ShardedRuns } from '../../src/cluster/index.ts';
import {
  agent,
  delegate,
  tool,
  type Agent,
  type Model,
  type ModelResponse,
  type RunEvent,
  type RunProgress,
} from '../../src/index.ts';
import { callTool, say } from '../../src/testkit/index.ts';
import {
  createTestCluster,
  entitySpawns,
  type FrameFilter,
  type TestCluster,
  type TestNode,
} from '../helpers/cluster.ts';

const RUN_ID = 'incident-4211';
const INPUT = 'Checkout is returning 502s.';
const TYPE = 'run-triage';
const HOSTS = ['node-1', 'node-2', 'node-3'];
/** Renewed every second, so a run's next incarnation hears from a handle within one. */
const WATCH_MS = 3_000;

const open: TestCluster[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.shutdown()));
});

/** Which node called the model, for which agent and step. */
interface Call {
  readonly node: string;
  readonly agent: string;
  readonly step: number;
}

/**
 * Answers each step from `responses` by how far the transcript has got, so a run gets the same
 * answers on whichever node asks. `hold` keeps the first call for its step open for good, as a
 * call a kill interrupts is.
 */
function stepModel(
  node: string,
  agentName: string,
  responses: readonly ModelResponse[],
  calls: Call[],
  hold?: { step: number; held: boolean },
): Model {
  return {
    name: 'scripted',
    call(request) {
      const step = (request.transcript.length - 1) / 2 + 1;
      calls.push({ node, agent: agentName, step });
      if (hold !== undefined && hold.step === step && !hold.held) {
        hold.held = true;
        return new Promise<ModelResponse>(() => undefined);
      }
      const response = responses[step - 1];
      if (response === undefined) {
        return Promise.reject(new Error(`no response for ${String(step)}`));
      }
      return Promise.resolve(response);
    },
  };
}

const TRIAGE: readonly ModelResponse[] = [
  callTool('read_log', { service: 'checkout' }, { id: 'call_1' }),
  say('A bad deploy: roll back checkout.'),
];

/** The triage agent with one idempotent tool, as node `n` defines it. */
function triageOn(
  clock: () => number,
  n: TestNode,
  calls: Call[],
  hold?: { step: number; held: boolean },
  responses: readonly ModelResponse[] = TRIAGE,
  persistence: Persistence = n.persistence,
): Agent {
  return agent({
    name: 'triage',
    model: stepModel(n.name, 'triage', responses, calls, hold),
    system: 'You triage production incidents.',
    tools: [
      tool({
        name: 'read_log',
        description: 'Reads a log.',
        input: { type: 'object' },
        idempotent: true,
        run: () => Promise.resolve({ lines: ['502 upstream'] }),
      }),
      tool({
        name: 'page',
        description: 'Pages a team.',
        input: { type: 'object' },
        needsApproval: true,
        run: () => Promise.resolve('paged'),
      }),
    ],
    persistence,
    clock,
  });
}

/**
 * A root that delegates to an investigator, whose `page` waits for approval, then for `paging`
 * when it's given, so the sub-run is still live after its decision.
 */
function treeOn(
  clock: () => number,
  n: TestNode,
  calls: Call[],
  paging: Promise<string> = Promise.resolve('paged'),
): Agent {
  const sub = agent({
    name: 'investigator',
    model: stepModel(
      n.name,
      'investigator',
      [callTool('page', { team: 'checkout' }, { id: 'call_p' }), say('Paged them.')],
      calls,
    ),
    system: 'You investigate.',
    tools: [
      tool({
        name: 'page',
        description: 'Pages a team.',
        input: { type: 'object' },
        needsApproval: true,
        run: () => paging,
      }),
    ],
    persistence: n.persistence,
    clock,
  });
  return agent({
    name: 'triage',
    model: stepModel(
      n.name,
      'triage',
      [
        callTool('investigate', { task: 'Find out why checkout returns 502s.' }, { id: 'call_d' }),
        say('Done.'),
      ],
      calls,
    ),
    system: 'You triage production incidents.',
    tools: [delegate(sub, { name: 'investigate', description: 'Investigates.' })],
    persistence: n.persistence,
    clock,
  });
}

/** Three hosting nodes and a client that hosts nothing, each with the agent `define` makes. */
async function cluster(
  define: (clock: () => number, n: TestNode) => Agent,
  timeoutMs?: number,
): Promise<{ c: TestCluster; runs: (node: string) => ShardedRuns }> {
  const runs = new Map<string, ShardedRuns>();
  const made: { cluster?: TestCluster } = {};
  // The clock is only read once runs start, after the cluster is up.
  const clock = (): number => made.cluster?.scheduler.now() ?? 0;
  const c = await createTestCluster({
    names: [...HOSTS, 'client'],
    setup(n) {
      runs.set(
        n.name,
        shardRuns(n.cluster, define(clock, n), {
          shardCount: 12,
          host: n.name !== 'client',
          watchMs: WATCH_MS,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        }),
      );
    },
  });
  made.cluster = c;
  open.push(c);
  return {
    c,
    runs: (node) => {
      const r = runs.get(node);
      if (r === undefined) throw new Error(`no runs on ${node}`);
      return r;
    },
  };
}

async function stored(c: TestCluster, a: string, runId: string): Promise<readonly StoredEvent[]> {
  return c.journal.journal.read(`run-${a}-${runId}`, 1, 10_000);
}

async function journal(c: TestCluster, a: string, runId: string): Promise<RunEvent[]> {
  return (await stored(c, a, runId)).map((e) => e.event as RunEvent);
}

/** The first event of `type` in a run's journal, once it's there. */
async function waitFor<T extends RunEvent['type']>(
  c: TestCluster,
  a: string,
  runId: string,
  type: T,
): Promise<Extract<RunEvent, { type: T }>> {
  const find = async () => (await journal(c, a, runId)).find((e) => e.type === type);
  await c.untilTrue(async () => (await find()) !== undefined, 30_000);
  return (await find()) as Extract<RunEvent, { type: T }>;
}

/** The node hosting `runId` now: the last to have spawned it. */
function hostOf(c: TestCluster, runId: string, from: readonly TestNode[] = c.nodes): string {
  const hosts = from.filter((n) => !n.dead() && entitySpawns(n, TYPE).includes(runId));
  const host = hosts.at(-1);
  if (host === undefined) throw new Error(`nobody hosts ${runId}`);
  return host.name;
}

/** Every `journaled` message for `runId`, as the listener heard them. */
function journaledFor(heard: readonly RunProgress[], runId: string) {
  return heard.flatMap((p) => (p.type === 'journaled' && p.runId === runId ? [p] : []));
}

/** A filter that loses the frames `pick` picks, `times` times at most, counting each it lost. */
function losing(pick: FrameFilter, times = 1): { filter: FrameFilter; lost: () => number } {
  let lost = 0;
  return {
    filter: (frame, from) => {
      if (lost >= times || !pick(frame, from)) return false;
      lost += 1;
      return true;
    },
    lost: () => lost,
  };
}

/** A run's report to a watch, as it crosses the wire: the progress of `runFinished` has no runId. */
const isReport = (frame: string): boolean => frame.includes('"type":"runFinished","runId"');

describe('a handle on a node that hosts nothing', () => {
  it('hears every journaled event of a run on another node, in order, across a failover, with a gap filled from the journal', async () => {
    const calls: Call[] = [];
    const hold = { step: 2, held: false };
    const { c, runs } = await cluster((clock, n) => triageOn(clock, n, calls, hold));
    // The tool's result is lost on its way to the client, so the handle has a gap to fill.
    const loss = losing(
      (frame) => frame.includes('"type":"journaled"') && frame.includes('"type":"toolFinished"'),
    );
    c.drop(loss.filter);

    const heard: RunProgress[] = [];
    const handle = runs('client').start(RUN_ID, { input: INPUT, onProgress: (p) => heard.push(p) });
    // Step 2's model call is held open, as a call a kill interrupts is.
    await c.untilTrue(() => hold.held, 30_000);
    expect(loss.lost()).toBe(1);
    const victim = calls.at(-1)?.node ?? '';
    expect(HOSTS).toContain(victim);
    c.kill(victim);

    const report = await c.until(handle.done, 60_000);
    expect(report).toMatchObject({ runId: RUN_ID, outcome: 'completed' });
    // The model was called again for step 2 on another node.
    expect(calls.filter((k) => k.step === 2).map((k) => k.node)).toEqual([
      victim,
      expect.not.stringMatching(victim) as string,
    ]);

    // Every event of the journal, each once, in order, whatever was lost or failed over.
    const journaled = journaledFor(heard, RUN_ID);
    const events = await stored(c, 'triage', RUN_ID);
    expect(journaled.map((p) => p.seq)).toEqual(events.map((e) => e.seq));
    expect(journaled.map((p) => p.event)).toEqual(events.map((e) => e.event));
    // Two incarnations, so two `resumed`, and the second joined after the gap.
    const resumed = heard.filter((p) => p.type === 'resumed' && p.runId === RUN_ID);
    expect(resumed.length).toBeGreaterThanOrEqual(2);
  });

  it('settles done once, with the run’s report, when the report sent before a failover was lost', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) => triageOn(clock, n, calls));
    // Every report to a watch is lost until the node that finished the run is killed.
    let reports = 0;
    c.drop((frame) => {
      if (!isReport(frame)) return false;
      reports += 1;
      return true;
    });
    let settled = 0;
    const handle = runs('client').start(RUN_ID, { input: INPUT });
    void handle.done.then(() => {
      settled += 1;
    });
    await c.untilTrue(async () => (await journal(c, 'triage', RUN_ID)).length === 5, 30_000);
    await c.untilTrue(() => reports > 0, 30_000);
    const victim = hostOf(c, RUN_ID);
    c.kill(victim);
    c.drop(undefined);

    const report = await c.until(handle.done, 60_000);
    expect(report).toEqual({
      type: 'runFinished',
      runId: RUN_ID,
      outcome: 'completed',
      text: 'A bad deploy: roll back checkout.',
      usage: expect.anything() as unknown,
      treeUsage: expect.anything() as unknown,
    });
    // Woken on another node by the handle's renewal, from its journal, without calling the model.
    expect(hostOf(c, RUN_ID)).not.toBe(victim);
    expect(calls).toHaveLength(2);

    // Settled once, and the handle stopped renewing, so the finished run isn't woken again.
    const spawns = () => c.nodes.flatMap((n) => entitySpawns(n, TYPE)).length;
    const before = spawns();
    await c.advance(5 * WATCH_MS);
    expect(spawns()).toBe(before);
    expect(settled).toBe(1);
  });
});

describe('a handle when things go wrong', () => {
  it('reads again a journal read that failed, and a listener that throws is only logged', async () => {
    const calls: Call[] = [];
    let failedReads = 0;
    const { c, runs } = await cluster((clock, n) => {
      if (n.name !== 'client') return triageOn(clock, n, calls);
      // The client's first read of the journal fails, as a database that's briefly down does.
      const journal = n.persistence.journal;
      return triageOn(clock, n, calls, undefined, TRIAGE, {
        ...n.persistence,
        journal: {
          append: (...args) => journal.append(...args),
          readByTag: (...args) => journal.readByTag(...args),
          read: (...args) => {
            if (failedReads === 0) {
              failedReads += 1;
              return Promise.reject(new Error('the journal is down'));
            }
            return journal.read(...args);
          },
        },
      });
    });
    const loss = losing(
      (frame) => frame.includes('"type":"journaled"') && frame.includes('"type":"runStarted"'),
    );
    c.drop(loss.filter);
    const heard: RunProgress[] = [];
    const handle = runs('client').start(RUN_ID, {
      input: INPUT,
      onProgress: (p) => {
        heard.push(p);
        throw new Error('a listener that breaks');
      },
    });
    await c.until(handle.done, 30_000);
    expect(loss.lost()).toBe(1);
    expect(failedReads).toBe(1);
    const events = await stored(c, 'triage', RUN_ID);
    expect(journaledFor(heard, RUN_ID).map((p) => p.seq)).toEqual(events.map((e) => e.seq));
  });

  it('reads again a journal read that never answers, once it has waited READ_TIMEOUT_MS', async () => {
    // Found by T5's rehearsal: a read whose reply the database lost held the gap open for good.
    const calls: Call[] = [];
    let hungReads = 0;
    const { c, runs } = await cluster((clock, n) => {
      if (n.name !== 'client') return triageOn(clock, n, calls);
      const journal = n.persistence.journal;
      return triageOn(clock, n, calls, undefined, TRIAGE, {
        ...n.persistence,
        journal: {
          append: (...args) => journal.append(...args),
          readByTag: (...args) => journal.readByTag(...args),
          read: (...args) => {
            if (hungReads === 0) {
              hungReads += 1;
              return new Promise(() => undefined);
            }
            return journal.read(...args);
          },
        },
      });
    });
    const loss = losing(
      (frame) => frame.includes('"type":"journaled"') && frame.includes('"type":"runStarted"'),
    );
    c.drop(loss.filter);
    const heard: RunProgress[] = [];
    const handle = runs('client').start(RUN_ID, {
      input: INPUT,
      onProgress: (p) => heard.push(p),
    });
    await c.until(handle.done, 30_000);
    expect(loss.lost()).toBe(1);
    expect(hungReads).toBe(1);
    const events = await stored(c, 'triage', RUN_ID);
    expect(journaledFor(heard, RUN_ID).map((p) => p.seq)).toEqual(events.map((e) => e.seq));
  });

  it('rejects decide, and a start’s done, when nothing answers within timeoutMs', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) => triageOn(clock, n, calls), 3_000);
    // Every start and decide is lost on its way, from wherever it's sent.
    // A message to an entity crosses the wire as JSON text inside the frame, so its quotes are
    // escaped there.
    c.drop(
      (frame) =>
        frame.includes('\\"type\\":\\"start\\"') || frame.includes('\\"type\\":\\"decide\\"'),
    );
    const handle = runs('client').start(RUN_ID, { input: INPUT });
    const failed = await c.until(
      handle.done.then(
        () => undefined,
        (error: unknown) => error,
      ),
    );
    expect(failed).toMatchObject({ message: `start ${RUN_ID}: no answer in 3000 ms` });
    const decided = await c.until(
      runs('client')
        .decide({ runId: RUN_ID, callId: 'call_1', approved: true, by: 'oncall' })
        .then(
          () => undefined,
          (error: unknown) => error,
        ),
    );
    expect(decided).toMatchObject({ message: `decide call_1 in ${RUN_ID}: no answer in 3000 ms` });
    // Nothing reached the run, so it never started.
    expect(await journal(c, 'triage', RUN_ID)).toEqual([]);
  });
});

describe('a watch', () => {
  it('that isn’t renewed lapses, and the run holds no ref to it afterwards', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) =>
      triageOn(clock, n, calls, undefined, [
        callTool('page', { team: 'checkout' }, { id: 'call_p' }),
        say('Paged them.'),
      ]),
    );
    const renewed: RunProgress[] = [];
    const handle = runs('client').start(RUN_ID, {
      input: INPUT,
      onProgress: (p) => renewed.push(p),
    });
    const request = await waitFor(c, 'triage', RUN_ID, 'approvalRequested');

    // A listener on the client that watches once and never renews.
    const once: RunProgress[] = [];
    const client = c.node('client');
    const listener: ActorRef<RunProgress> = client.system.spawn(
      actor<RunProgress, null>({
        initial: null,
        receive: (state, msg) => {
          once.push(msg);
          return state;
        },
      }),
      'listener',
    );
    runs('client').ref(RUN_ID).tell({ type: 'watch', progressTo: listener, forMs: 2_000 });
    await c.advance(500);
    // A new watch hears where it joins.
    expect(once).toEqual([{ type: 'resumed', runId: RUN_ID, seq: 3 }]);

    await c.advance(2_000);
    expect(
      await c.until(
        handle.decide({ runId: RUN_ID, callId: request.callId, approved: true, by: 'oncall' }),
      ),
    ).toEqual({ ok: true });
    await c.until(handle.done, 30_000);

    // The renewed watch heard the decision and the rest. The lapsed one heard nothing after it
    // lapsed, though its listener is alive and reachable.
    expect(journaledFor(renewed, RUN_ID).map((p) => p.event.type)).toContain('approvalDecided');
    expect(once).toEqual([{ type: 'resumed', runId: RUN_ID, seq: 3 }]);
  });
});

describe('decide and cancel', () => {
  it('reach a sub-run through its root, and a decide whose reply was lost, asked again, replies notWaiting without deciding twice', async () => {
    const calls: Call[] = [];
    // The page is held once it's approved, so the sub-run is live when the decision is asked
    // again. Once it has finished, its root answers `unknownRun` instead.
    let page: (result: string) => void = () => undefined;
    const paging = new Promise<string>((resolve) => {
      page = resolve;
    });
    const { c, runs } = await cluster((clock, n) => treeOn(clock, n, calls, paging));
    const handle = runs('client').start(RUN_ID, { input: INPUT });
    const subId = `${RUN_ID}/1.0`;
    const request = await waitFor(c, 'investigator', subId, 'approvalRequested');
    expect(request.runId).toBe(subId);

    // The first answer is lost on its way back, after the run has journaled the decision.
    const loss = losing((frame) => frame.includes('{"ok":true}'));
    c.drop(loss.filter);
    const reply = await c.until(
      runs('client').decide({ runId: subId, callId: request.callId, approved: true, by: 'oncall' }),
    );
    expect(loss.lost()).toBe(1);
    expect(reply).toEqual({ ok: false, reason: 'notWaiting' });
    c.drop(undefined);
    page('paged');

    await c.until(handle.done, 30_000);
    const decided = (await journal(c, 'investigator', subId)).filter(
      (e) => e.type === 'approvalDecided',
    );
    expect(decided).toEqual([expect.objectContaining({ approved: true, by: 'oncall' })]);
  });

  it('cancels a sub-run through its root, and the root carries on', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) => treeOn(clock, n, calls));
    const handle = runs('client').start(RUN_ID, { input: INPUT });
    const subId = `${RUN_ID}/1.0`;
    await waitFor(c, 'investigator', subId, 'approvalRequested');

    await c.until(handle.cancel('Not needed.', subId));
    const sub = await journal(c, 'investigator', subId);
    expect(sub.at(-1)).toEqual({
      type: 'runFinished',
      outcome: 'cancelled',
      text: 'Cancelled: Not needed.',
    });
    expect(await c.until(handle.done, 30_000)).toMatchObject({ outcome: 'completed' });

    // Asked again, it changes nothing: the run has finished.
    await c.until(runs('client').cancel(RUN_ID, 'Too late.'));
    expect((await journal(c, 'triage', RUN_ID)).at(-1)).toMatchObject({ outcome: 'completed' });
  });
});

describe('the handle’s messages', () => {
  it('survive the wire’s JSON check on the node the run is on too', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) =>
      triageOn(clock, n, calls, undefined, [
        callTool('page', { team: 'checkout' }, { id: 'call_p' }),
        say('Paged them.'),
      ]),
    );
    // Started from the client, so each run lands where its id puts it.
    const ids = ['incident-1', 'incident-2', 'incident-3', 'incident-4', 'incident-5'];
    for (const id of ids) void runs('client').start(id, { input: `${INPUT} (${id})` }).done;
    for (const id of ids) await waitFor(c, 'triage', id, 'approvalRequested');

    // Each run is followed, decided or cancelled by a handle on its own node, where a message
    // to an entity is still encoded as it would be for the wire.
    const local = ids.map((id) => ({ id, host: hostOf(c, id) }));
    expect(new Set(local.map((l) => l.host)).size).toBeGreaterThan(1);
    const outcomes = Promise.all(
      local.map(async ({ id, host }, i) => {
        const heard: RunProgress[] = [];
        const handle = runs(host).follow(id, { onProgress: (p) => heard.push(p) });
        if (i % 2 === 0) {
          const request = (await journal(c, 'triage', id)).find(
            (e) => e.type === 'approvalRequested',
          ) as Extract<RunEvent, { type: 'approvalRequested' }>;
          expect(
            await handle.decide({
              runId: id,
              callId: request.callId,
              approved: true,
              by: 'oncall',
            }),
          ).toEqual({ ok: true });
        } else {
          await handle.cancel('A duplicate.');
        }
        const report = await handle.done;
        // Followed from the middle: every event from the first, the early ones from the journal.
        expect(journaledFor(heard, id).map((p) => p.seq)).toEqual(
          (await stored(c, 'triage', id)).map((e) => e.seq),
        );
        return report.outcome;
      }),
    );
    expect(await c.until(outcomes, 60_000)).toEqual([
      'completed',
      'cancelled',
      'completed',
      'cancelled',
      'completed',
    ]);

    // The check is real: a message that isn't JSON never reaches the run, even on its own node.
    const [first] = local;
    if (first === undefined) throw new Error('no runs');
    runs(first.host)
      .ref(first.id)
      .tell({ type: 'cancel', reason: 'Never sent.', when: new Date(0) } as never);
    await c.advance(1_000);
    expect((await journal(c, 'triage', first.id)).at(-1)).toMatchObject({ outcome: 'completed' });
  });
});

describe('start', () => {
  it('with a different input than the run’s rejects done with RunConflictError, and with the same one follows it', async () => {
    const calls: Call[] = [];
    const { c, runs } = await cluster((clock, n) => triageOn(clock, n, calls));
    const first = runs('client').start(RUN_ID, { input: INPUT });
    const report = await c.until(first.done, 30_000);

    const other = runs('node-1').start(RUN_ID, { input: 'Search is slow.' });
    const failed = await c.until(
      other.done.then(
        () => undefined,
        (error: unknown) => error,
      ),
    );
    expect(failed).toBeInstanceOf(RunConflictError);
    expect(failed).toMatchObject({ runId: RUN_ID, name: 'RunConflictError' });

    const same = runs('node-2').start(RUN_ID, { input: INPUT });
    expect(await c.until(same.done, 30_000)).toEqual(report);
    // Nothing started twice.
    const started = (await journal(c, 'triage', RUN_ID)).filter((e) => e.type === 'runStarted');
    expect(started).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
});
