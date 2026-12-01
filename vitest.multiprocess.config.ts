import { defineConfig } from 'vitest/config';

// npm run test:cluster: real processes from examples/cluster/, against dist/, on TCP and Postgres
// (milestone 5, T6). One file at a time, so one cluster's processes don't slow another's failover.
export default defineConfig({
  test: {
    include: ['test/multiprocess/**/*.test.ts'],
    globalSetup: ['test/multiprocess/setup.ts'],
    fileParallelism: false,
    // Each test prints what the kill or the leave cost, which CI's log should keep.
    reporters: ['verbose'],
  },
});
