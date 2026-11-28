import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The run view imports the package by name. Point it at src/, as its tsconfig's paths do, so
  // its tests never depend on a build.
  resolve: {
    alias: [
      {
        find: /^@kylewillett\/steadfast$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    // test/inspector/ holds the run view's tests. Its code has no coverage threshold: only src/
    // ships.
    include: ['test/**/*.test.ts'],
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
        'src/**/*.d.ts',
      ],
      thresholds: { lines: 90 },
    },
  },
});
