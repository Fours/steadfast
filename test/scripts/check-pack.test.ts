import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { packProblems, type Pkg } from '../../scripts/check-pack.ts';
import { root } from '../helpers/exports.js';

const PKG: Pkg = {
  exports: {
    '.': { types: './dist/index.d.ts', import: './dist/index.js' },
    './openai': { types: './dist/openai/index.d.ts', import: './dist/openai/index.js' },
  },
  peerDependencies: { '@kylewillett/troupe': '^1.0.0', '@anthropic-ai/sdk': '^1', openai: '^7' },
  peerDependenciesMeta: { '@anthropic-ai/sdk': { optional: true }, openai: { optional: true } },
};
const FILES = [
  'README.md',
  'llms.txt',
  'LICENSE',
  'CHANGELOG.md',
  'package.json',
  'dist/index.js',
  'dist/index.d.ts',
  'dist/openai/index.js',
  'dist/openai/index.d.ts',
  'dist/run/actor.js',
];

describe('packProblems', () => {
  it('accepts dist/, the top-level files and the three peers', () => {
    expect(packProblems(PKG, FILES)).toEqual([]);
  });

  it.each([
    ['a source map', 'dist/index.js.map'],
    ['a declaration map', 'dist/index.d.ts.map'],
    ['source', 'src/index.ts'],
    ['a test', 'test/agent.test.ts'],
    ['a file at the top', '.env'],
    ['something else in dist/', 'dist/notes.md'],
  ])('refuses %s', (_, file) => {
    expect(packProblems(PKG, [...FILES, file])).toEqual([`ships a file it shouldn't: ${file}`]);
  });

  it('requires every file exports names, and the top-level files', () => {
    const without = (name: string) => FILES.filter((f) => f !== name);
    expect(packProblems(PKG, without('dist/openai/index.d.ts'))).toEqual([
      "doesn't ship dist/openai/index.d.ts",
    ]);
    expect(packProblems(PKG, without('LICENSE'))).toEqual(["doesn't ship LICENSE"]);
  });

  it.each([
    ['dependencies', { dependencies: { zod: '^4' } }],
    ['optionalDependencies', { optionalDependencies: { zod: '^4' } }],
    ['bundleDependencies', { bundleDependencies: ['zod'] }],
    ['bundledDependencies', { bundledDependencies: true }],
  ])('refuses %s', (field, extra) => {
    expect(packProblems({ ...PKG, ...extra }, FILES)).toEqual([`has ${field}`]);
  });

  it('refuses any other peer, and SDKs that are required', () => {
    expect(
      packProblems({ ...PKG, peerDependencies: { ...PKG.peerDependencies, react: '^19' } }, FILES),
    ).toEqual(["has a peer dependency it shouldn't: react"]);
    expect(
      packProblems({ ...PKG, peerDependenciesMeta: { openai: { optional: true } } }, FILES),
    ).toEqual(["@anthropic-ai/sdk isn't an optional peer"]);
    expect(
      packProblems(
        {
          ...PKG,
          peerDependenciesMeta: {
            ...PKG.peerDependenciesMeta,
            '@kylewillett/troupe': { optional: true },
          },
        },
        FILES,
      ),
    ).toEqual(['@kylewillett/troupe is an optional peer']);
  });

  it('requires Troupe as a peer', () => {
    const sdks = { '@anthropic-ai/sdk': '^1', openai: '^7' };
    expect(packProblems({ ...PKG, peerDependencies: sdks }, FILES)).toEqual([
      "doesn't name @kylewillett/troupe as a peer",
    ]);
  });

  it('passes on package.json as it is, given the files its exports name', () => {
    const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as Pkg;
    const files = [
      'README.md',
      'llms.txt',
      'LICENSE',
      'CHANGELOG.md',
      'package.json',
      ...Object.values(pkg.exports).flatMap((t) => [t.types, t.import].map((p) => p.slice(2))),
    ];
    expect(packProblems(pkg, files)).toEqual([]);
  });
});
