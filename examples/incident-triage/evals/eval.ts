// The incident-triage example's evals (milestone 4, T5, decision 0018): replays each case against
// its recording, with no model calls, rehearses each under faults from 200 seeds, and prints the
// report. `npm run example:eval` builds the package and runs this against dist/.
//
//   npm run example:eval                                 replay and rehearse every case
//   npm run example:eval -- --change round-metrics       query_metrics rounds its values first
//   npm run example:eval -- --plant retry-unsafe-tool    plant a bug the rehearsal must find
//   npm run example:eval -- --seeds 1000 --json out.json more seeds, and the results as JSON
//   npm run example:eval -- --case long-investigation    the long case without compaction and with
//   npm run example:eval -- --case long-investigation --live --json live.json
//                                                        the same, live on Claude (decision 0033)
//
// Exits 1 if anything missed: a case that left its recording, a failed score or seed, or an error.
// A live comparison needs Anthropic credentials and spends tokens. Its journals are kept in
// .steadfast/long-investigation.db, so running it again resumes it rather than paying twice.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createActorSystem, realScheduler, silentLogger } from '@kylewillett/troupe';
import { sqlitePersistence } from '@kylewillett/troupe/persistence/sqlite';
import type { Model } from '@kylewillett/steadfast';
import {
  evaluate,
  report,
  type EvalCase,
  type EvalResults,
  type Recording,
} from '@kylewillett/steadfast/evals';
import type { Plant } from '../../../src/internal/plants.ts';
import { CASES, type CaseName } from './cases.ts';
import { CHANGES, incidentCases, type Change } from './eval-cases.ts';
import {
  analystFacts,
  compareLong,
  LONG_CASE,
  LONG_RECORDINGS,
  LONG_VARIANTS,
  longCase,
  longReport,
  type AnalystFacts,
  type LongComparison,
  type LongScores,
  type LongVariant,
} from './long-case.ts';

// Planted bugs are never exported, so they're loaded from the build by path, which `npm run
// example:eval` makes first. Typed by their sources, so lint and typecheck don't need a build.
const dist = (path: string) => new URL(`../../../dist/${path}`, import.meta.url).href;

/** Plants a case's rehearsal can find. `ignore-deadline` needs a deadline that fires: `npm run rehearse`. */
const PLANTABLE: readonly Plant[] = [
  'retry-unsafe-tool',
  'key-per-attempt',
  'forget-response',
  'forget-approval',
];

/** The model a live comparison runs on, unless `--live-model` names another (open question 9). */
const LIVE_MODEL = 'claude-haiku-5-5';

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '200' },
    change: { type: 'string' },
    plant: { type: 'string' },
    json: { type: 'string' },
    case: { type: 'string' },
    live: { type: 'boolean', default: false },
    runs: { type: 'string', default: '3' },
    'live-model': { type: 'string', default: LIVE_MODEL },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const count = Number(values.seeds);
if (!Number.isInteger(count) || count < 1) fail('--seeds takes a number of seeds, from 1');
const change = values.change as Change | undefined;
if (change !== undefined && !CHANGES.includes(change)) {
  fail(`--change takes one of ${CHANGES.join(', ')}`);
}
const plant = values.plant as Plant | undefined;
if (plant !== undefined && !PLANTABLE.includes(plant)) {
  fail(`--plant takes one of ${PLANTABLE.join(', ')}`);
}
if (values.case !== undefined && values.case !== LONG_CASE) {
  fail(`--case takes ${LONG_CASE}, the one case compared without compaction and with`);
}
if (values.live && values.case === undefined) fail(`--live needs --case ${LONG_CASE}`);
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 10) fail('--runs takes a number from 1 to 10');

function load(name: string): Recording {
  const file = new URL(`./recordings/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8')) as Recording;
}

function writeJson(value: unknown): void {
  if (values.json !== undefined) writeFileSync(values.json, `${JSON.stringify(value, null, 2)}\n`);
}

/** Whether any case left its recording or didn't finish live, failed a score or a seed, or threw. */
function missed(results: EvalResults<Readonly<Record<string, number | boolean>>>): boolean {
  return results.cases.some(
    (c) =>
      (c.outcome.kind !== 'matched' && c.outcome.kind !== 'finished') ||
      Object.values(c.scores ?? {}).includes(false) ||
      (c.rehearsal?.failures.length ?? 0) > 0,
  );
}

/** The long case without compaction and with, replayed from its two recordings. */
async function compareReplayed(): Promise<LongComparison> {
  const recordings = Object.fromEntries(
    LONG_VARIANTS.map((v) => [v, load(LONG_RECORDINGS[v])]),
  ) as Record<LongVariant, Recording>;
  const run = (variant: LongVariant) =>
    evaluate([longCase({ variant, recording: recordings[variant] })], { mode: 'replay' });
  const analysts = (variant: LongVariant) => ({ [LONG_CASE]: analystFacts(recordings[variant]) });
  return {
    without: await run('uncompacted'),
    with: await run('compacted'),
    analysts: { uncompacted: analysts('uncompacted'), compacted: analysts('compacted') },
  };
}

/** The long case without compaction and with, `runs` times each, live on Claude. */
async function compareLive(model: Model): Promise<LongComparison> {
  mkdirSync('.steadfast', { recursive: true });
  const persistence = sqlitePersistence({ path: '.steadfast/long-investigation.db' });
  const scheduler = realScheduler();
  const system = createActorSystem({ name: 'long-eval', scheduler, logger: silentLogger });
  try {
    const names = Array.from({ length: runs }, (_, i) => `${LONG_CASE}-${String(i + 1)}`);
    const run = (variant: LongVariant) =>
      evaluate(
        names.map((name) => longCase({ variant, name })),
        {
          mode: 'live',
          id: variant === 'compacted' ? 'long-with' : 'long-without',
          system,
          scheduler,
          model,
          persistence,
          concurrency: runs,
        },
      );
    const without = await run('uncompacted');
    const withIt = await run('compacted');
    const analysts = (results: EvalResults<LongScores>) =>
      Object.fromEntries(
        results.cases.flatMap((c): [string, AnalystFacts][] =>
          c.recording === undefined ? [] : [[c.name, analystFacts(c.recording)]],
        ),
      );
    return {
      without,
      with: withIt,
      analysts: { uncompacted: analysts(without), compacted: analysts(withIt) },
    };
  } finally {
    await system.terminate();
  }
}

// The SDK finds its own credentials: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or a profile from
// `ant auth login`. With none, every call fails before it reaches the API, and each run would try
// it five times, so the eval refuses to start. A key the API rejects stops it at its first case.
async function claude(name: string): Promise<Model> {
  const { ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: token } = process.env;
  // `ant auth login` keeps its profiles here. The folder can be there and empty.
  const profiles = join(homedir(), '.config', 'anthropic');
  const profile = existsSync(profiles) && readdirSync(profiles).length > 0;
  if (!key && !token && !profile) {
    fail('--live needs Anthropic credentials: set ANTHROPIC_API_KEY, or run `ant auth login`');
  }
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const { anthropicModel } = await import('@kylewillett/steadfast/anthropic');
  // Cached, as 0031 assumes: the summarizing call's request begins with the call before it, so
  // the transcript it sends is read from the cache.
  return anthropicModel({ client: new Anthropic(), model: name, cache: true });
}

if (values.case !== undefined) {
  const model = values.live ? await claude(values['live-model']) : undefined;
  const results = model === undefined ? await compareReplayed() : await compareLive(model);
  const how =
    model === undefined
      ? 'Replayed from its two recordings, with no model calls'
      : `Run live on ${values['live-model']}, ${String(runs)} runs each`;
  process.stdout.write(longReport(results, how));
  if (model !== undefined) {
    process.stdout.write(`\n${report(results.without)}\n${report(results.with)}`);
  }
  writeJson({ ...results, comparison: compareLong(results) });
  process.exit(missed(results.without) || missed(results.with) ? 1 : 0);
}

const recordings = Object.fromEntries(CASES.map((n) => [n, load(n)])) as Record<
  CaseName,
  Recording
>;
// The long case replays and rehearses with the others, as the analyst compacting, so CI holds it.
const cases: EvalCase[] = [
  ...incidentCases({ recordings, ...(change === undefined ? {} : { change }) }),
  longCase({ variant: 'compacted', recording: load(LONG_RECORDINGS.compacted) }),
];
const options = { mode: 'replay', rehearse: { seeds: { from: 1, count } } } as const;

const results =
  plant === undefined
    ? await evaluate(cases, options)
    : await (
        (await import(dist('evals/evaluate.js'))) as typeof import('../../../src/evals/evaluate.ts')
      ).evaluateWith(cases, options, { plant });

process.stdout.write(report(results));
writeJson(results);
process.exit(missed(results) ? 1 : 0);
