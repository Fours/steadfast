// Postgres for the multi-process tests and the numbers script: where it is, and fresh schemas.
import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** The database from docker-compose.test.yml. */
export const DEFAULT_POSTGRES_URL = 'postgres://steadfast:steadfast@localhost:5441/steadfast';

/**
 * `TROUPE_POSTGRES_URL`, or the compose database. In CI the variable is required, so a
 * misconfigured run fails instead of reaching some other database.
 */
export function postgresUrl(env: Readonly<Record<string, string | undefined>>): string {
  const url = env['TROUPE_POSTGRES_URL'];
  if (url !== undefined && url !== '') return url;
  const ci = env['CI'];
  if (ci !== undefined && ci !== '' && ci !== 'false') {
    throw new Error('TROUPE_POSTGRES_URL must be set when CI is set: test:cluster needs Postgres');
  }
  return DEFAULT_POSTGRES_URL;
}

/** A pool on the test database. The caller ends it. */
export function testPool(opts: pg.PoolConfig = {}): pg.Pool {
  return new pg.Pool({
    connectionString: postgresUrl(process.env),
    connectionTimeoutMillis: 5_000,
    ...opts,
  });
}

/** A schema name no other test uses. */
export function freshSchema(): string {
  return `steadfast_test_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
}
