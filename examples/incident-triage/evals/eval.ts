// The incident-triage example's evals (milestone 4, T5, decision 0018): replays each case against
// its recording, with no model calls, rehearses each under faults from 200 seeds, and prints the
// report. `npm run example:eval` builds the package and runs this against dist/.
//
//   npm run example:eval                                 replay and rehearse every case
//   npm run example:eval -- --change round-metrics       query_metrics rounds its values first
//   npm run example:eval -- --plant retry-unsafe-tool    plant a bug the rehearsal must find
//   npm run example:eval -- --seeds 1000 --json out.json more seeds, and the results as JSON
//
// Exits 1 if anything missed: a case that left its recording, a failed score or seed, or an error.

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { evaluate, report, type Recording } from '@kylewillett/steadfast/evals';
import type { Plant } from '../../../src/internal/plants.ts';
import { CASES, type CaseName } from './cases.ts';
import { CHANGES, incidentCases, type Change } from './eval-cases.ts';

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

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '200' },
    change: { type: 'string' },
    plant: { type: 'string' },
    json: { type: 'string' },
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

function load(name: CaseName): Recording {
  const file = new URL(`./recordings/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8')) as Recording;
}

const recordings = Object.fromEntries(CASES.map((n) => [n, load(n)])) as Record<
  CaseName,
  Recording
>;
const cases = incidentCases({ recordings, ...(change === undefined ? {} : { change }) });
const options = { mode: 'replay', rehearse: { seeds: { from: 1, count } } } as const;

const results =
  plant === undefined
    ? await evaluate(cases, options)
    : await (
        (await import(dist('evals/evaluate.js'))) as typeof import('../../../src/evals/evaluate.ts')
      ).evaluateWith(cases, options, { plant });

process.stdout.write(report(results));
if (values.json !== undefined) writeFileSync(values.json, `${JSON.stringify(results, null, 2)}\n`);
const missed = results.cases.some(
  (c) =>
    c.outcome.kind !== 'matched' ||
    Object.values(c.scores ?? {}).includes(false) ||
    (c.rehearsal?.failures.length ?? 0) > 0,
);
process.exit(missed ? 1 : 0);
