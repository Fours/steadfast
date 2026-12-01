// Rehearses the incident-triage example's recorded cases, and hunts its planted bugs, on as many
// seeds as you like (milestone 4, T4, decision 0017). CI runs 200 seeds a case and 500 a bug in
// `npm test`. This runs more on demand, against dist/: `npm run rehearse` builds first.
//
//   npm run rehearse                                every case on seeds 1..200
//   npm run rehearse -- --seeds 10000 --from 1      more seeds
//   npm run rehearse -- --case 4211-approved        one case
//   npm run rehearse -- --plant retry-unsafe-tool   hunt one planted bug (or --plant all)
//   npm run rehearse -- --case 4211-approved --replay '<line>'   replay one run's line
//   npm run rehearse -- --nodes 3                   every case on three nodes, 30 runs a seed
//   npm run rehearse -- --nodes 3 --runs 100 --plant all   the cluster's planted bugs (T5, 0023)
//
// Exits 1 if a case fails a seed, or a planted bug isn't found by its invariant.

import { parseArgs } from 'node:util';
import { rehearse, replay, type Scenario } from '@kylewillett/troupe/rehearsal';
import {
  caseAgents,
  CASES,
  recordCase,
  type CaseName,
} from '../examples/incident-triage/evals/cases.ts';
import { readFileSync } from 'node:fs';
import {
  CLUSTER_INVARIANTS,
  INVARIANTS,
  rehearseRun,
  type Recording,
} from '@kylewillett/steadfast/evals';
import type { Plant } from '../src/internal/plants.ts';

// Planted bugs are never exported, so they're loaded from the build by path, which `npm run
// rehearse` makes first. Typed by their sources, so lint and typecheck don't need a build.
const dist = (path: string) => new URL(`../dist/${path}`, import.meta.url).href;
const { rehearseRunWith } = (await import(
  dist('evals/rehearse-run.js')
)) as typeof import('../src/evals/rehearse-run.ts');
const { CLUSTER_PLANTS, PLANTS } = (await import(
  dist('internal/plants.js')
)) as typeof import('../src/internal/plants.ts');

const { values } = parseArgs({
  options: {
    seeds: { type: 'string', default: '200' },
    from: { type: 'string', default: '1' },
    case: { type: 'string' },
    plant: { type: 'string' },
    replay: { type: 'string' },
    nodes: { type: 'string', default: '1' },
    runs: { type: 'string' },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const count = Number(values.seeds);
const from = Number(values.from);
if (!Number.isInteger(count) || count < 1) fail('--seeds takes a number of seeds, from 1');
if (!Number.isInteger(from) || from < 1) fail('--from takes a seed, from 1');
const nodes = Number(values.nodes);
if (!Number.isInteger(nodes) || nodes < 1) fail('--nodes takes a number of nodes, from 1');
const runs = values.runs === undefined ? undefined : Number(values.runs);
if (runs !== undefined && (nodes === 1 || !Number.isInteger(runs) || runs < 1)) {
  fail('--runs takes a number of runs, from 1, with --nodes 2 or more');
}
/** The cluster's options, which one node leaves out. */
const cluster = nodes === 1 ? {} : { nodes, ...(runs === undefined ? {} : { runs }) };
const planted: Readonly<Record<string, string>> = nodes === 1 ? PLANTS : CLUSTER_PLANTS;
const checked: readonly string[] =
  nodes === 1 ? INVARIANTS : [...INVARIANTS, ...CLUSTER_INVARIANTS];
const names: readonly CaseName[] = values.case === undefined ? CASES : [values.case as CaseName];
for (const name of names)
  if (!CASES.includes(name)) fail(`--case takes one of ${CASES.join(', ')}`);
const plants: readonly Plant[] =
  values.plant === undefined
    ? []
    : values.plant === 'all'
      ? (Object.keys(planted) as Plant[])
      : [values.plant as Plant];
for (const p of plants)
  if (!(p in planted)) fail(`--plant takes all, or one of ${Object.keys(planted).join(', ')}`);

/** A planted bug's hunt has its case: a deadline that fires, for `ignore-deadline`. */
const DEADLINE_MS = 120_000;

function load(name: CaseName): Recording {
  const file = new URL(
    `../examples/incident-triage/evals/recordings/${name}.json`,
    import.meta.url,
  );
  return JSON.parse(readFileSync(file, 'utf8')) as Recording;
}

async function scenarioFor(plant?: Plant): Promise<Scenario> {
  if (plant === 'ignore-deadline') {
    const recording = await recordCase('4211-timed-out', { deadlineMs: DEADLINE_MS });
    return rehearseRunWith(
      { recording, agents: caseAgents({ deadlineMs: DEADLINE_MS }) },
      { plant },
    );
  }
  const recording = load(names[0] ?? '4211-approved');
  const agents = caseAgents();
  return plant === undefined
    ? rehearseRun({ recording, agents, ...cluster })
    : rehearseRunWith({ recording, agents, ...cluster }, { plant });
}

let failed = false;

if (values.replay !== undefined) {
  const s = await scenarioFor(plants[0]);
  const result = await replay(s, values.replay);
  console.log(result.message);
  process.exit(result.reproduced ? 0 : 1);
}

if (plants.length === 0) {
  for (const name of names) {
    const started = performance.now();
    const s = rehearseRun({ recording: load(name), agents: caseAgents(), ...cluster });
    // A cluster's runs are checked more often, since its many nodes have more to differ on.
    const determinismEvery = nodes === 1 ? 100 : 10;
    const report = await rehearse(s, { seeds: { from, count }, determinismEvery });
    const ms = Math.round(performance.now() - started);
    console.log(
      `${name}: ${String(report.seeds)} seeds in ${String(ms)} ms, ${String(report.failures.length)} failures, ` +
        `${String(report.expected)} ended as expected, ${String(report.nondeterministic.length)} not deterministic`,
    );
    for (const f of report.failures) {
      console.log(`  seed ${String(f.seed)} fails ${f.invariant}: ${f.shrunk.violation.message}`);
      console.log(
        `  shrunk to ${String(f.shrunk.plan.length)} faults: ${JSON.stringify(f.shrunk.plan)}`,
      );
      console.log(`  replay: ${f.replay}`);
    }
    if (report.failures.length > 0 || report.nondeterministic.length > 0) failed = true;
  }
}

for (const plant of plants) {
  const invariant = planted[plant] ?? '';
  const report = await rehearse(await scenarioFor(plant), {
    seeds: { from, count },
    ignore: checked.filter((i) => i !== invariant),
    maxFailures: 1,
  });
  const [f] = report.failures;
  if (f === undefined) {
    console.log(`${plant}: not found by ${invariant} in ${String(count)} seeds`);
    failed = true;
    continue;
  }
  console.log(`${plant}: seed ${String(f.seed)} fails ${invariant}: ${f.shrunk.violation.message}`);
  console.log(
    `  shrunk from ${String(f.plan.length)} faults to ${String(f.shrunk.plan.length)}: ${JSON.stringify(f.shrunk.plan)}`,
  );
  console.log(`  replay: ${f.replay}`);
}

console.log(failed ? 'failures' : '0 failures');
process.exit(failed ? 1 : 0);
