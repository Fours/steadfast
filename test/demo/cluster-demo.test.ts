// The cluster page's cluster (milestone 5, T7): 300 incident runs on three nodes in one page, on
// one ManualScheduler. Killing a node moves its runs to the others a lease later, and each carries
// on and finishes, with the counter saying what the kill cost; a graceful leave moves runs with
// nothing repeated or interrupted; and each run's journal says which node wrote each stretch.

import { afterEach, describe, expect, it } from 'vitest';
import {
  clusterDemo,
  LEASES,
  RUNS,
  runIdOf,
  type ClusterDemo,
  type Spot,
} from '../../demo/src/cluster/domain/cluster-demo.ts';
import type { RunEvent } from '../../src/index.ts';
import { nextTurn, until } from './helpers.ts';

const demos: ClusterDemo[] = [];

afterEach(async () => {
  for (const demo of demos.splice(0)) await demo.dispose();
});

function make(runs?: number): ClusterDemo {
  const demo = clusterDemo({ yieldToEventLoop: nextTurn, ...(runs === undefined ? {} : { runs }) });
  demos.push(demo);
  return demo;
}

const finished = (demo: ClusterDemo, n: number) => () => demo.view().finished === n;

/** How each root run's journal ended, by outcome. */
async function outcomes(demo: ClusterDemo, n: number): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (let i = 1; i <= n; i++) {
    const stored = await demo.persistence.journal.read(`run-triage-${runIdOf(i)}`, 1, 1_000);
    const last = stored.at(-1)?.event as RunEvent | undefined;
    const outcome = last?.type === 'runFinished' ? last.outcome : 'unfinished';
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  }
  return counts;
}

/** The live runs on `address`, by what they're doing. */
function on(demo: ClusterDemo, address: string): Partial<Record<Spot, number>> {
  const counts: Partial<Record<Spot, number>> = {};
  for (const r of demo.view().runs) {
    if (r.address === address && r.spot !== 'finished') counts[r.spot] = (counts[r.spot] ?? 0) + 1;
  }
  return counts;
}

const sum = (counts: Partial<Record<Spot, number>>): number =>
  Object.values(counts).reduce((a, b) => a + b, 0);

/** Lets time pass until runs are on every node, a little past `started`. */
async function busy(demo: ClusterDemo, started: number): Promise<void> {
  await until(demo.clock, () => demo.view().started >= started, 500);
  await demo.clock.advance(3_000);
}

describe('300 runs on three nodes', () => {
  it('spread about evenly and all complete, with one page each and nothing to count', async () => {
    const demo = make();
    await until(demo.clock, finished(demo, RUNS), 500);
    const view = demo.view();
    const byNode: Record<string, number> = {};
    for (const r of view.runs) byNode[r.address ?? '-'] = (byNode[r.address ?? '-'] ?? 0) + 1;
    expect(Object.keys(byNode).sort()).toEqual(['node-1', 'node-2', 'node-3']);
    for (const n of Object.values(byNode)) expect(n).toBeGreaterThan(80);
    expect(await outcomes(demo, RUNS)).toEqual({ completed: RUNS });
    expect(view.pages).toBe(RUNS);
    expect(view.total).toEqual({ repeated: { model: 0, tool: 0 }, interrupted: 0, pagesTwice: 0 });
    expect(view.disruptions).toEqual([]);
    // Every run's journal was written on one node, from its first event.
    expect(demo.marks(runIdOf(1))[runIdOf(1)]).toEqual([
      { seq: 1, node: expect.stringMatching(/^node-[123]#1$/) as unknown },
    ]);
  }, 60_000);
});

describe('killing a node', () => {
  it('greys its runs at once, moves them to the others a lease later, and every run completes', async () => {
    const demo = make();
    await busy(demo, 100);
    const before = on(demo, 'node-2');
    const held = sum(before);
    expect(held).toBeGreaterThan(10);
    await demo.kill('node-2');

    // At once: every run that was on node 2 is on a dead node.
    expect(on(demo, 'node-2')).toEqual({ lost: held });
    const killedAt = demo.view().now;

    // A lease later, none is left there: each is back on node 1 or node 3.
    await until(demo.clock, () => sum(on(demo, 'node-2')) === 0, 100);
    const back = demo.view().now - killedAt;
    expect(back).toBeGreaterThanOrEqual(LEASES.ttlMs - LEASES.renewMs);
    expect(back).toBeLessThan(LEASES.ttlMs + 6_000);
    const [kill] = demo.view().disruptions;
    expect(kill).toMatchObject({ press: 'kill', address: 'node-2', runs: held, moved: held });

    await until(demo.clock, finished(demo, RUNS), 500);
    expect(await outcomes(demo, RUNS)).toEqual({ completed: RUNS });
    expect(demo.view().nodes.find((n) => n.address === 'node-2')?.state).toBe('killed');
  }, 60_000);

  it('counts what the kill cost: the calls in flight interrupted, and made again, and no page twice', async () => {
    const demo = make();
    await busy(demo, 100);
    await demo.kill('node-2');
    await until(demo.clock, finished(demo, RUNS), 500);
    const view = demo.view();
    const [kill] = view.disruptions;
    // One press, so it explains everything the counter counted.
    expect(kill?.cost).toEqual(view.total);
    expect(view.total.interrupted).toBeGreaterThan(0);
    expect(view.total.repeated.model).toBeGreaterThan(0);
    expect(view.total.pagesTwice).toBe(0);
    expect(view.pages).toBe(RUNS);
    // A model call in flight is made again on another node, so each one interrupted is repeated,
    // but for a page, which isn't idempotent, so is never run again (decision 0003).
    const { model, tool } = view.total.repeated;
    expect(model + tool).toBeGreaterThanOrEqual(view.total.interrupted - (kill?.runs ?? 0));
  }, 60_000);

  it('marks a moved run’s journal with each node that wrote it', async () => {
    const demo = make();
    await busy(demo, 100);
    const moved = demo.view().runs.find((r) => r.address === 'node-2' && r.spot === 'model');
    expect(moved).toBeDefined();
    const runId = moved?.runId ?? '';
    await demo.kill('node-2');
    await until(demo.clock, finished(demo, RUNS), 500);
    const marks = demo.marks(runId)[runId] ?? [];
    expect(marks.map((m) => m.node)).toEqual(['node-2#1', expect.stringMatching(/^node-[13]#1$/)]);
    expect(marks[0]?.seq).toBe(1);
    // The second incarnation began where the first's journal ended.
    const stored = await demo.persistence.journal.read(`run-triage-${runId}`, 1, 1_000);
    const firstOnNew = stored.findIndex((e) => !e.tags.includes('node:node-2#1'));
    expect(marks[1]?.seq).toBe(firstOnNew + 1);
  }, 60_000);

  it('moves a third of the runs back when the node starts again, between steps, at no cost', async () => {
    const demo = make();
    await busy(demo, 50);
    await demo.kill('node-2');
    await until(demo.clock, () => sum(on(demo, 'node-2')) === 0, 100);
    const cost = demo.view().total;
    await demo.restart('node-2');
    // Its shards come back to it, a couple at a time, each once its runs' calls have finished.
    await until(demo.clock, () => sum(on(demo, 'node-2')) > 0, 100);
    for (let i = 0; i < 60 && ((await demo.shards())['node-2'] ?? 0) < 19; i++) {
      await demo.clock.advance(1_000);
    }
    expect((await demo.shards())['node-2']).toBeGreaterThanOrEqual(19);
    const [restart] = demo.view().disruptions;
    expect(restart).toMatchObject({ press: 'restart', address: 'node-2' });
    expect(restart?.moved).toBeGreaterThan(0);
    expect(demo.view().nodes.find((n) => n.address === 'node-2')).toEqual({
      address: 'node-2',
      incarnation: 2,
      state: 'up',
    });
    await until(demo.clock, finished(demo, RUNS), 500);
    expect(await outcomes(demo, RUNS)).toEqual({ completed: RUNS });
    expect(demo.view().disruptions[0]?.cost).toEqual({
      repeated: { model: 0, tool: 0 },
      interrupted: 0,
      pagesTwice: 0,
    });
    // Nothing the restart moved was made again.
    expect(demo.view().total).toEqual(cost);
  }, 60_000);
});

describe('a graceful leave', () => {
  it('moves the node’s runs to the others with nothing repeated or interrupted', async () => {
    const demo = make();
    await busy(demo, 100);
    const held = sum(on(demo, 'node-3'));
    expect(held).toBeGreaterThan(10);
    await demo.leave('node-3');
    expect(demo.view().nodes.find((n) => n.address === 'node-3')?.state).toBe('leaving');
    await until(demo.clock, () => sum(on(demo, 'node-3')) === 0, 100);
    await until(demo.clock, finished(demo, RUNS), 500);
    const view = demo.view();
    expect(view.nodes.find((n) => n.address === 'node-3')?.state).toBe('left');
    const [leave] = view.disruptions;
    expect(leave).toMatchObject({ press: 'leave', address: 'node-3', runs: held, moved: held });
    expect(view.total).toEqual({ repeated: { model: 0, tool: 0 }, interrupted: 0, pagesTwice: 0 });
    expect(await outcomes(demo, RUNS)).toEqual({ completed: RUNS });
  }, 60_000);
});

describe('the buttons', () => {
  it('add nodes up to five, each taking shards from the others at no cost', async () => {
    const demo = make(60);
    await busy(demo, 50);
    expect(await demo.add()).toBe('node-4');
    expect(await demo.add()).toBe('node-5');
    expect(await demo.add()).toBeUndefined();
    await until(demo.clock, finished(demo, 60), 500);
    const shards = await demo.shards();
    expect(Object.keys(shards).sort()).toEqual(['node-1', 'node-2', 'node-3', 'node-4', 'node-5']);
    expect(demo.view().total).toEqual({
      repeated: { model: 0, tool: 0 },
      interrupted: 0,
      pagesTwice: 0,
    });
  }, 60_000);

  it('ignore a press on a node that can’t take it', async () => {
    const demo = make(0);
    await demo.clock.advance(3_000);
    await demo.restart('node-1');
    await demo.kill('node-9');
    await demo.leave('dispatcher');
    expect(demo.view().disruptions).toEqual([]);
    await demo.kill('node-1');
    await demo.kill('node-1');
    await demo.leave('node-1');
    expect(demo.view().disruptions).toHaveLength(1);
  }, 60_000);
});

describe('reading a run', () => {
  it('reads the root and its sub-run from the journal every node shares', async () => {
    const demo = make(25);
    await until(demo.clock, finished(demo, 25), 500);
    const root = await demo.read('triage', runIdOf(1));
    expect(root.events.at(-1)?.event.type).toBe('runFinished');
    const sub = Object.keys(demo.marks(runIdOf(1))).find((id) => id.includes('/'));
    expect(sub).toBeDefined();
    const analyst = await demo.read('log-analyst', sub ?? '', 2);
    expect(analyst.events).toHaveLength(2);
  }, 60_000);

  it('passes on every run’s progress as the dispatcher hears it', async () => {
    const demo = make(25);
    const heard = new Set<string>();
    const stop = demo.onProgress((p) => {
      if (p.type === 'journaled' && p.event.type === 'runFinished') heard.add(p.runId);
    });
    await until(demo.clock, finished(demo, 25), 500);
    stop();
    expect([...heard].filter((id) => !id.includes('/'))).toHaveLength(25);
  }, 60_000);
});
