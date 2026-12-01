// Milestone 5, T4: a graceful handoff (decision 0022). Three in-memory nodes host the runs and a
// fourth, `client`, hosts nothing and starts them through the handle, on one ManualScheduler. A run
// whose shard is handed off, by a leave or a rebalance, finishes its calls in flight first, and
// its sub-runs do too, up to `handoffMs`. Calls are held open by the test, so they're in flight
// outside the run's mailbox when the handoff begins.

import type { StoredEvent } from '@kylewillett/troupe/persistence';
import { afterEach, describe, expect, it } from 'vitest';
import { shardRuns, type ClusterRunHandle, type ShardedRuns } from '../../src/cluster/index.ts';
import {
  agent,
  delegate,
  tool,
  type Agent,
  type Model,
  type ModelResponse,
  type RunEvent,
  type RunReport,
} from '../../src/index.ts';
import { callTool, say } from '../../src/testkit/index.ts';
import {
  createTestCluster,
  entitySpawns,
  type TestCluster,
  type TestNode,
} from '../helpers/cluster.ts';

const TYPE = 'run-triage';
const HOSTS = ['node-1', 'node-2', 'node-3'];
/** The node that leaves, in every test, so which runs it holds is the same on every run. */
const LEAVING = 'node-2';
const INPUT = 'Checkout is returning 502s.';
/** Enough runs that the leaving node holds some at every point. */
const RUNS = 24;
/** Long enough that a run held to its bound would show. */
const HANDOFF_MS = 20_000;

const open: TestCluster[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.shutdown()));
});

/** A model or tool call, as the test saw it begin. */
interface Call {
  readonly node: string;
  /** The run it's for, a sub-run's id included. */
  readonly runId: string;
  /** The root run it's under. */
  readonly root: string;
  /** `model <agent> <step>`, or `tool <name>`. */
  readonly what: string;
  /** A tool's idempotency key. */
  readonly key?: string;
  readonly at: number;
}

/** What to do with a call: let it answer, hold it until `release`, or never answer. */
type Rule = (call: Call, attempt: number) => 'go' | 'hold' | 'never';

/** Every call across the nodes, and the ones held open. */
interface World {
  readonly calls: Call[];
  readonly held: { readonly call: Call; readonly go: () => void }[];
  rule: Rule;
  /** Lets every held call answer, and every later one go at once. */
  release(): void;
}

function world(rule: Rule, rotation: readonly string[] = POINTS): World {
  points.byRoot.clear();
  points.byNode.clear();
  points.rotation = rotation;
  const w: World = {
    calls: [],
    held: [],
    rule,
    release() {
      w.rule = () => 'go';
      for (const h of w.held.splice(0)) h.go();
    },
  };
  return w;
}

function rootOf(runId: string): string {
  return runId.split('/')[0] ?? runId;
}

/** Records the call and waits as the world's rule says. */
function enter(w: World, call: Omit<Call, 'root'>): Promise<void> {
  const c: Call = { ...call, root: rootOf(call.runId) };
  const attempt = w.calls.filter((x) => x.runId === c.runId && x.what === c.what).length;
  w.calls.push(c);
  assignPoint(c);
  const rule = w.rule(c, attempt);
  if (rule === 'go') return Promise.resolve();
  if (rule === 'never') return new Promise(() => undefined);
  return new Promise((resolve) => {
    w.held.push({ call: c, go: resolve });
  });
}

/**
 * Answers each step from `responses` by how far the transcript has got, so a run gets the same
 * answers on whichever node asks.
 */
function model(
  w: World,
  node: string,
  agentName: string,
  responses: readonly ModelResponse[],
  now: () => number,
): Model {
  return {
    name: 'scripted',
    async call(request, options) {
      const step = (request.transcript.length - 1) / 2 + 1;
      const runId = options.runId ?? '?';
      await enter(w, { node, runId, what: `model ${agentName} ${String(step)}`, at: now() });
      const response = responses[step - 1];
      if (response === undefined) throw new Error(`no response for ${String(step)}`);
      return response;
    },
  };
}

const ROOT: readonly ModelResponse[] = [
  callTool('page', { team: 'checkout' }, { id: 'call_p' }),
  callTool('investigate', { task: 'Find out why checkout returns 502s.' }, { id: 'call_d' }),
  say('Paged checkout, and found a bad deploy.'),
];
const SUB: readonly ModelResponse[] = [
  callTool('read_log', { service: 'checkout' }, { id: 'call_l' }),
  say('A bad deploy.'),
];
/** Where a run can be held: its own model and tool, and its sub-run's. */
const POINTS: readonly string[] = [
  'model triage 1',
  'tool page',
  'model investigator 1',
  'tool read_log',
];
const ROOT_EVENTS = [
  'runStarted',
  'modelResponded',
  'toolFinished',
  'modelResponded',
  'toolFinished',
  'modelResponded',
  'runFinished',
];
const SUB_EVENTS = [
  'runStarted',
  'modelResponded',
  'toolFinished',
  'modelResponded',
  'runFinished',
];

/**
 * The triage agent as one node defines it: it pages, which isn't idempotent and may need
 * approval, then delegates to an investigator that reads a log, which is idempotent.
 */
function triageOn(w: World, c: () => TestCluster, n: TestNode, approval = false): Agent {
  const now = () => c().scheduler.now();
  const sub = agent({
    name: 'investigator',
    model: model(w, n.name, 'investigator', SUB, now),
    system: 'You investigate.',
    tools: [
      tool({
        name: 'read_log',
        description: 'Reads a log.',
        input: { type: 'object' },
        idempotent: true,
        run: async (_input, ctx) => {
          const runId = ctx.idempotencyKey.split(':')[0] ?? '?';
          await enter(w, {
            node: n.name,
            runId,
            what: 'tool read_log',
            key: ctx.idempotencyKey,
            at: now(),
          });
          return { lines: ['502 upstream'] };
        },
      }),
    ],
    persistence: n.persistence,
    clock: now,
  });
  return agent({
    name: 'triage',
    model: model(w, n.name, 'triage', ROOT, now),
    system: 'You triage production incidents.',
    tools: [
      tool({
        name: 'page',
        description: 'Pages a team.',
        input: { type: 'object' },
        needsApproval: approval,
        run: async (_input, ctx) => {
          const runId = ctx.idempotencyKey.split(':')[0] ?? '?';
          await enter(w, {
            node: n.name,
            runId,
            what: 'tool page',
            key: ctx.idempotencyKey,
            at: now(),
          });
          return 'paged';
        },
      }),
      delegate(sub, { name: 'investigate', description: 'Investigates.' }),
    ],
    persistence: n.persistence,
    clock: now,
  });
}

interface Hosted {
  readonly c: TestCluster;
  readonly runs: Map<string, ShardedRuns>;
  readonly client: ShardedRuns;
}

/** Three hosting nodes and a client, each with the agent, handing off for `handoffMs`. */
async function hosting(w: World, handoffMs: number, approval = false): Promise<Hosted> {
  const runs = new Map<string, ShardedRuns>();
  const made: { cluster?: TestCluster } = {};
  const get = (): TestCluster => {
    if (made.cluster === undefined) throw new Error('the cluster is still starting');
    return made.cluster;
  };
  const c = await createTestCluster({
    names: [...HOSTS, 'client'],
    setup(n) {
      runs.set(
        n.name,
        shardRuns(n.cluster, triageOn(w, get, n, approval), {
          shardCount: 12,
          handoffMs,
          host: n.name !== 'client',
          watchMs: 3_000,
        }),
      );
    },
  });
  made.cluster = c;
  open.push(c);
  const client = runs.get('client');
  if (client === undefined) throw new Error('no client');
  return { c, runs, client };
}

async function journal(c: TestCluster, a: string, runId: string): Promise<RunEvent[]> {
  const stored = await c.journal.journal.read(`run-${a}-${runId}`, 1, 10_000);
  return stored.map((e) => e.event as RunEvent);
}

/** The sub-run's id under `root`, from the root's delegation. */
async function subRunOf(c: TestCluster, root: string): Promise<string> {
  const tagged = await c.journal.journal.readByTag('steadfast.run', 0, 10_000);
  const found = tagged.find(
    (e: StoredEvent) =>
      e.persistenceId.startsWith(`run-investigator-${root}/`) &&
      (e.event as RunEvent).type === 'runStarted',
  );
  if (found === undefined) throw new Error(`no sub-run under ${root}`);
  return found.persistenceId.slice('run-investigator-'.length);
}

/** Starts `count` runs from the client, and returns their handles' reports. */
function startRuns(h: Hosted, count: number): { ids: string[]; done: Promise<RunReport[]> } {
  const ids = Array.from({ length: count }, (_, i) => `incident-${String(i)}`);
  const handles: ClusterRunHandle[] = ids.map((id) =>
    h.client.start(id, { input: `${INPUT} ${id}` }),
  );
  const done = Promise.all(handles.map((x) => x.done));
  // A test that fails first shuts the cluster down, which rejects every handle.
  done.catch(() => undefined);
  return { ids, done };
}

/**
 * Where each run is held, by its root's id. Each node hands out the points in turn, as runs first
 * call the model on it, so the leaving node holds runs at every point, wherever sharding puts them.
 */
const points: {
  readonly byRoot: Map<string, string>;
  readonly byNode: Map<string, number>;
  rotation: readonly string[];
} = { byRoot: new Map(), byNode: new Map(), rotation: POINTS };

function assignPoint(call: Call): void {
  if (call.what !== 'model triage 1' || points.byRoot.has(call.root)) return;
  const n = points.byNode.get(call.node) ?? 0;
  points.byNode.set(call.node, n + 1);
  points.byRoot.set(call.root, points.rotation[n % points.rotation.length] ?? '');
}

/** Where the run `runId` is in, or under, is held. */
function pointOf(runId: string): string {
  return points.byRoot.get(rootOf(runId)) ?? '';
}

/** How many times each call was made, by run and call. */
function counts(calls: readonly Call[]): Map<string, number> {
  const seen = new Map<string, number>();
  for (const x of calls)
    seen.set(`${x.runId} ${x.what}`, (seen.get(`${x.runId} ${x.what}`) ?? 0) + 1);
  return seen;
}

/** The roots whose calls were held on `node`. */
function heldOn(w: World, node: string): string[] {
  return [...new Set(w.held.filter((x) => x.call.node === node).map((x) => x.call.root))];
}

/** Checks every run's journal, and its sub-run's, is whole, with no call failed or interrupted. */
async function expectWhole(c: TestCluster, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    expect(
      (await journal(c, 'triage', id)).map((e) => e.type),
      id,
    ).toEqual(ROOT_EVENTS);
    expect(
      (await journal(c, 'investigator', await subRunOf(c, id))).map((e) => e.type),
      id,
    ).toEqual(SUB_EVENTS);
  }
}

/** Advances until `promise` has settled, and says whether it did within `ms`. */
function settled(p: Promise<unknown>): () => boolean {
  const s = { done: false };
  p.then(
    () => (s.done = true),
    () => (s.done = true),
  );
  return () => s.done;
}

describe('a node that leaves', () => {
  it('hands its runs off with no call repeated or interrupted, once their calls in flight and their sub-runs’ have finished', async () => {
    // Every run is held at one point: its own model call or tool, or its sub-run's.
    const w = world((call, attempt) =>
      attempt === 0 && call.what === pointOf(call.runId) ? 'hold' : 'go',
    );
    const h = await hosting(w, HANDOFF_MS);
    const { c } = h;
    const { ids, done } = startRuns(h, RUNS);
    await c.untilTrue(() => w.held.length === ids.length);
    const moving = heldOn(w, LEAVING);
    // The leaving node has runs held at every point, a sub-run's included.
    expect(new Set(moving.map(pointOf))).toEqual(new Set(POINTS));

    const leaveAt = c.scheduler.now();
    const left = settled(c.node(LEAVING).cluster.leave());
    // Past the lease's ttl, the runs are still where they were, waiting for their calls.
    await c.advance(4_000);
    expect(left()).toBe(false);
    expect(w.calls.filter((x) => x.at >= leaveAt)).toEqual([]);

    const releasedAt = c.scheduler.now();
    w.release();
    const reports = await c.until(done);
    await c.untilTrue(left);
    // Each run went as soon as its calls had finished, not at the bound.
    expect(c.scheduler.now() - releasedAt).toBeLessThan(HANDOFF_MS / 4);

    expect(reports.map((r) => r.outcome)).toEqual(ids.map(() => 'completed'));
    // No call was made twice, and none was interrupted or failed.
    expect([...counts(w.calls).values()].every((n) => n === 1)).toBe(true);
    await expectWhole(c, ids);
    for (const root of moving) {
      const calls = w.calls.filter((x) => x.root === root);
      const at = calls.findIndex((x) => x.what === pointOf(root));
      // The held call finished on the leaving node, and the run went on elsewhere.
      expect(calls[at]?.node).toBe(LEAVING);
      const after = calls.slice(at + 1);
      expect(after.length).toBeGreaterThan(0);
      expect(after.every((x) => x.node !== LEAVING)).toBe(true);
    }
  });

  it('stops a call still going at handoffMs, which the next node treats as a kill would', async () => {
    const BOUND_MS = 3_000;
    // On the leaving node, a run's own tool or its sub-run's model call never answers.
    const w = world((call, attempt) =>
      attempt === 0 && call.node === LEAVING && call.what === pointOf(call.runId) ? 'never' : 'go',
    );
    const h = await hosting(w, BOUND_MS);
    const { c } = h;
    const { ids, done } = startRuns(h, RUNS);
    const stuck = (): string[] => [
      ...new Set(
        w.calls.filter((x) => x.node === LEAVING && x.what === pointOf(x.runId)).map((x) => x.root),
      ),
    ];
    // Every run elsewhere finishes, and those on the leaving node are stuck.
    await c.untilTrue(async () => {
      const finished = await Promise.all(
        ids.map(async (id) =>
          (await journal(c, 'triage', id)).some((e) => e.type === 'runFinished'),
        ),
      );
      return finished.filter(Boolean).length + stuck().length === ids.length;
    });
    const moving = stuck();
    expect(new Set(moving.map(pointOf))).toEqual(new Set(POINTS));

    const leaveAt = c.scheduler.now();
    const left = settled(c.node(LEAVING).cluster.leave());
    await c.advance(BOUND_MS - 200);
    expect(left()).toBe(false);
    expect(w.calls.filter((x) => x.at >= leaveAt)).toEqual([]);
    // Resumed elsewhere soon after the run's own bound, well before Troupe's.
    const resumed = (): boolean =>
      moving.every((root) =>
        w.calls.some((x) => x.root === root && x.at >= leaveAt && x.node !== LEAVING),
      );
    await c.untilTrue(resumed, 10_000);
    expect(c.scheduler.now() - leaveAt).toBeLessThan(BOUND_MS + 2_000);

    const reports = await c.until(done);
    expect(reports.map((r) => r.outcome)).toEqual(ids.map(() => 'completed'));
    const made = counts(w.calls);
    for (const root of moving) {
      const point = pointOf(root);
      if (point.startsWith('model')) {
        // A model call is made again on the next node.
        const runId = point === 'model triage 1' ? root : await subRunOf(c, root);
        expect(made.get(`${runId} ${point}`), root).toBe(2);
      } else if (point === 'tool page') {
        // A tool that isn't idempotent isn't run again: the model hears it was interrupted.
        expect(made.get(`${root} tool page`), root).toBe(1);
        const paged = (await journal(c, 'triage', root)).find(
          (e) => e.type === 'toolFinished' && e.callId === 'call_p',
        );
        expect(paged).toMatchObject({ result: { ok: false, interrupted: true } });
      } else {
        // An idempotent tool runs again, with the same key.
        const sub = await subRunOf(c, root);
        const reads = w.calls.filter((x) => x.runId === sub && x.what === 'tool read_log');
        expect(reads.map((x) => x.node === LEAVING)).toEqual([true, false]);
        expect(new Set(reads.map((x) => x.key)).size).toBe(1);
      }
    }
  });

  it('isn’t held up by a run waiting for approval, which is decided on the next node', async () => {
    const w = world(() => 'go');
    const h = await hosting(w, HANDOFF_MS, true);
    const { c } = h;
    const { ids, done } = startRuns(h, 6);
    const requests = async (): Promise<Extract<RunEvent, { type: 'approvalRequested' }>[]> => {
      const tagged = await c.journal.journal.readByTag('steadfast.approval', 0, 100);
      return tagged.flatMap((e) => {
        const event = e.event as RunEvent;
        return event.type === 'approvalRequested' ? [event] : [];
      });
    };
    await c.untilTrue(async () => (await requests()).length === ids.length);
    const waiting = [...new Set(w.calls.filter((x) => x.node === LEAVING).map((x) => x.root))];
    expect(waiting.length).toBeGreaterThan(0);

    const leaveAt = c.scheduler.now();
    const left = settled(c.node(LEAVING).cluster.leave());
    // Nothing is in flight, so the runs go at once, not after handoffMs.
    await c.untilTrue(left, 5_000);
    expect(c.scheduler.now() - leaveAt).toBeLessThan(5_000);
    const back = (): boolean =>
      waiting.every((root) =>
        c.nodes.some((n) => n.name !== LEAVING && entitySpawns(n, TYPE).includes(root)),
      );
    await c.untilTrue(back, 10_000);

    for (const r of await requests()) {
      const reply = await c.until(
        h.client.decide({ runId: r.runId, callId: r.callId, approved: true, by: 'oncall' }),
      );
      expect(reply).toEqual({ ok: true });
    }
    const reports = await c.until(done);
    expect(reports.map((r) => r.outcome)).toEqual(ids.map(() => 'completed'));
    for (const root of waiting) {
      const pages = w.calls.filter((x) => x.root === root && x.what === 'tool page');
      expect(pages.map((x) => x.node === LEAVING)).toEqual([false]);
    }
  });

  it('killed while it drains is a kill: its runs resume elsewhere from their journals', async () => {
    // On the leaving node, a run's own tool, or its sub-run's, never answers.
    const w = world(
      (call, attempt) =>
        attempt === 0 &&
        call.node === LEAVING &&
        call.what.startsWith('tool') &&
        call.what === pointOf(call.runId)
          ? 'never'
          : 'go',
      ['tool page', 'tool read_log'],
    );
    const h = await hosting(w, HANDOFF_MS);
    const { c } = h;
    const { ids, done } = startRuns(h, RUNS);
    const stuck = (): string[] =>
      [
        ...new Set(
          w.calls
            .filter((x) => x.node === LEAVING && x.what === pointOf(x.runId))
            .map((x) => x.root),
        ),
      ].filter((root) => pointOf(root).startsWith('tool'));
    await c.untilTrue(async () => {
      const finished = await Promise.all(
        ids.map(async (id) =>
          (await journal(c, 'triage', id)).some((e) => e.type === 'runFinished'),
        ),
      );
      return finished.filter(Boolean).length + stuck().length === ids.length;
    });
    const moving = stuck();
    expect(new Set(moving.map(pointOf))).toEqual(new Set(['tool page', 'tool read_log']));

    c.node(LEAVING)
      .cluster.leave()
      .catch(() => undefined);
    await c.advance(1_000);
    c.kill(LEAVING);

    const reports = await c.until(done);
    expect(reports.map((r) => r.outcome)).toEqual(ids.map(() => 'completed'));
    for (const root of moving) {
      if (pointOf(root) === 'tool page') {
        expect(w.calls.filter((x) => x.root === root && x.what === 'tool page')).toHaveLength(1);
        const paged = (await journal(c, 'triage', root)).find(
          (e) => e.type === 'toolFinished' && e.callId === 'call_p',
        );
        expect(paged).toMatchObject({ result: { ok: false, interrupted: true } });
      } else {
        const reads = w.calls.filter((x) => x.root === root && x.what === 'tool read_log');
        expect(reads.map((x) => x.node === LEAVING)).toEqual([true, false]);
        expect(new Set(reads.map((x) => x.key)).size).toBe(1);
      }
    }
  });
});

describe('a rebalance to a new node', () => {
  it('drains the runs that move the same way', async () => {
    const w = world((call, attempt) =>
      attempt === 0 && call.what === pointOf(call.runId) ? 'hold' : 'go',
    );
    const h = await hosting(w, HANDOFF_MS);
    const { c } = h;
    const { ids, done } = startRuns(h, RUNS);
    await c.untilTrue(() => w.held.length === ids.length);
    const before = new Map(ids.map((id) => [id, w.calls.find((x) => x.root === id)?.node]));

    const joined = await c.addNode('node-4');
    // The shards that move wait for their runs' calls.
    await c.advance(4_000);
    expect(entitySpawns(joined, TYPE)).toEqual([]);

    const releasedAt = c.scheduler.now();
    w.release();
    const reports = await c.until(done);
    expect(c.scheduler.now() - releasedAt).toBeLessThan(HANDOFF_MS / 4);
    expect(reports.map((r) => r.outcome)).toEqual(ids.map(() => 'completed'));
    const moved = [...new Set(entitySpawns(joined, TYPE))];
    expect(moved.length).toBeGreaterThan(0);
    expect([...counts(w.calls).values()].every((n) => n === 1)).toBe(true);
    await expectWhole(c, ids);
    for (const root of moved) {
      const calls = w.calls.filter((x) => x.root === root);
      const at = calls.findIndex((x) => x.what === pointOf(root));
      // The held call finished where the run was, and it went on on the new node.
      expect(calls[at]?.node).toBe(before.get(root));
      expect(calls.slice(at + 1).every((x) => x.node === 'node-4')).toBe(true);
    }
  });
});
