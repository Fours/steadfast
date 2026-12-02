// The API report (decision 0026): every entry point has one, and the check fails when the build's
// declarations change shape, but not when only a comment does.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkReports, extractorConfig, lineDiff, REPORT_FOLDER } from '../scripts/api.ts';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { root } from './helpers/exports.js';

const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
  exports: Record<string, { types: string }>;
};

describe('the API report’s entry points', () => {
  it('are package.json’s exports, in its order, with the same declarations', () => {
    expect(ENTRY_POINTS.map((e) => e.subpath)).toEqual(Object.keys(pkg.exports));
    for (const entry of ENTRY_POINTS) {
      expect(`./${entry.types}`, entry.subpath).toBe(pkg.exports[entry.subpath]?.types);
    }
  });

  it('each have a config API Extractor accepts, and a committed report', () => {
    // API Extractor wants each entry point's declarations to exist, so a stand-in for each, in a
    // folder of this test's: nothing here waits on, or races, the build in dist/.
    const temp = mkdtempSync(join(tmpdir(), 'steadfast-api-config-'));
    try {
      for (const entry of ENTRY_POINTS) {
        const types = join(temp, entry.types);
        mkdirSync(dirname(types), { recursive: true });
        writeFileSync(types, 'export {};\n');
      }
      for (const entry of ENTRY_POINTS) {
        const config = extractorConfig(entry, join(temp, 'dist'), temp);
        expect(config.mainEntryPointFilePath, entry.specifier).toBe(join(temp, entry.types));
        expect(existsSync(join(REPORT_FOLDER, entry.report)), entry.report).toBe(true);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('lineDiff', () => {
  it('lists the lines removed and added, in order', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual(['- b', '+ B', '+ d']);
    expect(lineDiff('same', 'same')).toEqual([]);
  });
});

// The package, built on its own into a folder of this test's, so nothing races the build that
// other tests run in dist/. The folder links to the repo's node_modules/, so the declarations'
// imports of Troupe resolve, as they do from dist/. It can't be inside node_modules/ itself, since
// API Extractor takes whatever is there for another package's. Each case edits the declarations as a change to src/
// would, and checks them against the committed reports of the main entry point and /testkit.
// Each check runs API Extractor on both, which can take several seconds on CI's runners under
// coverage, past Vitest's default of 5.
describe('checking the reports', { timeout: 30_000 }, () => {
  const entries = ENTRY_POINTS.filter((e) => e.subpath === '.' || e.subpath === './testkit');
  let dir = '';
  let dist = '';
  const originals = new Map<string, string>();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'steadfast-api-'));
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
    dist = join(dir, 'dist');
    execFileSync(
      process.execPath,
      [
        `${root}node_modules/typescript/bin/tsc`,
        '-p',
        `${root}tsconfig.build.json`,
        '--outDir',
        dist,
      ],
      { cwd: root, stdio: 'pipe' },
    );
    for (const file of ['index.d.ts', 'read-run.d.ts', 'run/types.d.ts']) {
      originals.set(file, readFileSync(join(dist, file), 'utf8'));
    }
  }, 60_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The check's problems after replacing `from` with `to` in one of the built files. */
  function checkWith(file: string, from: string, to: string): string[] {
    const original = originals.get(file) ?? '';
    expect(original.split(from).length - 1, `${from} once in ${file}`).toBe(1);
    writeFileSync(join(dist, file), original.replace(from, to));
    try {
      return checkReports(dist, REPORT_FOLDER, entries);
    } finally {
      writeFileSync(join(dist, file), original);
    }
  }

  it('passes on the build as it is', () => {
    expect(checkReports(dist, REPORT_FOLDER, entries)).toEqual([]);
  });

  it('fails when an optional field becomes required', () => {
    const problems = checkWith(
      'run/types.d.ts',
      'readonly maxTokens?: number;\n    /** How many more levels',
      'readonly maxTokens: number;\n    /** How many more levels',
    );
    expect(problems).toContain('docs/api/steadfast.api.md differs from the build:');
    expect(problems).toContain('-     readonly maxTokens?: number;');
    expect(problems).toContain('+     readonly maxTokens: number;');
  });

  it('fails when a parameter’s type changes', () => {
    const problems = checkWith(
      'read-run.d.ts',
      'readRun(agent: Agent, runId: string,',
      'readRun(agent: Agent, runId: string | number,',
    );
    expect(problems).toContain(
      '+ export function readRun(agent: Agent, runId: string | number, options?: ReadRunOptions): Promise<RunTimeline>;',
    );
  });

  it('fails when an export is removed', () => {
    const problems = checkWith(
      'index.d.ts',
      "export { delegate, type DelegateOptions } from './delegate.js';",
      "export { type DelegateOptions } from './delegate.js';",
    );
    expect(problems.some((line) => line.startsWith('- export function delegate'))).toBe(true);
  });

  it('shows, in another entry point’s report, the shape of a type no entry point exports', () => {
    // /testkit's API names ModelRequest, which only the main entry exports. Unexported, it's in
    // /testkit's "Not exported" section in full, so a change to it still changes a report.
    const problems = checkWith('index.d.ts', 'type ModelRequest, ', '');
    expect(problems).toContain('docs/api/testkit.api.md differs from the build:');
    expect(problems).toContain('- // ModelRequest: exported by @kylewillett/steadfast');
    expect(problems).toContain('+ interface ModelRequest {');
  });

  it('passes when only a TSDoc comment’s wording changes', () => {
    const problems = checkWith(
      'run/types.d.ts',
      "Tokens for the whole tree under this run. The run's budget is the smaller of this and its own.",
      "The whole tree's tokens. The run's budget is this or its own, whichever is smaller.",
    );
    expect(problems).toEqual([]);
  });
});
