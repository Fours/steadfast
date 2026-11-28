import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { describe, expect, it } from 'vitest';
import { lowestVersion } from '../../scripts/lowest-troupe.ts';
import { root } from '../helpers/exports.js';

describe('lowestVersion', () => {
  it.each([
    ['^1.0.0', '1.0.0'],
    ['~1.2.3', '1.2.3'],
    ['>=0.3.2 <0.5.0', '0.3.2'],
    ['1.4.0', '1.4.0'],
    ['^1.0.0 || >=0.3.2 <0.5.0', '0.3.2'],
    ['>=0.10.0 <1.0.0 || ^0.9.1', '0.9.1'],
  ])('reads %s as %s', (range, lowest) => {
    expect(lowestVersion(range)).toBe(lowest);
  });

  it.each(['*', '1.x', '<2.0.0', 'latest', '^1.0'])('refuses %s', (range) => {
    expect(() => lowestVersion(range)).toThrow(/can't read a floor/);
  });

  it("prints the floor of package.json's Troupe range, as CI runs it", () => {
    const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
      peerDependencies: Record<string, string>;
    };
    const out = execFileSync(process.execPath, ['scripts/lowest-troupe.ts'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(out.trim()).toBe(lowestVersion(pkg.peerDependencies['@kylewillett/troupe'] ?? ''));
  });
});
