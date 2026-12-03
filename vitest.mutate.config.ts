import process from 'node:process';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import base from './vitest.config.ts';

// Stryker's Vitest runner runs one target's tests, with the main config's aliases and none of its
// coverage settings (decision 0029). scripts/mutate.ts picks a target's test files and passes them
// in STEADFAST_MUTATE_TESTS, which Stryker's worker processes inherit, so the list of targets lives
// in one place.
const tests = process.env['STEADFAST_MUTATE_TESTS'];
if (tests === undefined) {
  throw new Error('vitest.mutate.config.ts is run by scripts/mutate.ts (npm run mutate).');
}
const order = tests.split(',');

const rank = (spec: TestSpecification): number => {
  const i = order.findIndex((file) => spec.moduleId.endsWith(`/${file}`));
  return i === -1 ? order.length : i;
};

/**
 * Runs the files in the order the target lists them, fastest first. Stryker stops a mutant's run
 * at its first failing test, so a mutant the edge tests kill never waits on a planted bug's hunt.
 * Vitest's own order puts the slowest files first, which is the opposite of what's wanted here.
 */
class InListedOrder extends BaseSequencer {
  override sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return Promise.resolve([...files].sort((a, b) => rank(a) - rank(b)));
  }
}

export default defineConfig({
  ...(base.resolve === undefined ? {} : { resolve: base.resolve }),
  test: { include: order, sequence: { sequencer: InListedOrder } },
});
