// The dispatcher: it hosts no runs, and opens RUNS incident runs, incident-1 and on, through the
// cluster's handle, from whichever node each lands on. An on-call bot approves each page, and the
// tally is the outcomes projection on RUN_TAG, so it counts every run from the journal, durably,
// without asking a run anything. Once every run has finished, it sums up what the tables say:
// where the runs were, what kills cost in calls made again, and whether any page went out twice.
//
// Started again, it starts the same runs again, which only follows those that have started:
// starting is idempotent (decision 0020).
//
//   CLUSTER_SECRET=s NODE_PORT=2560 SEEDS=127.0.0.1:2552 RUNS=100 node examples/cluster/dispatcher.ts
import { projection } from '@kylewillett/troupe/persistence';
import { RUN_TAG, type RunEvent, type RunProgress } from '@kylewillett/steadfast';
import { INPUT, TRIAGE_AGENT } from '../incident-triage/incident/agents.ts';
import { dispatcherEnv, runIdOf } from './env.ts';
import { describeError, emit } from './log.ts';
import { startNode, stopOnSignals } from './start.ts';
import { outcomesOf, recordOutcome, runsByNode, summarize } from './tables.ts';

/** How often the dispatcher says how far the runs have got, in ms. */
const TALLY_EVERY_MS = 5_000;
/** With START_RATE 0, how many runs may be starting at once: started, not yet journaled. */
const STARTING_AT_ONCE = 200;
/** Who approves the pages, for the journal. */
const BOT = 'on-call-bot';

const env = dispatcherEnv(process.env);
const node = await startNode(env, { host: false });
stopOnSignals(node.stop);

// The tally: every root run's outcome, from the journal, at least once, into the outcomes table.
const ROOT_STREAM = `run-${TRIAGE_AGENT}-`;
node.system.spawn(
  projection({
    name: 'tally',
    persistence: node.persistence,
    tag: RUN_TAG,
    pollMs: 500,
    handle: async (stored) => {
      const event = stored.event as RunEvent;
      const id = stored.persistenceId;
      if (event.type !== 'runFinished' || !id.startsWith(ROOT_STREAM) || id.includes('/')) return;
      await recordOutcome(node.pool, env.schema, id.slice(ROOT_STREAM.length), event.outcome);
    },
  }),
  'tally',
);

const ids = Array.from({ length: env.runs }, (_, i) => runIdOf(env.firstRun + i));
const started = new Set<string>();
const finished = new Map<string, string>();
const decided = new Set<string>();
let allStartedAt: number | undefined;
let wake: (() => void) | undefined;

/** The bot approves a page a little after it's asked, as a person on call would. */
function approve(runId: string, callId: string): void {
  const key = `${runId}:${callId}`;
  if (decided.has(key)) return;
  decided.add(key);
  setTimeout(() => {
    node.runs.decide({ runId, callId, approved: true, by: BOT }).then(
      (reply) => {
        emit({ ev: 'decided', run: runId, callId, reply });
      },
      (error: unknown) => {
        emit({
          ev: 'log',
          level: 'warn',
          msg: 'decide failed',
          run: runId,
          error: describeError(error),
        });
      },
    );
  }, env.approveMs);
}

function onProgress(root: string, progress: RunProgress): void {
  if (progress.type !== 'journaled') return;
  const { event } = progress;
  if (event.type === 'approvalRequested') approve(event.runId, event.callId);
  if (event.type === 'runStarted' && progress.runId === root && !started.has(root)) {
    started.add(root);
    emit({ ev: 'started', run: root });
    if (started.size === ids.length) {
      allStartedAt = performance.now();
      const ms = allStartedAt - firstStartAt;
      emit({
        ev: 'allStarted',
        runs: ids.length,
        ms: Math.round(ms),
        perSecond: Math.round((ids.length / Math.max(ms, 1)) * 1000),
      });
    }
    wake?.();
  }
}

function start(runId: string): void {
  const handle = node.runs.start(runId, {
    input: INPUT,
    onProgress: (p) => {
      onProgress(runId, p);
    },
  });
  handle.done.then(
    (report) => {
      finished.set(runId, report.outcome);
      emit({ ev: 'finished', run: runId, outcome: report.outcome });
    },
    (error: unknown) => {
      emit({
        ev: 'log',
        level: 'error',
        msg: 'run not followed',
        run: runId,
        error: describeError(error),
      });
    },
  );
}

function tally(): void {
  const outcomes: Record<string, number> = {};
  for (const outcome of finished.values()) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  emit({
    ev: 'tally',
    runs: ids.length,
    started: started.size,
    finished: finished.size,
    outcomes,
  });
}

const tallies = setInterval(tally, TALLY_EVERY_MS);
emit({ ev: 'dispatching', runs: ids.length, startRate: env.startRate });
const firstStartAt = performance.now();
if (env.startRate === 0) {
  // As fast as the cluster journals them, with a window, so a slow start doesn't pile up asks.
  for (const [i, runId] of ids.entries()) {
    while (i - started.size >= STARTING_AT_ONCE) {
      await new Promise<void>((resolve) => (wake = resolve));
    }
    start(runId);
  }
} else {
  const gap = 1000 / env.startRate;
  for (const [i, runId] of ids.entries()) {
    const due = firstStartAt + i * gap;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    start(runId);
  }
}

// Once every run has reported, and the projection has caught up with their outcomes, the tables
// sum it up.
for (;;) {
  if (
    finished.size === ids.length &&
    (await outcomesOf(node.pool, env.schema, ids)) === ids.length
  ) {
    clearInterval(tallies);
    tally();
    const summary = await summarize(node.pool, env.schema);
    emit({ ev: 'summary', ...summary, byNode: await runsByNode(node.pool, env.schema) });
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 1_000));
}

if (env.exitWhenDone) {
  await node.stop();
  process.exit(0);
}
