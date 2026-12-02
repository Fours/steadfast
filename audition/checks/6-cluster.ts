// Task 6: thirty runs started from node 0 and followed from node 1, while node 2 leaves with their
// log reads in flight. Every run finishes, for its starter and its follower, and every read was
// made once and finished: a graceful leave cuts nothing off. The two nodes left still run more.
import assert from 'node:assert/strict';
import type { Model, RunReport } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import { advanceUntil, fn, stepModel, whileAdvancing, type Check, type Solution } from './lib.ts';

type Deps = { model: Model; readLog(service: string): Promise<string[]> };
type IncidentCluster = {
  start(node: number, runId: string, input: string): Promise<RunReport>;
  follow(node: number, runId: string): Promise<RunReport>;
  leave(node: number): Promise<void>;
  advance(ms: number): Promise<void>;
  shutdown(): Promise<void>;
};
type StartCluster = (deps: Deps) => Promise<IncidentCluster>;

export const entry = 'cluster.ts';

const RUNS = 30;
const INPUT = 'Checkout is returning 502s.';

/** Rejects after `ms` of real time, for a call that should resolve on its own. */
function withinRealTime<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new assert.AssertionError({ message: `${what} didn't resolve within ${String(ms)} ms` }),
      );
    }, ms);
  });
  return Promise.race([promise, late]).finally(() => {
    clearTimeout(timer);
  });
}

export async function check(solution: Solution): Promise<void> {
  const startCluster = fn(solution, 'startCluster') as StartCluster;
  const model = stepModel([
    () => callTool('read_log', { service: 'checkout' }, { id: 'read-1' }),
    () => say('Payments is timing out. Roll back its last deploy.'),
  ]);
  // Each read is held until the check lets them all go, then answers at once.
  const reads: (() => void)[] = [];
  let released = false;
  const LINES = ['checkout: upstream payments timed out after 30000 ms'];
  const readLog = (): Promise<string[]> =>
    new Promise((resolve) => {
      reads.push(() => {
        resolve(LINES);
      });
      if (released) resolve(LINES);
    });

  const cluster = await withinRealTime(startCluster({ model, readLog }), 60_000, 'startCluster');
  try {
    const ids = Array.from({ length: RUNS }, (_, i) => `incident-${String(i + 1)}`);
    const started = ids.map((id) => cluster.start(0, id, INPUT));
    for (const p of started) p.catch(() => undefined);
    await advanceUntil(
      () => reads.length === RUNS,
      (ms) => cluster.advance(ms),
      `all ${String(RUNS)} runs reading their logs`,
    );
    const followed = ids.map((id) => cluster.follow(1, id));
    for (const p of followed) p.catch(() => undefined);

    const leaving = cluster.leave(2);
    leaving.catch(() => undefined);
    // The leave waits for the reads in flight on node 2.
    await cluster.advance(2_000);
    released = true;
    for (const read of reads) read();
    const [, ...reports] = await whileAdvancing(
      Promise.all([leaving, ...started, ...followed]),
      (ms) => cluster.advance(ms),
      'the leave and every run',
    );
    const outcomes = reports.map((r) => r.outcome);
    assert.deepEqual(
      outcomes.filter((o) => o !== 'completed'),
      [],
      'every run completes, for the node that started it and the node that followed it',
    );
    const results = model.requests.flatMap((r) =>
      r.transcript.flatMap((t) => (t.role === 'toolResults' ? t.results : [])),
    );
    const cut = results.filter((r) => !r.result.ok);
    assert.deepEqual(
      cut.map((r) => r.result),
      [],
      'a graceful leave cut a log read off: a run heard it was interrupted',
    );
    assert.equal(
      reads.length,
      RUNS,
      `a graceful leave cut a log read off, and it was made again: ${String(reads.length)} reads for ${String(RUNS)} runs`,
    );

    const after = await whileAdvancing(
      cluster.start(1, 'incident-after', INPUT),
      (ms) => cluster.advance(ms),
      'a run started after the leave',
    );
    assert.equal(after.outcome, 'completed', 'the two nodes left still run new runs');
  } catch (error) {
    // Stopped so the check ends, but quietly: the failure that matters is the one above.
    await withinRealTime(cluster.shutdown(), 60_000, 'shutdown').catch(() => undefined);
    throw error;
  }
  // The task names start, follow and leave as the calls that need time moved on, not shutdown,
  // which must stop the nodes by itself: on a manual scheduler, that means advancing it.
  await withinRealTime(
    cluster.shutdown(),
    10_000,
    'shutdown, which must stop every node without the caller moving time on,',
  );
}

export default { entry, check } satisfies Check;
