// Milestone 5, T2: runs as sharded entities (decision 0020), on three in-memory nodes on one
// ManualScheduler. Every message to a run goes through Troupe's sharding, which encodes it as it
// would for the wire, even on its own node, so each test here also checks that the run's messages
// are JSON plus refs.

import { inMemoryPersistence, projection, type StoredEvent } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { shardRuns, type ShardedRuns } from '../../src/cluster/index.ts';
import {
  agent,
  delegate,
  foldRun,
  RUN_TAG,
  tool,
  type Agent,
  type DecideReply,
  type Model,
  type ModelResponse,
  type Outcome,
  type RunEvent,
  type RunReport,
  type RunStatus,
  type StartReply,
  type Tool,
} from '../../src/index.ts';
import { callTool, say } from '../../src/testkit/index.ts';
import {
  createTestCluster,
  entitySpawns,
  treeSpawns,
  type TestCluster,
  type TestNode,
} from '../helpers/cluster.ts';

const RUN_ID = 'incident-4211';
const INPUT = 'Checkout is returning 502s.';
const TYPE = 'run-triage';
const ASK_MS = 5_000;

const open: TestCluster[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.shutdown()));
});

/** Who called the model, and for which step, across every node. */
interface Call {
  readonly node: string;
  readonly agent: string;
  readonly step: number;
}

/**
 * A model that answers each step from `responses`, by how far the transcript has got, so the same
 * run gets the same answers on whichever node asks. `hold` keeps a call open for good, as a call
 * a kill interrupts is: the first call for that step, on any node, never answers.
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
      // The transcript is the input, then a response and its results for each step answered.
      const step = (request.transcript.length - 1) / 2 + 1;
      calls.push({ node, agent: agentName, step });
      if (hold !== undefined && hold.step === step && !hold.held) {
        hold.held = true;
        return new Promise<ModelResponse>(() => undefined);
      }
      const response = responses[step - 1];
      if (response === undefined)
        return Promise.reject(new Error(`no response for ${String(step)}`));
      return Promise.resolve(response);
    },
  };
}

/** A tool that answers at once, and records which node ran it. */
function logTool(
  ran: string[],
  node: string,
  extra: Partial<Parameters<typeof tool>[0]> = {},
): Tool {
  return tool({
    name: 'read_log',
    description: 'Reads a log.',
    input: { type: 'object' },
    idempotent: true,
    run: () => {
      ran.push(node);
      return Promise.resolve({ lines: ['502 upstream'] });
    },
    ...extra,
  });
}

const TRIAGE: readonly ModelResponse[] = [
  callTool('read_log', { service: 'checkout' }, { id: 'call_1' }),
  say('A bad deploy: roll back checkout.'),
];

/** The triage agent, as one node defines it, on that node's journal and the cluster's clock. */
function triageOn(
  c: () => TestCluster,
  n: TestNode,
  calls: Call[],
  ran: string[],
  hold?: { step: number; held: boolean },
): Agent {
  return agent({
    name: 'triage',
    model: stepModel(n.name, 'triage', TRIAGE, calls, hold),
    system: 'You triage production incidents.',
    tools: [logTool(ran, n.name)],
    persistence: n.persistence,
    clock: () => c().scheduler.now(),
  });
}

/** Three nodes, each hosting the agent `define` makes for it. */
async function hosting(
  define: (c: () => TestCluster, n: TestNode) => Agent,
): Promise<{ c: TestCluster; runs: Map<string, ShardedRuns> }> {
  const runs = new Map<string, ShardedRuns>();
  const made: { cluster?: TestCluster } = {};
  const get = (): TestCluster => {
    if (made.cluster === undefined) throw new Error('the cluster is still starting');
    return made.cluster;
  };
  const cluster = await createTestCluster({
    setup(n) {
      // The clock is only read once runs start, after the cluster is up.
      runs.set(n.name, shardRuns(n.cluster, define(get, n), { shardCount: 12 }));
    },
  });
  made.cluster = cluster;
  open.push(cluster);
  return { c: cluster, runs };
}

function runsOn(runs: Map<string, ShardedRuns>, name: string): ShardedRuns {
  const r = runs.get(name);
  if (r === undefined) throw new Error(`no runs on ${name}`);
  return r;
}

async function journal(c: TestCluster, a: string, runId: string): Promise<RunEvent[]> {
  const stored = await c.journal.journal.read(`run-${a}-${runId}`, 1, 10_000);
  return stored.map((e) => e.event as RunEvent);
}

async function finished(c: TestCluster, a: string, runId: string): Promise<boolean> {
  return (await journal(c, a, runId)).some((e) => e.type === 'runFinished');
}

/** The journal with every wall-clock time taken out, which differs between two runs. */
const TIMES = new Set(['startedAt', 'failedAt', 'requestedAt', 'decidedAt']);
function timeless(events: readonly RunEvent[]): unknown[] {
  return events.map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !TIMES.has(k))));
}

/** The same run, on a single system, as milestones 1 to 4 run it. */
async function onOneSystem(): Promise<RunEvent[]> {
  const kit = createTestKit();
  const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
  const a = agent({
    name: 'triage',
    model: stepModel('single', 'triage', TRIAGE, []),
    system: 'You triage production incidents.',
    tools: [logTool([], 'single')],
    persistence,
    clock: () => kit.scheduler.now(),
  });
  const reporter = kit.probe<RunReport>();
  kit.system.spawn(a.run(RUN_ID, { input: INPUT, reportTo: reporter.ref }), RUN_ID);
  await kit.settle();
  reporter.expectMessage((m) => m.outcome === 'completed');
  const stored = await persistence.journal.read(a.persistenceId(RUN_ID), 1, 10_000);
  await kit.shutdown();
  return stored.map((e) => e.event as RunEvent);
}

/** The node whose model was last called for `runId`'s agent. */
function lastCaller(calls: readonly Call[]): string {
  const last = calls.at(-1);
  if (last === undefined) throw new Error('nobody called the model');
  return last.node;
}

describe('a run on a cluster', () => {
  it('started through its ref, finishes with the journal it has on a single system, but for timestamps', async () => {
    const calls: Call[] = [];
    const ran: string[] = [];
    const { c, runs } = await hosting((get, n) => triageOn(get, n, calls, ran));

    const reply = runsOn(runs, 'node-1')
      .ref(RUN_ID)
      .ask<StartReply>((replyTo) => ({ type: 'start', input: INPUT, replyTo }), {
        timeoutMs: ASK_MS,
      });
    expect(await c.until(reply)).toEqual({ started: true });
    await c.untilTrue(() => finished(c, 'triage', RUN_ID));

    const events = await journal(c, 'triage', RUN_ID);
    expect(timeless(events)).toEqual(timeless(await onOneSystem()));
    expect(events.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'completed' });
    // One node ran it all.
    expect(new Set(calls.map((x) => x.node)).size).toBe(1);
    expect(ran).toEqual([calls[0]?.node]);
  });

  it('resumes on another node from its journal when its node is killed mid-step, with no message sent to it', async () => {
    const calls: Call[] = [];
    const ran: string[] = [];
    // The second model call, after the tool's result is journaled, never answers on the node
    // that makes it first.
    const hold = { step: 2, held: false };
    const { c, runs } = await hosting((get, n) => triageOn(get, n, calls, ran, hold));

    runsOn(runs, 'node-2').ref(RUN_ID).tell({ type: 'start', input: INPUT });
    await c.untilTrue(() => hold.held);
    const victim = lastCaller(calls);
    const before = await journal(c, 'triage', RUN_ID);
    expect(before.map((e) => e.type)).toEqual(['runStarted', 'modelResponded', 'toolFinished']);

    c.kill(victim);
    // Nothing is sent to the run from here on: its shard's lease expires, another node takes
    // the shard, and starts every run it remembers.
    await c.untilTrue(() => finished(c, 'triage', RUN_ID), 30_000);

    const after = calls.slice(calls.findIndex((x) => x.node === victim && x.step === 2) + 1);
    expect(after).toHaveLength(1);
    expect(after[0]?.node).not.toBe(victim);
    expect(after[0]?.step).toBe(2);
    // The tool isn't run again: its result was journaled before the kill.
    expect(ran).toEqual([victim]);
    const events = await journal(c, 'triage', RUN_ID);
    expect(events.slice(0, 3)).toEqual(before);
    expect(timeless(events)).toEqual(timeless(await onOneSystem()));
  });

  it('with sub-runs and a pending approval, killed mid-tree, resumes with its whole tree on one other node, and takes a decision sent after the kill', async () => {
    const calls: Call[] = [];
    const pages: string[] = [];
    const ROOT: readonly ModelResponse[] = [
      callTool('investigate', { task: 'Find out why checkout returns 502s.' }, { id: 'call_d' }),
      say('Paged the checkout on-call.'),
    ];
    const SUB: readonly ModelResponse[] = [
      callTool('page', { team: 'checkout' }, { id: 'call_p' }),
      say('Paged them.'),
    ];
    const { c, runs } = await hosting((get, n) => {
      const clock = () => get().scheduler.now();
      const sub = agent({
        name: 'investigator',
        model: stepModel(n.name, 'investigator', SUB, calls),
        system: 'You investigate.',
        tools: [
          tool({
            name: 'page',
            description: 'Pages a team.',
            input: { type: 'object' },
            needsApproval: true,
            run: () => {
              pages.push(n.name);
              return Promise.resolve('paged');
            },
          }),
        ],
        persistence: n.persistence,
        clock,
      });
      return agent({
        name: 'triage',
        model: stepModel(n.name, 'triage', ROOT, calls),
        system: 'You triage production incidents.',
        tools: [delegate(sub, { name: 'investigate', description: 'Investigates.' })],
        persistence: n.persistence,
        clock,
      });
    });

    runsOn(runs, 'node-1').ref(RUN_ID).tell({ type: 'start', input: INPUT });
    // The sub-run asks for approval to page.
    const requested = async (): Promise<StoredEvent | undefined> => {
      const tagged = await c.journal.journal.readByTag('steadfast.approval', 0, 100);
      return tagged.find((e) => (e.event as RunEvent).type === 'approvalRequested');
    };
    await c.untilTrue(async () => (await requested()) !== undefined);
    const request = (await requested())?.event as Extract<RunEvent, { type: 'approvalRequested' }>;
    expect(request.runId.startsWith(`${RUN_ID}/`)).toBe(true);
    const victim = lastCaller(calls);
    const survivors = c.nodes.filter((n) => n.name !== victim);
    const spawnedBefore = new Map(survivors.map((n) => [n.name, n.events.length]));

    c.kill(victim);
    // Back once its lease has moved, with nobody sending it anything. A message sent before
    // then could go to the dead node, and remoting is at most once: the handle's retried asks
    // are T3's.
    const subRunBack = (): boolean =>
      survivors.some((n) =>
        treeSpawns(
          { ...n, events: n.events.slice(spawnedBefore.get(n.name) ?? 0) },
          TYPE,
          RUN_ID,
        ).some((p) => p.endsWith('/sub-1-call_d')),
      );
    await c.untilTrue(subRunBack, 30_000);
    // Decided after the kill, from a node that survives, through the root, which forwards it.
    const from = survivors[0] as TestNode;
    const decided = runsOn(runs, from.name)
      .ref(RUN_ID)
      .ask<DecideReply>(
        (replyTo) => ({
          type: 'decide',
          runId: request.runId,
          callId: request.callId,
          approved: true,
          by: 'oncall',
          replyTo,
        }),
        { timeoutMs: ASK_MS },
      );
    expect(await c.until(decided)).toEqual({ ok: true });
    await c.untilTrue(() => finished(c, 'triage', RUN_ID), 30_000);

    // The whole tree came back on one node: the root and its sub-run, spawned together.
    const respawned = survivors.map((n) => ({
      node: n.name,
      paths: treeSpawns(
        { ...n, events: n.events.slice(spawnedBefore.get(n.name) ?? 0) },
        TYPE,
        RUN_ID,
      ),
    }));
    const hosts = respawned.filter((r) => r.paths.length > 0);
    expect(hosts).toHaveLength(1);
    const host = hosts[0];
    expect(host?.paths.some((p) => p.endsWith(`/${RUN_ID}`))).toBe(true);
    expect(host?.paths.some((p) => /\/sub-1-call_d$/.test(p))).toBe(true);
    // The tool ran once, after the decision, on the node the tree moved to.
    expect(pages).toEqual([host?.node]);
    const root = await journal(c, 'triage', RUN_ID);
    expect(root.at(-1)).toMatchObject({ type: 'runFinished', outcome: 'completed' });
    const sub = await journal(c, 'investigator', request.runId);
    expect(sub.map((e) => e.type)).toEqual([
      'runStarted',
      'modelResponded',
      'approvalRequested',
      'approvalDecided',
      'toolFinished',
      'modelResponded',
      'runFinished',
    ]);
  });

  it('starts once: a second start journals nothing, and one with another input says so', async () => {
    const { c, runs } = await hosting((get, n) => triageOn(get, n, [], []));
    const ref = runsOn(runs, 'node-3').ref(RUN_ID);
    const start = (input: string) =>
      c.until(
        ref.ask<StartReply>((replyTo) => ({ type: 'start', input, replyTo }), {
          timeoutMs: ASK_MS,
        }),
      );

    expect(await start(INPUT)).toEqual({ started: true });
    expect(await start(INPUT)).toEqual({
      started: false,
      reason: 'alreadyStarted',
      sameInput: true,
    });
    expect(await start('Something else.')).toEqual({
      started: false,
      reason: 'alreadyStarted',
      sameInput: false,
    });
    await c.untilTrue(() => finished(c, 'triage', RUN_ID));
    // And once it has finished, from another node.
    const again = runsOn(runs, 'node-1')
      .ref(RUN_ID)
      .ask<StartReply>((replyTo) => ({ type: 'start', input: INPUT, replyTo }), {
        timeoutMs: ASK_MS,
      });
    expect(await c.until(again)).toEqual({
      started: false,
      reason: 'alreadyStarted',
      sameInput: true,
    });
    const events = await journal(c, 'triage', RUN_ID);
    expect(events.filter((e) => e.type === 'runStarted')).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'runStarted', input: INPUT });
  });

  it('stops itself once it has finished, and is forgotten, and answers status later as finished', async () => {
    const calls: Call[] = [];
    const { c, runs } = await hosting((get, n) => triageOn(get, n, calls, []));
    runsOn(runs, 'node-1').ref(RUN_ID).tell({ type: 'start', input: INPUT });
    await c.untilTrue(() => finished(c, 'triage', RUN_ID));
    await c.advance(1_000);

    const host = c.node(lastCaller(calls));
    const stops = (n: TestNode) =>
      n.events.filter(
        (e) =>
          e.type === 'stopped' &&
          new RegExp(`^/system/sharding/${TYPE}/\\d+/${RUN_ID}$`).test(e.path),
      ).length;
    expect(stops(host)).toBe(1);
    // Forgotten: no shard remembers it, so a failover won't start it again.
    const leases = await c.store.holders(`${TYPE}/`);
    const remembered = await Promise.all(leases.map((l) => c.store.remembered(l.lease)));
    expect(remembered.flat()).toEqual([]);

    const status = runsOn(runs, 'node-2')
      .ref(RUN_ID)
      .ask<RunStatus>((replyTo) => ({ type: 'status', replyTo }), { timeoutMs: ASK_MS });
    expect(await c.until(status)).toMatchObject({ phase: 'finished', outcome: 'completed' });
    await c.advance(1_000);
    // It started again as finished, answered, called nothing, and stopped again.
    expect(entitySpawns(host, TYPE)).toEqual([RUN_ID, RUN_ID]);
    expect(stops(host)).toBe(2);
    expect(calls.map((x) => x.step)).toEqual([1, 2]);
    expect((await journal(c, 'triage', RUN_ID)).at(-1)).toMatchObject({ type: 'runFinished' });
    expect(remembered.flat()).toEqual([]);
  });

  it('cancelled before it starts, finishes with no runStarted, and never starts', async () => {
    const calls: Call[] = [];
    const { c, runs } = await hosting((get, n) => triageOn(get, n, calls, []));
    const ref = runsOn(runs, 'node-1').ref('incident-4212');
    ref.tell({ type: 'cancel', reason: 'A duplicate.' });
    await c.untilTrue(() => finished(c, 'triage', 'incident-4212'));
    const start = ref.ask<StartReply>((replyTo) => ({ type: 'start', input: INPUT, replyTo }), {
      timeoutMs: ASK_MS,
    });
    expect(await c.until(start)).toEqual({
      started: false,
      reason: 'alreadyStarted',
      sameInput: false,
    });
    const events = await journal(c, 'triage', 'incident-4212');
    expect(events).toEqual([
      { type: 'runFinished', outcome: 'cancelled', text: 'Cancelled: A duplicate.' },
    ]);
    expect(calls).toEqual([]);
  });
});

describe('a projection on RUN_TAG', () => {
  it('counts every run’s outcome, across the nodes', async () => {
    const calls: Call[] = [];
    const { c, runs } = await hosting((get, n) => triageOn(get, n, calls, []));
    const ids = Array.from({ length: 9 }, (_, i) => `incident-${String(5000 + i)}`);
    // Started from every node, and one cancelled before it starts.
    ids.forEach((id, i) => {
      const from = runsOn(runs, c.nodes[i % 3]?.name ?? 'node-1');
      if (i === 4) from.ref(id).tell({ type: 'cancel', reason: 'Not needed.' });
      else from.ref(id).tell({ type: 'start', input: `${INPUT} (${id})` });
    });

    const started: string[] = [];
    const outcomes = new Map<Outcome, number>();
    const tallyNode = c.node('node-2');
    tallyNode.system.spawn(
      projection({
        name: 'tally',
        persistence: c.journal,
        tag: RUN_TAG,
        handle(stored) {
          const event = stored.event as RunEvent;
          if (event.type === 'runStarted') started.push(stored.persistenceId);
          if (event.type === 'runFinished') {
            outcomes.set(event.outcome, (outcomes.get(event.outcome) ?? 0) + 1);
          }
        },
      }),
      'tally',
    );
    await c.untilTrue(() => [...outcomes.values()].reduce((a, b) => a + b, 0) === ids.length);
    await c.advance(2_000);

    expect(Object.fromEntries(outcomes)).toEqual({ completed: 8, cancelled: 1 });
    expect(started).toHaveLength(8);
    // Spread over the nodes, as sharding placed them.
    expect(new Set(calls.map((x) => x.node)).size).toBeGreaterThan(1);
    // Only runs' starts and finishes are on the tag.
    const tagged = await c.journal.journal.readByTag(RUN_TAG, 0, 1_000);
    expect(new Set(tagged.map((e) => (e.event as RunEvent).type))).toEqual(
      new Set(['runStarted', 'runFinished']),
    );
    // Each is a run's whole story, as foldRun reads it.
    for (const id of ids) {
      const folded = foldRun(
        triageOn(() => c, c.node('node-1'), [], []),
        id,
        await journal(c, 'triage', id),
      );
      expect(folded.state.phase).toBe('finished');
    }
  });
});
