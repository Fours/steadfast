// Checks what `npm pack` would publish: dist/'s JavaScript and declarations, the README, the
// guide for agents (llms.txt), the licence, the changelog and package.json, and nothing else. Every file `exports` names must be
// there, so a new entry point can't be forgotten. The only peers are Troupe and the two provider
// SDKs, which are optional, and there are no dependencies of any other kind (decisions 0004 and
// 0014). Run after `npm run build`, from a clean dist/: tsc never deletes what an older build left.
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const TOP_LEVEL = new Set(['README.md', 'llms.txt', 'LICENSE', 'CHANGELOG.md', 'package.json']);

// tsc's output only. Source maps would point at src/, which doesn't ship, so the build makes none.
const DIST_FILE = /^dist\/.+\.(?:js|d\.ts)$/;

/** Troupe is required. The SDKs are for one adapter each, so they're optional (decision 0004). */
const PEERS: Readonly<Record<string, 'required' | 'optional'>> = {
  '@kylewillett/troupe': 'required',
  '@anthropic-ai/sdk': 'optional',
  openai: 'optional',
};

/** The parts of package.json the checks read. */
export interface Pkg {
  readonly exports: Readonly<Record<string, { readonly types: string; readonly import: string }>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { readonly optional?: boolean }>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly bundleDependencies?: readonly string[] | boolean;
  readonly bundledDependencies?: readonly string[] | boolean;
}

/** Everything wrong with publishing `files` from `pkg`. Empty when nothing is. */
export function packProblems(pkg: Pkg, files: readonly string[]): string[] {
  const required = [
    ...Object.values(pkg.exports).flatMap((target) => [target.types, target.import]),
    ...TOP_LEVEL,
  ].map((path) => path.replace(/^\.\//, ''));
  const problems = [
    ...files
      .filter((path) => !TOP_LEVEL.has(path) && !DIST_FILE.test(path))
      .map((path) => `ships a file it shouldn't: ${path}`),
    ...required.filter((path) => !files.includes(path)).map((path) => `doesn't ship ${path}`),
  ];
  for (const field of [
    'dependencies',
    'optionalDependencies',
    'bundleDependencies',
    'bundledDependencies',
  ] as const) {
    const value = pkg[field];
    const count =
      typeof value === 'boolean'
        ? Number(value)
        : Array.isArray(value)
          ? value.length
          : Object.keys(value ?? {}).length;
    if (count > 0) problems.push(`has ${field}`);
  }
  const peers = pkg.peerDependencies ?? {};
  for (const name of Object.keys(peers)) {
    const want = PEERS[name];
    const optional = pkg.peerDependenciesMeta?.[name]?.optional === true;
    if (want === undefined) problems.push(`has a peer dependency it shouldn't: ${name}`);
    else if (want === 'optional' && !optional) problems.push(`${name} isn't an optional peer`);
    else if (want === 'required' && optional) problems.push(`${name} is an optional peer`);
  }
  for (const name of Object.keys(PEERS)) {
    if (!(name in peers)) problems.push(`doesn't name ${name} as a peer`);
  }
  return problems;
}

function main(): void {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Pkg;
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    encoding: 'utf8',
  });
  const [pack] = JSON.parse(output) as { files: { path: string }[] }[];
  const files = (pack?.files ?? []).map((file) => file.path);
  const problems = packProblems(pkg, files);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`check-pack: ${problem}`);
    process.exit(1);
  }
  console.log(`check-pack: ${String(files.length)} files, all expected`);
}

// Run only as a script, so tests can import packProblems without side effects.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
