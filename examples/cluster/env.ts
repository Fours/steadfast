// How a cluster process is configured: environment variables only, so the same files run under
// `npm run test:cluster`, `npm run cluster:numbers` and Docker Compose (docker-compose.cluster.yml).
//
//   CLUSTER_SECRET       required: the shared secret every node proves (Troupe's decision 0027)
//   CLUSTER_NAME         default incidents
//   NODE_PORT            default 2552
//   NODE_HOST            the interface to listen on, default 127.0.0.1
//   NODE_ADVERTISE       the address other nodes dial, default <NODE_HOST>:<NODE_PORT>
//   SEEDS                comma-separated addresses, default this node's own
//   TROUPE_POSTGRES_URL  default the test database from docker-compose.test.yml
//   TROUPE_SCHEMA        the journal's, shard store's and example's tables' schema, default steadfast
//   SHARD_COUNT          default 64, as shardRuns's
//   PACE                 a scale on the model's pace of one to four seconds a call, default 1
//   TIMINGS              JSON, optional: joinCluster's heartbeatMs, unreachableAfterMs,
//                        downAfterMs, seedTimeoutMs and leases, and shardRuns's watchMs,
//                        timeoutMs and handoffMs. Leave it out for the defaults.
//
// The dispatcher also reads:
//
//   RUNS                 how many incident runs to start, incident-1 and on, default 1000
//   START_RATE           how many runs to start a second, 0 for as fast as they're answered,
//                        default 0
//   APPROVE_MS           how long the on-call bot takes to approve a page, default 1000
//   FIRST_RUN            the number of the first run, default 1, so a second batch can follow
//   EXIT_WHEN_DONE       1 to leave and exit once every run has finished, default 0: it stays
//                        up, so the demo's log keeps its last word

const DEFAULT_POSTGRES_URL = 'postgres://steadfast:steadfast@localhost:5441/steadfast';
const CLUSTER_KEYS = new Set([
  'heartbeatMs',
  'unreachableAfterMs',
  'downAfterMs',
  'seedTimeoutMs',
  'leases',
]);
const RUNS_KEYS = new Set(['watchMs', 'timeoutMs', 'handoffMs']);

/** What every cluster process reads. */
export interface NodeEnv {
  readonly secret: string;
  readonly clusterName: string;
  readonly port: number;
  readonly host: string;
  readonly advertise: string;
  readonly seeds: readonly string[];
  readonly postgresUrl: string;
  readonly schema: string;
  readonly shardCount: number;
  /** A scale on the model's pace: 0.1 makes a call take 100 to 400 ms. */
  readonly pace: number;
  /** Passed to `joinCluster` as they are, so its own checks reject bad values. */
  readonly clusterTimings: Readonly<Record<string, unknown>>;
  /** Passed to `shardRuns` as they are. */
  readonly runsTimings: Readonly<Record<string, unknown>>;
}

/** What the dispatcher reads as well. */
export interface DispatcherEnv extends NodeEnv {
  readonly runs: number;
  readonly firstRun: number;
  /** Runs a second, or 0 for as fast as each `start` is answered. */
  readonly startRate: number;
  readonly approveMs: number;
  readonly exitWhenDone: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

function text(env: Env, key: string, fallback?: string): string {
  const value = env[key];
  if (value !== undefined && value !== '') return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`${key} must be set`);
}

function int(env: Env, key: string, fallback: number): number {
  const value = Number(text(env, key, String(fallback)));
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${key} must be a non-negative integer, got ${String(env[key])}`);
  }
  return value;
}

function positive(env: Env, key: string, fallback: number): number {
  const value = Number(text(env, key, String(fallback)));
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${key} must be a positive number, got ${String(env[key])}`);
  }
  return value;
}

function timings(env: Env): {
  cluster: Record<string, unknown>;
  runs: Record<string, unknown>;
} {
  const raw = env['TIMINGS'];
  const cluster: Record<string, unknown> = {};
  const runs: Record<string, unknown> = {};
  if (raw === undefined || raw === '') return { cluster, runs };
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('TIMINGS must be a JSON object');
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (CLUSTER_KEYS.has(key)) cluster[key] = value;
    else if (RUNS_KEYS.has(key)) runs[key] = value;
    else throw new Error(`TIMINGS has an unknown key: ${key}`);
  }
  return { cluster, runs };
}

/** Reads a node's configuration. Throws, naming the variable, for anything it can't use. */
export function nodeEnv(env: Env): NodeEnv {
  const port = int(env, 'NODE_PORT', 2552);
  const host = text(env, 'NODE_HOST', '127.0.0.1');
  const advertise = text(env, 'NODE_ADVERTISE', `${host}:${String(port)}`);
  const schema = text(env, 'TROUPE_SCHEMA', 'steadfast');
  // The example's own tables are named into SQL, so the schema must be a plain identifier.
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`TROUPE_SCHEMA must be a lower-case identifier, got ${schema}`);
  }
  const { cluster, runs } = timings(env);
  return {
    secret: text(env, 'CLUSTER_SECRET'),
    clusterName: text(env, 'CLUSTER_NAME', 'incidents'),
    port,
    host,
    advertise,
    seeds: text(env, 'SEEDS', advertise)
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== ''),
    postgresUrl: text(env, 'TROUPE_POSTGRES_URL', DEFAULT_POSTGRES_URL),
    schema,
    shardCount: int(env, 'SHARD_COUNT', 64),
    pace: positive(env, 'PACE', 1),
    clusterTimings: cluster,
    runsTimings: runs,
  };
}

/** Reads the dispatcher's configuration. */
export function dispatcherEnv(env: Env): DispatcherEnv {
  const runs = int(env, 'RUNS', 1_000);
  if (runs < 1) throw new Error('RUNS must be at least 1');
  return {
    ...nodeEnv(env),
    runs,
    firstRun: Math.max(1, int(env, 'FIRST_RUN', 1)),
    startRate: int(env, 'START_RATE', 0),
    approveMs: int(env, 'APPROVE_MS', 1_000),
    exitWhenDone: text(env, 'EXIT_WHEN_DONE', '0') === '1',
  };
}

/** The id of the `n`th incident run: `incident-1` and on. */
export function runIdOf(n: number): string {
  return `incident-${String(n)}`;
}
