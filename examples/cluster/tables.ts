// The example's own tables, beside Troupe's journal and shard leases in the same schema. They're
// what the outside world would see, written by the nodes as it happens, so they hold whatever a
// kill cuts off:
//
//   calls     every model call and tool call as it starts: a call a failover makes again is a
//             second row with the same key
//   pages     the pager, keyed by idempotency key: a page sent twice is a count of two
//   outcomes  every root run's outcome, written by the dispatcher's projection on RUN_TAG
import type pg from 'pg';

/** One call as it starts. */
export interface Call {
  /** `<runId>:model:<step>` for a model call, the idempotency key for a tool call. */
  readonly key: string;
  readonly kind: 'model' | 'tool';
  /** The root run's id: a sub-run's id up to its first `/`. */
  readonly root: string;
  /** The node's incarnation, `<address>#<uid>`. */
  readonly node: string;
}

/** Creates the tables, safe on every start, from every process at once. */
export async function setupTables(pool: pg.Pool, schema: string): Promise<void> {
  // Concurrent CREATE ... IF NOT EXISTS can race on the catalog, so the processes take turns.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('steadfast-example-tables'))");
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.calls (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      key TEXT NOT NULL,
      kind TEXT NOT NULL,
      root TEXT NOT NULL,
      node TEXT NOT NULL,
      at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    )`);
    await client.query(`CREATE INDEX IF NOT EXISTS calls_key ON ${schema}.calls (key)`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.pages (
      idempotency_key TEXT PRIMARY KEY,
      team TEXT NOT NULL,
      count INTEGER NOT NULL,
      node TEXT NOT NULL
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS ${schema}.outcomes (
      run_id TEXT PRIMARY KEY,
      outcome TEXT NOT NULL
    )`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Records a call as it starts. */
export async function recordCall(pool: pg.Pool, schema: string, call: Call): Promise<void> {
  await pool.query(`INSERT INTO ${schema}.calls (key, kind, root, node) VALUES ($1, $2, $3, $4)`, [
    call.key,
    call.kind,
    call.root,
    call.node,
  ]);
}

/** Sends a page: a new row, or one more on the row of a page already sent with the same key. */
export async function sendPage(
  pool: pg.Pool,
  schema: string,
  page: { readonly idempotencyKey: string; readonly team: string; readonly node: string },
): Promise<void> {
  await pool.query(
    `INSERT INTO ${schema}.pages (idempotency_key, team, count, node) VALUES ($1, $2, 1, $3)
     ON CONFLICT (idempotency_key) DO UPDATE SET count = pages.count + 1, node = EXCLUDED.node`,
    [page.idempotencyKey, page.team, page.node],
  );
}

/** Records a root run's outcome. At least once, as a projection is, so it's an upsert. */
export async function recordOutcome(
  pool: pg.Pool,
  schema: string,
  runId: string,
  outcome: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO ${schema}.outcomes (run_id, outcome) VALUES ($1, $2)
     ON CONFLICT (run_id) DO UPDATE SET outcome = EXCLUDED.outcome`,
    [runId, outcome],
  );
}

/** How many of `runIds` have an outcome in the table. */
export async function outcomesOf(
  pool: pg.Pool,
  schema: string,
  runIds: readonly string[],
): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM ${schema}.outcomes WHERE run_id = ANY($1)`,
    [runIds],
  );
  return Number(rows[0]?.n ?? 0);
}

/** What the tables say, summed up. */
export interface TableSummary {
  /** Root runs finished, by outcome. */
  readonly outcomes: Readonly<Record<string, number>>;
  /** Pages with a count above one. Never any, unless something is wrong. */
  readonly pagesSentTwice: number;
  readonly pages: number;
  /** Calls started, by kind. */
  readonly calls: { readonly model: number; readonly tool: number };
  /** Calls started more than once with the same key: what kills cost. */
  readonly repeated: { readonly model: number; readonly tool: number };
}

/** Sums the tables up. */
export async function summarize(pool: pg.Pool, schema: string): Promise<TableSummary> {
  const outcomes = await pool.query<{ outcome: string; n: string }>(
    `SELECT outcome, count(*) AS n FROM ${schema}.outcomes GROUP BY outcome`,
  );
  const pages = await pool.query<{ pages: string; twice: string }>(
    `SELECT count(*) AS pages, count(*) FILTER (WHERE count > 1) AS twice FROM ${schema}.pages`,
  );
  const calls = await pool.query<{ kind: string; n: string; repeated: string }>(
    `SELECT kind, sum(n) AS n, sum(n - 1) AS repeated
       FROM (SELECT kind, key, count(*) AS n FROM ${schema}.calls GROUP BY kind, key) AS k
      GROUP BY kind`,
  );
  const byKind = (kind: string, field: 'n' | 'repeated') =>
    Number(calls.rows.find((r) => r.kind === kind)?.[field] ?? 0);
  return {
    outcomes: Object.fromEntries(outcomes.rows.map((r) => [r.outcome, Number(r.n)])),
    pages: Number(pages.rows[0]?.pages ?? 0),
    pagesSentTwice: Number(pages.rows[0]?.twice ?? 0),
    calls: { model: byKind('model', 'n'), tool: byKind('tool', 'n') },
    repeated: { model: byKind('model', 'repeated'), tool: byKind('tool', 'repeated') },
  };
}

/** How many root runs made calls on each node, by the node's address, `node-2:2552`. */
export async function runsByNode(pool: pg.Pool, schema: string): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ node: string; n: string }>(
    `SELECT split_part(node, '#', 1) AS node, count(DISTINCT root) AS n FROM ${schema}.calls
      GROUP BY 1 ORDER BY 1`,
  );
  return Object.fromEntries(rows.map((r) => [r.node, Number(r.n)]));
}

/** The root id of a run or sub-run id, or of an idempotency key, `<runId>:<step>:<callId>`. */
export function rootOf(id: string): string {
  return id.split(/[/:]/, 1)[0] ?? id;
}
