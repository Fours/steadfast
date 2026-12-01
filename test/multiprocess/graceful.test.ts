// A graceful leave on real processes: SIGTERM to a node with runs calling the model and tools lets
// each finish its calls in flight, then hands it off, so no call is made twice or cut off
// (milestone 5, T6, after decision 0022).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { interruptedTools, overlapProblems, rootOutcomes } from './journal.ts';
import { TestCluster, type Proc } from './harness.ts';

const RUNS = 300;

describe('a node that leaves gracefully', () => {
  let cluster: TestCluster;

  beforeAll(async () => {
    cluster = await TestCluster.start();
  }, 60_000);

  afterAll(async () => {
    await cluster.close();
  });

  it('repeats and interrupts no call', async () => {
    await cluster.dispatch({ RUNS: String(RUNS), APPROVE_MS: '1000' });
    await cluster.waitFor('every run started', (s) => s.line.ev === 'allStarted', {
      timeoutMs: 120_000,
      since: 0,
    });

    const now = cluster.seen.length;
    const [leaver] = [...cluster.nodes].sort(
      (a: Proc, b: Proc) => cluster.runsOn(b, now).size - cluster.runsOn(a, now).size,
    );
    if (leaver === undefined) throw new Error('no nodes');
    const inFlight = cluster.modelCallsInFlight(leaver, now);
    expect(inFlight.size).toBeGreaterThan(0);
    const stopped = cluster.seen.length;
    expect(await leaver.stop()).toBe(0);

    // Each call in flight as the leave began was answered on the node that made it.
    const answered = new Set(
      cluster.lines('answered', stopped, leaver.name).map((s) => String(s.line['key'])),
    );
    expect([...inFlight].filter((key) => !answered.has(key))).toEqual([]);

    await cluster.waitFor(
      'every run finished',
      (s) => s.from === 'dispatcher' && s.line.ev === 'summary',
      { timeoutMs: 240_000, since: stopped },
    );
    await cluster.stopAll();

    const tables = await cluster.tables();
    expect(tables.outcomes).toEqual({ completed: RUNS });
    expect(tables.pagesSentTwice).toBe(0);
    expect(tables.repeated).toEqual({ model: 0, tool: 0 });
    const rows = await cluster.journal();
    expect(interruptedTools(rows)).toEqual([]);
    expect(overlapProblems(rows)).toEqual([]);
    expect([...rootOutcomes(rows).values()].filter((o) => o !== 'completed')).toEqual([]);
    expect(cluster.conflicts()).toEqual([]);
  }, 480_000);
});
