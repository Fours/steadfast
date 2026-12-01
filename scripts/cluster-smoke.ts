// The cluster demo, checked end to end in Docker (milestone 5, T6). It builds and starts
// docker-compose.cluster.yml with fewer runs than the demo, waits for node-2 to be working on runs,
// kills it with SIGKILL, and checks that each of its runs carries on from another node within
// FAILOVER_DEADLINE_MS. Then it starts node-2 again and checks runs move back to it, stops node-3
// gracefully, and waits for the dispatcher's summary: every run completed, no page sent twice. It
// removes the cluster at the end, pass or fail.
//
//   node scripts/cluster-smoke.ts
//
// It reads the story the narrator tells (examples/cluster/story.ts) and prints it as it goes.
import { spawn, spawnSync } from 'node:child_process';
import console from 'node:console';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { parseComposeLine } from '../examples/cluster/compose.ts';
import { Story } from '../examples/cluster/story.ts';

const FILE = 'docker-compose.cluster.yml';
const RUNS = 1_200;
/** Started over 40 s, so the kill, the restart and the leave all land while runs are working. */
const START_RATE = 30;
const SETTLE_DEADLINE_MS = 120_000;
/** The README promises about ten seconds with the default leases. */
const FAILOVER_DEADLINE_MS = 30_000;
const RETURN_DEADLINE_MS = 60_000;
const FINISH_DEADLINE_MS = 240_000;
const ENV = { ...process.env, RUNS: String(RUNS), START_RATE: String(START_RATE) };

function compose(...args: string[]): void {
  const result = spawnSync('docker', ['compose', '-f', FILE, ...args], {
    stdio: 'inherit',
    env: ENV,
  });
  if (result.status !== 0) throw new Error(`docker compose ${args.join(' ')} failed`);
}

const story = new Story();
/** The newest timestamp read, on Docker's clock, which every deadline here is measured on. */
let now = 0;
let check: (() => void) | undefined;

function follow(): () => void {
  const child = spawn('docker', ['compose', '-f', FILE, 'logs', '-f', '-t', '--no-color'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: ENV,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (raw) => {
    const line = parseComposeLine(raw);
    if (line === undefined) return;
    now = Math.max(now, line.at);
    for (const sentence of story.read(line.service, line.text, line.at)) console.log(sentence);
    check?.();
  });
  return () => child.kill();
}

/** Resolves once `done` holds, checked after every line, or rejects after `ms` of wall time. */
function until(what: string, ms: number, done: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      check = undefined;
      reject(new Error(`timed out after ${String(ms)} ms waiting for ${what}`));
    }, ms);
    check = () => {
      if (!done()) return;
      check = undefined;
      clearTimeout(timer);
      resolve();
    };
    check();
  });
}

function workingOn(node: string): string[] {
  return [...story.runs.entries()].filter(([, s]) => s.node === node).map(([run]) => run);
}

function failIfProblems(): void {
  if (story.problems.length > 0) throw new Error(story.problems.join('\n'));
}

async function main(): Promise<void> {
  compose('up', '-d', '--build', '--wait');
  const stop = follow();
  try {
    await until(
      'node-2 to be working on runs',
      SETTLE_DEADLINE_MS,
      () => workingOn('node-2').length >= 50,
    );
    const victims = new Set(workingOn('node-2'));
    console.log(`\nsmoke: killing node-2, which is working on ${String(victims.size)} runs\n`);
    const killedAt = now;
    compose('kill', 'node-2');

    await until("node-2's runs to carry on elsewhere", FAILOVER_DEADLINE_MS, () =>
      [...victims].every((run) => story.runs.get(run)?.node !== 'node-2'),
    );
    failIfProblems();
    const back = story.moves.filter((m) => m.from === 'node-2' && victims.has(m.run));
    const slowest = Math.max(...back.map((m) => m.at - killedAt));
    console.log(
      `\nsmoke: every run of node-2's was back within ${String(slowest)} ms of the kill\n`,
    );

    const restartedAt = now;
    compose('start', 'node-2');
    await until('a run to move back to node-2', RETURN_DEADLINE_MS, () =>
      story.moves.some((m) => m.to === 'node-2' && m.at > restartedAt),
    );
    failIfProblems();
    console.log('\nsmoke: runs move back to node-2. Stopping node-3 gracefully.\n');

    compose('stop', 'node-3');
    await until('every run to finish', FINISH_DEADLINE_MS, () => story.summary !== undefined);
    failIfProblems();
    const summary = story.summary;
    if (summary === undefined) throw new Error('no summary');
    if (summary.outcomes['completed'] !== RUNS) {
      throw new Error(
        `expected ${String(RUNS)} completed, got ${JSON.stringify(summary.outcomes)}`,
      );
    }
    if (summary.pagesSentTwice !== 0) throw new Error('a page went out twice');
    console.log(`\nsmoke: ${String(RUNS)} runs completed, no page sent twice. Passed.`);
  } finally {
    check = undefined;
    stop();
  }
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  console.error(`\nsmoke: FAILED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  compose('down', '-v');
}
process.exit(failed ? 1 : 0);
