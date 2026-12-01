// What failover costs, measured on real processes (milestone 5, T6, decision 0024). One cluster of
// three nodes from examples/cluster/, on TCP and the test Postgres, with the default timings and
// the model paced at one to four seconds a call. Each round, the dispatcher starts RUNS runs as
// fast as the cluster journals them, the round's node is killed with kill -9 once they've all
// started, and the round ends when every run has finished, with the node started again. Then:
//
//   failover     from the kill until each model call it cut off starts again on another node
//   resumed      how far apart the killed node's runs first made a call elsewhere, first to last
//   burst        the most model calls the other nodes started in one second after the kill
//   repeated     model calls made again, against the calls in flight at the kill
//   starts       runs one dispatcher starts a second
//
// After the last round it checks the journal: no run's incarnations overlap, and nothing logged a
// JournalConflictError.
//
//   npm run cluster:numbers -- --kills 20 --runs 1000 --out numbers.json
//
// It needs Postgres, as test:cluster does: docker compose -f docker-compose.test.yml up -d --wait.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { overlapProblems } from '../test/multiprocess/journal.ts';
import { TestCluster } from '../test/multiprocess/harness.ts';

const { values } = parseArgs({
  options: {
    kills: { type: 'string', default: '20' },
    runs: { type: 'string', default: '1000' },
    out: { type: 'string' },
  },
});
const KILLS = Number(values.kills);
const RUNS = Number(values.runs);

/** One kill's numbers. */
interface Round {
  readonly round: number;
  readonly victim: string;
  readonly runsOnVictim: number;
  readonly inFlight: number;
  readonly repeated: number;
  /** Until the first and the last call cut off started again, in ms. */
  readonly failoverFirstMs: number;
  readonly failoverLastMs: number;
  /** The victim's runs that carried on elsewhere. */
  readonly resumed: number;
  /** From the first of them to make a call elsewhere to the last, in ms. */
  readonly resumeSpreadMs: number;
  readonly burstPerSecond: number;
  readonly startsPerSecond: number;
}

const median = (xs: readonly number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

/** The most of `times` that fall in any window of `ms`. */
function peak(times: readonly number[], ms = 1_000): number {
  const sorted = [...times].sort((a, b) => a - b);
  let best = 0;
  let from = 0;
  for (let to = 0; to < sorted.length; to++) {
    while ((sorted[to] ?? 0) - (sorted[from] ?? 0) >= ms) from++;
    best = Math.max(best, to - from + 1);
  }
  return best;
}

const cluster = await TestCluster.start();
const rounds: Round[] = [];
let repeatedBefore = 0;
try {
  for (let round = 1; round <= KILLS; round++) {
    cluster.seen = [];
    const victim = cluster.nodes[(round - 1) % cluster.nodes.length];
    if (victim === undefined) throw new Error('no nodes');
    await cluster.dispatch({
      RUNS: String(RUNS),
      FIRST_RUN: String((round - 1) * RUNS + 1),
      APPROVE_MS: '1000',
      EXIT_WHEN_DONE: '1',
    });
    const started = await cluster.waitFor('every run started', (s) => s.line.ev === 'allStarted', {
      timeoutMs: 180_000,
      since: 0,
    });

    const killed = cluster.seen.length;
    const runsOnVictim = cluster.runsOn(victim, killed);
    const inFlight = cluster.modelCallsInFlight(victim, killed);
    const killedAt = performance.now();
    await victim.kill();

    const back = new Map<string, number>();
    await cluster.until(
      'the calls cut off made again elsewhere',
      () => {
        for (const { line, at, from } of cluster.lines('call', killed)) {
          const key = String(line['key']);
          if (from !== victim.name && inFlight.has(key) && !back.has(key))
            back.set(key, at - killedAt);
        }
        return back.size === inFlight.size;
      },
      60_000,
    );
    await cluster.waitFor('the round to finish', (s) => s.line.ev === 'summary', {
      timeoutMs: 300_000,
      since: killed,
    });
    await cluster.dispatcher.exited();

    // When each of the victim's runs first made a call elsewhere, and every call the others started.
    const resumed = new Map<string, number>();
    const others: number[] = [];
    for (const { line, at, from } of cluster.lines('call', killed)) {
      if (from === victim.name || line['kind'] !== 'model') continue;
      others.push(at);
      const run = String(line['run']);
      if (runsOnVictim.has(run) && !resumed.has(run)) resumed.set(run, at);
    }
    const resumedAt = [...resumed.values()];
    const span = Math.max(...resumedAt) - Math.min(...resumedAt);
    const kill = others.filter((at) => at >= killedAt && at <= killedAt + 30_000);
    const tables = await cluster.tables();
    const times = [...back.values()];
    const result: Round = {
      round,
      victim: victim.name,
      runsOnVictim: runsOnVictim.size,
      inFlight: inFlight.size,
      repeated: tables.repeated.model - repeatedBefore,
      failoverFirstMs: Math.round(Math.min(...times)),
      failoverLastMs: Math.round(Math.max(...times)),
      resumed: resumed.size,
      resumeSpreadMs: Math.round(span),
      burstPerSecond: peak(kill),
      startsPerSecond: Number(started.line['perSecond']),
    };
    repeatedBefore = tables.repeated.model;
    rounds.push(result);
    console.log(JSON.stringify(result));
    if (tables.pagesSentTwice !== 0)
      throw new Error(`round ${String(round)}: a page went out twice`);

    await cluster.restart(victim);
    // Let the restarted node take its shards back before the next round, so each kill starts from
    // a cluster in balance: once it holds some, and no shard has moved for five seconds.
    const restartedAt = performance.now();
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      const moves = [...cluster.lines('shardAcquired'), ...cluster.lines('shardReleased')];
      const mine = moves.some((s) => s.line['node'] === victim.key);
      const last = Math.max(restartedAt, ...moves.map((s) => s.at));
      if (mine && performance.now() - last >= 5_000) break;
      if (performance.now() - restartedAt > 90_000)
        throw new Error(`${victim.name} took no shards`);
    }
  }

  await cluster.stopAll();
  const rows = await cluster.journal();
  const overlaps = overlapProblems(rows);
  const tables = await cluster.tables();
  const conflicts = cluster.conflicts().length;
  const summary = {
    node: process.version,
    kills: KILLS,
    runsPerRound: RUNS,
    failoverLastMs: {
      median: median(rounds.map((r) => r.failoverLastMs)),
      worst: Math.max(...rounds.map((r) => r.failoverLastMs)),
    },
    failoverFirstMs: { median: median(rounds.map((r) => r.failoverFirstMs)) },
    resumed: rounds.reduce((a, r) => a + r.resumed, 0),
    resumeSpreadMs: {
      median: median(rounds.map((r) => r.resumeSpreadMs)),
      worst: Math.max(...rounds.map((r) => r.resumeSpreadMs)),
    },
    burstPerSecond: {
      median: median(rounds.map((r) => r.burstPerSecond)),
      worst: Math.max(...rounds.map((r) => r.burstPerSecond)),
    },
    inFlight: rounds.reduce((a, r) => a + r.inFlight, 0),
    repeated: rounds.reduce((a, r) => a + r.repeated, 0),
    startsPerSecond: { median: median(rounds.map((r) => r.startsPerSecond)) },
    outcomes: tables.outcomes,
    pagesSentTwice: tables.pagesSentTwice,
    overlaps: overlaps.length,
    conflicts,
    rounds,
  };
  console.log(JSON.stringify({ ...summary, rounds: undefined }, null, 2));
  if (values.out !== undefined) writeFileSync(values.out, `${JSON.stringify(summary, null, 2)}\n`);
  if (overlaps.length > 0 || conflicts > 0) {
    console.error(overlaps.slice(0, 20).join('\n'));
    process.exitCode = 1;
  }
} finally {
  await cluster.close();
}
