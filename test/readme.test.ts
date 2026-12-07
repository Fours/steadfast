// Milestone 1's T7 and milestone 2's T8: the README's examples type-check. Each `ts` block is compiled as its own module, against
// src/ through tsconfig.json's paths, so the README can't drift from the API. A block may use the
// few helpers the prelude declares, which stand for the reader's own code.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { actor } from '@kylewillett/troupe';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { agent, startRun, tool } from '../src/index.ts';
import { callTool, say, scriptedModel } from '../src/testkit/index.ts';

const ROOT = join(import.meta.dirname, '..');

/** What the README's blocks lean on without defining: the reader's own code. */
const PRELUDE = `
declare function tailLog(
  service: string,
  lines: number,
  options: { signal: AbortSignal },
): Promise<string[]>;
declare const pager: {
  reachable(): Promise<boolean>;
  page(
    team: string,
    summary: string,
    options: { idempotencyKey: string; signal: AbortSignal },
  ): Promise<{ pageId: string }>;
};
declare const readLog: import('@kylewillett/steadfast').Tool;
declare const queryMetrics: import('@kylewillett/steadfast').Tool;
declare const pageOncall: import('@kylewillett/steadfast').Tool;
declare const triage: import('@kylewillett/steadfast').Agent;
declare const model: import('@kylewillett/steadfast').Model;
declare const persistence: import('@kylewillett/troupe/persistence').Persistence;
declare const system: import('@kylewillett/troupe').ActorSystem;
`;

/** The README's TypeScript blocks, in order. */
function blocks(markdown: string): string[] {
  return [...markdown.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');
}

function compile(sources: ReadonlyMap<string, string>): readonly ts.Diagnostic[] {
  const config = ts.readConfigFile(join(ROOT, 'tsconfig.json'), (p) => ts.sys.readFile(p));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  // A README block shows how to call something, so it often leaves a result unused.
  const options = { ...parsed.options, noUnusedLocals: false, noUnusedParameters: false };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (file) => sources.get(file) ?? readFile(file);
  host.fileExists = (file) => sources.has(file) || fileExists(file);
  host.getSourceFile = (file, language, ...rest) => {
    const text = sources.get(file);
    return text === undefined
      ? getSourceFile(file, language, ...rest)
      : ts.createSourceFile(file, text, language, true);
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  return ts.getPreEmitDiagnostics(program);
}

function format(diagnostics: readonly ts.Diagnostic[]): string[] {
  return diagnostics.map((d) => {
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (d.file === undefined || d.start === undefined) return message;
    const { line } = d.file.getLineAndCharacterOfPosition(d.start);
    return `${d.file.fileName.slice(ROOT.length + 1)}:${String(line + 1)}: ${message}`;
  });
}

describe('the README', () => {
  const found = blocks(readFileSync(join(ROOT, 'README.md'), 'utf8'));

  it('has its examples', () => {
    expect(found.length).toBeGreaterThanOrEqual(11);
  });

  it('type-checks every TypeScript example', () => {
    const sources = new Map<string, string>([[join(ROOT, 'readme-prelude.d.ts'), PRELUDE]]);
    // Each block is a module of its own, beside package.json, so it's ESM with top-level await.
    found.forEach((code, i) => {
      sources.set(join(ROOT, `readme-block-${String(i + 1)}.ts`), `${code}\nexport {};\n`);
    });
    expect(format(compile(sources))).toEqual([]);
  }, 30_000);

  it('fails a block that misuses the API', () => {
    const sources = new Map<string, string>([
      [join(ROOT, 'readme-prelude.d.ts'), PRELUDE],
      [
        join(ROOT, 'readme-block-bad.ts'),
        "import { readRun } from '@kylewillett/steadfast';\nawait readRun(triage, 'x', { upto: 5 });\nexport {};\n",
      ],
    ]);
    expect(format(compile(sources)).join('\n')).toContain('upto');
  }, 30_000);
});

/** Where the package's entry points are in src/, for code that runs on src/ as a reader's would. */
const ENTRIES: Readonly<Record<string, string>> = {
  '@kylewillett/steadfast': 'src/index.ts',
  '@kylewillett/steadfast/testkit': 'src/testkit/index.ts',
  '@kylewillett/steadfast/evals': 'src/evals/index.ts',
  '@kylewillett/steadfast/cluster': 'src/cluster/index.ts',
};

/** `code` with the package's imports pointed at src/. */
function onSource(code: string, from: string): string {
  return code.replace(/from '(@kylewillett\/steadfast[^']*)'/g, (_whole, name: string) => {
    const path = ENTRIES[name];
    if (path === undefined) throw new Error(`${from} imports ${name}, which has no source here`);
    return `from '${join(ROOT, path)}'`;
  });
}

/** The README's first ts block under `## heading`, as the smoke test takes it. */
function firstBlockUnder(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start === -1) throw new Error(`The README has no "## ${heading}"`);
  const block = blocks(markdown.slice(start))[0];
  if (block === undefined) throw new Error(`No ts block under "## ${heading}"`);
  return block;
}

// Milestone 7, T5: the quick starts run as written, on src/, and print what the README says. The
// smoke test runs them again on the packed package, in Docker.
describe("the README's quick starts", () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  // Inside node_modules, so Troupe resolves as it would in a user's project, and ignored by git.
  const dir = join(ROOT, 'node_modules', '.cache', 'steadfast-readme');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Runs the block under `heading`, and returns what it printed. */
  async function run(heading: string, file: string): Promise<string[]> {
    const path = join(dir, file);
    writeFileSync(path, `${onSource(firstBlockUnder(readme, heading), 'README.md')}\nexport {};\n`);
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(' '));
    });
    try {
      await import(path);
    } finally {
      log.mockRestore();
    }
    return printed;
  }

  it('runs "Quick start", which prints the run\'s report', async () => {
    expect(await run('Quick start', 'quick-start.ts')).toEqual([
      'completed Payments is timing out. Roll back its last deploy.',
    ]);
  }, 30_000);

  it('runs "Long runs", which compacts twice, crashes in the second, and finishes', async () => {
    expect(await run('Long runs', 'long-runs.ts')).toEqual([
      'completed: 100 pages read, 2 compactions',
    ]);
  }, 30_000);
});

// Milestone 6, T7: llms.txt, the guide for agents (decision 0030), as written. Its ts blocks, in
// order, are one program, which typechecks against the package's names and runs on src/, with
// assertions of its own.
describe('llms.txt', () => {
  const text = readFileSync(join(ROOT, 'llms.txt'), 'utf8');
  const code = [...text.matchAll(/^```ts\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '').join('\n');
  // Inside node_modules, so Troupe resolves as it would in a user's project, and ignored by git.
  const dir = join(ROOT, 'node_modules', '.cache', 'steadfast-llms');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'llms.ts');
  writeFileSync(file, `${onSource(code, 'llms.txt')}\nexport {};\n`);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // An agent's tools cut a long read to a preview (0030: every round one run's `cat README.md`
  // overflowed), so the guide stays well under the 30,000 characters Claude Code shows whole.
  it('is short enough to read in one go, and names README sections that exist', () => {
    expect(text.length).toBeLessThan(25_000);
    const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
    for (const heading of [
      'Approvals',
      'Evals on replay',
      'Runs across nodes',
      'Testing agents',
      'Long runs',
    ]) {
      expect(text).toContain(`"${heading}"`);
      expect(readme).toContain(`\n## ${heading}\n`);
    }
  });

  it('typechecks, with the editor config’s strict options', () => {
    const sources = new Map([[join(ROOT, 'llms-guide.ts'), `${code}\nexport {};\n`]]);
    expect(format(compile(sources))).toEqual([]);
  }, 30_000);

  it('runs, and its assertions hold', async () => {
    await expect(import(file)).resolves.toBeDefined();
  }, 30_000);

  // Milestone 7's stretch goal: Audition's round three (0030) had every agent's first test of a
  // 500-page run throw from one `settle`. The guide's `until`, as written, finishes such a run, and
  // still fails on an actor that's really stuck.
  describe('its `until`', () => {
    const source = /^async function until[\s\S]*?^}$/m.exec(code)?.[0];
    const js = ts.transpileModule(source ?? '', {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    // As a module of its own, beside the guide's program, with the kit it drives passed in.
    const untilFile = join(dir, 'until.mjs');
    writeFileSync(untilFile, `export function untilOn(kit) {\n${js}\nreturn until;\n}\n`);
    type Until = <T>(promise: Promise<T>) => Promise<T>;
    const untilOn = async (kit: TestKit): Promise<Until> =>
      ((await import(untilFile)) as { untilOn(kit: TestKit): Until }).untilOn(kit);
    const pages = (kit: TestKit, steps: number) => {
      const readPage = tool({
        name: 'read_page',
        description: 'Reads a page.',
        input: { type: 'object', properties: { page: { type: 'integer' } } },
        idempotent: true,
        run: () => Promise.resolve('Nothing here.'),
      });
      const model = scriptedModel([
        ...Array.from({ length: steps }, (_, i) => callTool('read_page', { page: i + 1 })),
        say('Read them all.'),
      ]);
      const reader = agent({
        name: 'reader',
        model,
        system: 'You read.',
        tools: [readPage],
        budget: { maxSteps: steps + 1 },
        persistence: inMemoryPersistence({ clock: () => kit.scheduler.now() }),
        clock: () => kit.scheduler.now(),
      });
      return startRun(kit.system, reader, 'long-1', { input: 'Read every page.' });
    };

    it('is in the guide', () => {
      expect(source).toBeDefined();
    });

    it('finishes a run of 600 steps, which one settle does not', async () => {
      const once = createTestKit();
      pages(once, 600);
      await expect(once.settle()).rejects.toMatchObject({ name: 'SettleTimeoutError' });
      await once.shutdown();

      const kit = createTestKit();
      const report = await (await untilOn(kit))(pages(kit, 600).done);
      expect(report.outcome).toBe('completed');
      expect(report.usage).toBeDefined();
      await kit.shutdown();
    }, 30_000);

    it('fails on an actor that never finishes its message', async () => {
      const kit = createTestKit();
      const stuck = kit.system.spawn(
        actor<string, null>({ initial: null, receive: () => new Promise<never>(() => undefined) }),
        'stuck',
      );
      stuck.tell('go');
      const never = new Promise<never>(() => undefined);
      await expect((await untilOn(kit))(never)).rejects.toMatchObject({
        name: 'SettleTimeoutError',
      });
    }, 60_000);
  });
});
