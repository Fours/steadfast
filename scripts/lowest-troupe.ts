// Prints the lowest Troupe version package.json's peer range allows, for CI's `troupe-lowest` job,
// which tests on it, so the range's floor is a version something checked (decision 0014).
//
// Usage: node scripts/lowest-troupe.ts
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const VERSION = /^\d+\.\d+\.\d+$/;

/** Compares two `x.y.z` versions, as `sort` wants. */
function compare(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    const d = (x?.[i] ?? 0) - (y?.[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The lowest version `range` allows: the smallest floor of its `||` alternatives. Each alternative
 * must start with its floor, as `^1.2.3`, `~1.2.3`, `>=1.2.3` or `1.2.3`, which covers every range
 * this package writes.
 * @throws Error for a range it can't read, rather than guessing.
 */
export function lowestVersion(range: string): string {
  const floors = range.split('||').map((alternative) => {
    const first = alternative.trim().split(/\s+/)[0] ?? '';
    const version = first.replace(/^(?:\^|~|>=)/, '');
    if (!VERSION.test(version)) throw new Error(`can't read a floor from "${alternative.trim()}"`);
    return version;
  });
  return floors.sort(compare)[0] ?? '';
}

function main(): void {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
    peerDependencies: Record<string, string>;
  };
  const range = pkg.peerDependencies['@kylewillett/troupe'];
  if (range === undefined) {
    console.error('package.json has no peer dependency on @kylewillett/troupe');
    process.exit(1);
  }
  console.log(lowestVersion(range));
}

// Run only as a script, so tests can import lowestVersion without side effects.
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
