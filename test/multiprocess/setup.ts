import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { testPool } from './postgres.ts';

/**
 * Runs once before the multi-process tests: they need Postgres, and the processes they start run
 * examples/cluster/ against dist/. `npm run test:cluster` builds first.
 */
export default async function setup(): Promise<void> {
  const dist = resolve(import.meta.dirname, '../../dist/cluster/index.js');
  if (!existsSync(dist)) {
    throw new Error(
      'The multi-process tests run against dist/: npm run build, or npm run test:cluster',
    );
  }
  const pool = testPool({ max: 1 });
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    throw new Error(
      'test:cluster needs Postgres: docker compose -f docker-compose.test.yml up -d --wait, or ' +
        'set TROUPE_POSTGRES_URL',
      { cause: error },
    );
  } finally {
    await pool.end();
  }
}
