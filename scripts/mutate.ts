// Mutation testing (decision 0029, after Troupe's 0047): Stryker, with its Vitest runner, on the
// code the rest of the tests trust. Two targets, each with only the tests that check it: the run's
// fold, and the invariants that make a passing seed mean something. Not run in CI on every push;
// the Mutation workflow runs it on demand.
//
// Usage:
//   node scripts/mutate.ts                       both targets
//   node scripts/mutate.ts --target fold         one of them: fold or invariants
//   node scripts/mutate.ts --incremental         reuse mutation/<target>/incremental.json, which
//                                                retests only what changed since the last run
//   node scripts/mutate.ts --record              also writes the scores to docs/decisions/data/
//
// Reports go to mutation/ (ignored): an HTML and a JSON report per target.
import console from 'node:console';
import { globSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** One thing mutation testing covers: the files it mutates, and the tests that must notice. */
export interface Target {
  readonly name: string;
  readonly mutate: readonly string[];
  readonly tests: readonly string[];
  /**
   * The lowest score the target may have: its recorded score, rounded down, so the run fails when
   * a change weakens the tests (0029).
   */
  readonly floor: number;
}

const glob = (pattern: string): string[] => globSync(pattern, { cwd: ROOT });

/**
 * The files of `globs`, with `first` ahead of the rest. A target's tests run in this order, and
 * Stryker stops at a mutant's first failing test, so the quick tests that kill most mutants go
 * first, and the slow ones only run for a mutant they haven't killed.
 */
function inOrder(first: readonly string[], globs: readonly string[]): string[] {
  const rest = globs.flatMap(glob).filter((file) => !first.includes(file));
  return [...first, ...[...new Set(rest)].sort()];
}

/** The targets, in the order `npm run mutate` runs them. */
export const TARGETS: readonly Target[] = [
  {
    name: 'fold',
    // A run is its fold over its journal, and these derive from it: what the budget allows, what
    // an approval needs, what a model call is asked, and when the run compacts (decision 0031).
    mutate: [
      'src/run/state.ts',
      'src/run/budget.ts',
      'src/run/approvals.ts',
      'src/run/request.ts',
      'src/run/compaction.ts',
    ],
    // Every test that runs a run on the testkit, reads one, or resumes one from a journal. Not the
    // evals' rehearsals, which reach the fold too, but would turn seconds into minutes.
    tests: inOrder(
      ['test/run/fold-edges.test.ts', 'test/run/state.test.ts'],
      [
        'test/run/*.test.ts',
        'test/steps/*.test.ts',
        'test/testkit/*.test.ts',
        'test/agent.test.ts',
        'test/delegate.test.ts',
        'test/journals.test.ts',
        'test/json.test.ts',
        'test/model.test.ts',
        'test/read-run.test.ts',
        'test/start-run.test.ts',
        'test/tool.test.ts',
      ],
    ),
    floor: 97,
  },
  {
    name: 'invariants',
    // The invariants, and the readings of a history the cluster's invariants trust.
    mutate: ['src/evals/invariants.ts', 'src/evals/cluster-invariants.ts', 'src/evals/history.ts'],
    // Each invariant at its edges on histories built by hand, then on edited rehearsals, then each
    // planted bug's hunt replayed and the recorded cases on three nodes, which take seconds each.
    tests: inOrder(
      [
        'test/evals/invariants-edges.test.ts',
        'test/evals/cluster-invariants-edges.test.ts',
        'test/evals/invariants.test.ts',
        'test/evals/cluster-invariants.test.ts',
        'test/evals/plants.test.ts',
      ],
      [
        'test/evals/*invariants*.test.ts',
        'test/evals/*plant*.test.ts',
        'test/evals/cluster-4211-*.test.ts',
      ],
    ),
    floor: 97,
  },
];

/** What scoring needs from one of Stryker's mutant results. */
export interface MutantOutcome {
  readonly fileName: string;
  readonly status: string;
  readonly mutatorName: string;
  readonly replacement?: string | undefined;
  readonly location: { readonly start: { readonly line: number; readonly column: number } };
}

/** One file's counts and score. */
export interface FileScore {
  readonly file: string;
  readonly killed: number;
  readonly timeout: number;
  readonly survived: number;
  readonly noCoverage: number;
  /** Mutants that didn't compile, which the TypeScript checker caught before any test ran. */
  readonly compileError: number;
  readonly runtimeError: number;
  readonly ignored: number;
  /** Detected over valid, as Stryker counts it, in percent to two places. */
  readonly score: number;
}

/** A mutant no test noticed. */
export interface Survivor {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly mutator: string;
  readonly replacement: string;
}

const COUNTED = {
  Killed: 'killed',
  Timeout: 'timeout',
  Survived: 'survived',
  NoCoverage: 'noCoverage',
  CompileError: 'compileError',
  RuntimeError: 'runtimeError',
  Ignored: 'ignored',
} as const satisfies Record<string, keyof Omit<FileScore, 'file' | 'score'>>;

type Counts = Record<(typeof COUNTED)[keyof typeof COUNTED], number>;

/**
 * Stryker's score: mutants detected, killed or timed out, over the mutants that could have been,
 * which leaves out those that didn't compile, errored or were ignored. A file with no valid
 * mutants scores 100.
 */
export function score(counts: Omit<FileScore, 'file' | 'score'>): number {
  const detected = counts.killed + counts.timeout;
  const valid = detected + counts.survived + counts.noCoverage;
  return valid === 0 ? 100 : Math.floor((detected / valid) * 10_000) / 100;
}

/** Each file's score, sorted by file, with paths relative to `root`. */
export function scoreFiles(results: readonly MutantOutcome[], root: string): FileScore[] {
  const byFile = new Map<string, Counts>();
  for (const result of results) {
    const file = relative(root, result.fileName);
    const key = COUNTED[result.status as keyof typeof COUNTED] as keyof Counts | undefined;
    if (key === undefined) throw new Error(`Unknown mutant status: ${result.status}`);
    const counts = byFile.get(file) ?? {
      killed: 0,
      timeout: 0,
      survived: 0,
      noCoverage: 0,
      compileError: 0,
      runtimeError: 0,
      ignored: 0,
    };
    counts[key] += 1;
    byFile.set(file, counts);
  }
  return [...byFile]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, counts]) => ({ file, ...counts, score: score(counts) }));
}

/** The mutants that survived or had no test reach them, in file and position order. */
export function survivors(results: readonly MutantOutcome[], root: string): Survivor[] {
  return results
    .filter((result) => result.status === 'Survived' || result.status === 'NoCoverage')
    .map((result) => ({
      file: relative(root, result.fileName),
      line: result.location.start.line,
      column: result.location.start.column,
      mutator: result.mutatorName,
      replacement: (result.replacement ?? '').replace(/\s+/g, ' ').slice(0, 120),
    }))
    .sort((a, b) =>
      a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line || a.column - b.column,
    );
}

/** The whole target's score, from its files' counts. */
export function total(files: readonly FileScore[]): number {
  const sum = (key: keyof Counts): number => files.reduce((n, file) => n + file[key], 0);
  return score({
    killed: sum('killed'),
    timeout: sum('timeout'),
    survived: sum('survived'),
    noCoverage: sum('noCoverage'),
    compileError: sum('compileError'),
    runtimeError: sum('runtimeError'),
    ignored: sum('ignored'),
  });
}

/** The table `npm run mutate` prints: a row per file, and the target's total. */
export function table(target: string, files: readonly FileScore[]): string {
  const header = ['file', 'killed', 'timeout', 'survived', 'no cov', 'compile', 'score'];
  const rows = files.map((file) => [
    file.file,
    String(file.killed),
    String(file.timeout),
    String(file.survived),
    String(file.noCoverage),
    String(file.compileError),
    file.score.toFixed(2),
  ]);
  rows.push([`${target}, all files`, '', '', '', '', '', total(files).toFixed(2)]);
  const widths = header.map((_, i) =>
    Math.max(...[header, ...rows].map((row) => row[i]?.length ?? 0)),
  );
  const line = (row: readonly string[]): string =>
    row
      .map((cell, i) => (i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0)))
      .join('  ');
  return [line(header), ...rows.map(line)].join('\n');
}

interface TargetRun {
  readonly target: Target;
  readonly files: FileScore[];
  readonly survivors: Survivor[];
  readonly seconds: number;
}

async function run(target: Target, incremental: boolean): Promise<TargetRun> {
  const reports = join('mutation', target.name);
  // Read by vitest.mutate.config.ts, in Stryker's sandbox and its worker processes.
  process.env['STEADFAST_MUTATE_TESTS'] = target.tests.join(',');
  const started = performance.now();
  // Loaded here, so the test of the scoring above doesn't load Stryker.
  const { Stryker } = await import('@stryker-mutator/core');
  const stryker = new Stryker({
    testRunner: 'vitest',
    vitest: { configFile: 'vitest.mutate.config.ts', related: false },
    checkers: ['typescript'],
    tsconfigFile: 'tsconfig.build.json',
    typescriptChecker: { prioritizePerformanceOverAccuracy: true },
    coverageAnalysis: 'perTest',
    // A mutant times out after three times its tests' own time, not Stryker's 1.5. The planted
    // bugs' hunts slow down when many runners share the machine, and at 1.5 Troupe's equivalent
    // mutants timed out, so they were counted as killed and the score moved from run to run.
    timeoutFactor: 3,
    // A mutant in module-level code needs every test run again, since that code runs once, as a
    // file loads. Running them costs little on targets this size (0029).
    ignoreStatic: false,
    mutate: [...target.mutate],
    incremental,
    incrementalFile: join(reports, 'incremental.json'),
    reporters: ['progress', 'clear-text', 'html', 'json'],
    clearTextReporter: { reportScoreTable: false, reportMutants: true, logTests: false },
    htmlReporter: { fileName: join(reports, 'index.html') },
    jsonReporter: { fileName: join(reports, 'mutation.json') },
    // scripts/mutate.ts holds the floor, so it can name the target that fell below it.
    thresholds: { high: 90, low: 80, break: null },
    // One sandbox folder per target, so two targets can run at once.
    tempDirName: join('.stryker-tmp', target.name),
    // The sandbox needs src/ and the tests, not builds and earlier reports.
    ignorePatterns: [
      'dist',
      'coverage',
      'demo/dist',
      'mutation',
      'test-results',
      'playwright-report',
      'audition/runs',
      '.steadfast',
    ],
  });
  const results = await stryker.runMutationTest();
  return {
    target,
    files: scoreFiles(results, ROOT),
    survivors: survivors(results, ROOT),
    seconds: Math.round((performance.now() - started) / 1000),
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      incremental: { type: 'boolean', default: false },
      record: { type: 'boolean', default: false },
    },
  });
  const targets = TARGETS.filter(
    (target) => values.target === undefined || target.name === values.target,
  );
  if (targets.length === 0) {
    throw new Error(`No target ${String(values.target)}: ${TARGETS.map((t) => t.name).join(', ')}`);
  }
  const runs: TargetRun[] = [];
  for (const target of targets) runs.push(await run(target, values.incremental));

  console.log('');
  for (const { target, files, seconds } of runs) {
    console.log(table(target.name, files));
    console.log(`(${String(seconds)} s)\n`);
  }
  if (values.record) {
    // The local date, as the records are dated.
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map((n) => String(n).padStart(2, '0'))
      .join('-');
    const file = join(ROOT, 'docs/decisions/data', `0029-mutation-${date}.json`);
    const recorded = runs.map(({ target, files, survivors, seconds }) => ({
      target: target.name,
      score: total(files),
      seconds,
      files,
      survivors,
    }));
    writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);
    console.log(`Recorded ${relative(ROOT, file)}`);
  }
  const low = runs.filter(({ target, files }) => total(files) < target.floor);
  for (const { target, files } of low) {
    console.error(
      `${target.name} scored ${total(files).toFixed(2)}, below its floor of ${String(target.floor)}.`,
    );
  }
  if (low.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
