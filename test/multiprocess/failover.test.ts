// Incident runs on real processes with the default timings: three nodes and a dispatcher on TCP
// and Postgres run 1,000 runs, and `kill -9` of the busiest node brings its runs back on the
// others within 15 s, from their journals, with every run completed and no page sent twice
// (milestone 5, T6).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { interruptedTools, overlapProblems, rootOutcomes, writersByStream } from './journal.ts';
import { addressOf, TestCluster, type Proc } from './harness.ts';

/** The longest a killed node's calls in flight may take to start again elsewhere. */
const FAILOVER_LIMIT_MS = 15_000;
const RUNS = 1_000;

describe('1,000 runs on three nodes, with the default timings', () => {
  let cluster: TestCluster;

  beforeAll(async () => {
    cluster = await TestCluster.start();
  }, 60_000);

  afterAll(async () => {
    await cluster.close();
  });

  it('brings a killed node’s runs back on the others, from their journals', async () => {
    await cluster.dispatch({ RUNS: String(RUNS), APPROVE_MS: '1000' });
    await cluster.waitFor('every run started', (s) => s.line.ev === 'allStarted', {
      timeoutMs: 120_000,
      since: 0,
    });

    // Kill the busiest node, with no warning, while it has about a third of the runs in flight.
    const now = cluster.seen.length;
    const busiest = (): Proc => {
      const [first] = [...cluster.nodes].sort(
        (a, b) => cluster.runsOn(b, now).size - cluster.runsOn(a, now).size,
      );
      if (first === undefined) throw new Error('no nodes');
      return first;
    };
    const victim = busiest();
    const victimKey = victim.key;
    const killed = cluster.seen.length;
    const runsOnVictim = cluster.runsOn(victim, killed);
    const inFlight = cluster.modelCallsInFlight(victim, killed);
    expect(runsOnVictim.size).toBeGreaterThan(RUNS / 5);
    expect(inFlight.size).toBeGreaterThan(0);
    const killedAt = performance.now();
    await victim.kill();

    // Each model call the kill cut off starts again on another node, from the run's journal.
    const back = new Map<string, number>();
    await cluster.until(
      "the victim's calls in flight made again elsewhere",
      () => {
        for (const { line, at, from } of cluster.lines('call', killed)) {
          const key = String(line['key']);
          if (from !== victim.name && inFlight.has(key) && !back.has(key)) {
            back.set(key, at - killedAt);
          }
        }
        return back.size === inFlight.size;
      },
      FAILOVER_LIMIT_MS + 30_000,
    );
    const times = [...back.values()].sort((a, b) => a - b);
    console.info(
      `kill -9 of ${victim.name}: ${String(runsOnVictim.size)} runs on it, ` +
        `${String(inFlight.size)} model calls in flight, made again ${String(Math.round(times[0] ?? 0))} ` +
        `to ${String(Math.round(times.at(-1) ?? 0))} ms after the kill`,
    );
    expect(times.at(-1)).toBeLessThanOrEqual(FAILOVER_LIMIT_MS);

    const summary = await cluster.waitFor(
      'every run finished',
      (s) => s.from === 'dispatcher' && s.line.ev === 'summary',
      { timeoutMs: 240_000, since: killed },
    );
    console.info(`summary: ${JSON.stringify(summary.line)}`);

    await cluster.stopAll();
    const tables = await cluster.tables();
    expect(tables.outcomes).toEqual({ completed: RUNS });
    expect(tables.pages).toBe(RUNS);
    expect(tables.pagesSentTwice).toBe(0);
    // Every call cut off is made again, once. A call answered just before the kill, with its answer
    // not yet journaled, is made again too, so there can be a few more.
    expect(tables.repeated.model).toBeGreaterThanOrEqual(inFlight.size);

    const rows = await cluster.journal();
    const outcomes = rootOutcomes(rows);
    expect(outcomes.size).toBe(RUNS);
    expect([...outcomes.values()].every((o) => o === 'completed')).toBe(true);
    expect(overlapProblems(rows)).toEqual([]);
    // A page that may have gone out is reported as interrupted, never sent again. With pages
    // written in a few ms, a kill rarely lands in one, so this is usually empty.
    for (const where of interruptedTools(rows)) expect(where).toMatch(/run-triage-/);
    // The victim's runs moved: their journals were written by it, then by another node.
    const writers = writersByStream(rows);
    const moved = [...runsOnVictim].filter((run) => {
      const list = writers.get(`run-triage-${run}`) ?? [];
      return list[0] === victimKey && list.length > 1;
    });
    expect(moved.length).toBeGreaterThan(0);
    for (const run of moved) {
      const list = writers.get(`run-triage-${run}`) ?? [];
      expect(list.slice(1).every((w) => addressOf(w) !== victim.address)).toBe(true);
    }
    expect(cluster.conflicts()).toEqual([]);
  }, 480_000);
});
