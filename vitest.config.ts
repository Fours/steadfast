import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The run view, the demo and the incident import the package by name. Point it at src/, as
  // their tsconfigs' paths do, so their tests never depend on a build.
  resolve: {
    alias: [
      {
        find: /^@kylewillett\/steadfast\/testkit$/,
        replacement: fileURLToPath(new URL('./src/testkit/index.ts', import.meta.url)),
      },
      {
        find: /^@kylewillett\/steadfast\/evals$/,
        replacement: fileURLToPath(new URL('./src/evals/index.ts', import.meta.url)),
      },
      {
        find: /^@kylewillett\/steadfast\/cluster$/,
        replacement: fileURLToPath(new URL('./src/cluster/index.ts', import.meta.url)),
      },
      {
        find: /^@kylewillett\/steadfast$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    // test/inspector/ holds the run view's tests, test/demo/ the demo's, and test/incident/ the
    // incident's that the example and the demo share. Their code has no coverage threshold: only
    // src/ ships.
    include: ['test/**/*.test.ts'],
    // Real processes on Postgres: npm run test:cluster, with vitest.multiprocess.config.ts.
    exclude: ['test/multiprocess/**', 'node_modules/**'],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Entry points only re-export, so they have no lines worth measuring.
      exclude: [
        'src/index.ts',
        'src/testkit/index.ts',
        'src/anthropic/index.ts',
        'src/openai/index.ts',
        'src/evals/index.ts',
        'src/cluster/index.ts',
        'src/**/*.d.ts',
      ],
      thresholds: { lines: 90 },
    },
  },
});
