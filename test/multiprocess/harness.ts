// Real processes for the multi-process tests and the numbers script (milestone 5, T6): incident
// nodes and a dispatcher from examples/cluster/, against dist/, on TCP over loopback and the test
// Postgres, each cluster on a fresh schema. Every process writes JSON lines (examples/cluster/
// log.ts), and the harness keeps them in the order they arrive, with the time each arrived on
// this process's clock.
//
// Tests wait for lines, never for a fixed time. The only timers here are deadlines, after which a
// wait fails and says what it was waiting for.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { summarize, type TableSummary } from '../../examples/cluster/tables.ts';
import type { JournalRow } from './journal.ts';
import { freshSchema, postgresUrl, testPool } from './postgres.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const EXAMPLES = resolve(ROOT, 'examples/cluster');
const SECRET = 'multiprocess-secret';

/** One line a process wrote. */
export interface Line {
  readonly ev: string;
  readonly [key: string]: unknown;
}

/** A line, who wrote it and when it arrived, by `performance.now()` here. */
export interface Seen {
  readonly from: string;
  readonly line: Line;
  readonly at: number;
}

/** Ports nothing is listening on now, picked together so none repeats. */
export async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<ReturnType<typeof createServer>>((done, fail) => {
          const server = createServer();
          server.once('error', fail);
          server.listen(0, '127.0.0.1', () => {
            done(server);
          });
        }),
    ),
  );
  const ports = servers.map((s) => {
    const address = s.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    return address.port;
  });
  await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
  return ports;
}

/** One process: a node or the dispatcher, at a fixed port, started and restarted by the harness. */
export class Proc {
  readonly name: string;
  readonly address: string;
  readonly #script: string;
  readonly #env: Readonly<Record<string, string>>;
  readonly #onLine: (seen: Seen) => void;
  #child: ChildProcess | undefined;
  #exited: Promise<number | null> = Promise.resolve(null);
  #stderr = '';
  /** This incarnation's name, `<address>#<uid>`, once it's up. */
  key: string | undefined;

  constructor(
    name: string,
    port: number,
    script: string,
    env: Readonly<Record<string, string>>,
    onLine: (seen: Seen) => void,
  ) {
    this.name = name;
    this.address = `127.0.0.1:${String(port)}`;
    this.#script = script;
    this.#env = { ...env, NODE_PORT: String(port) };
    this.#onLine = onLine;
  }

  get running(): boolean {
    return this.#child !== undefined;
  }

  /** What the process wrote to stderr, for a failure's message. */
  get stderr(): string {
    return this.#stderr;
  }

  /** Starts a new incarnation, with `env` on top of the cluster's. */
  start(env: Readonly<Record<string, string>> = {}): void {
    if (this.#child !== undefined) throw new Error(`${this.name} is already running`);
    this.key = undefined;
    this.#stderr = '';
    const child = spawn(process.execPath, [resolve(EXAMPLES, this.#script)], {
      cwd: ROOT,
      env: { ...process.env, ...this.#env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#child = child;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.#stderr += chunk;
    });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (text) => {
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        line = { ev: 'text', text };
      }
      if (line.ev === 'up' && typeof line['node'] === 'string') this.key = line['node'];
      this.#onLine({ from: this.name, line, at: performance.now() });
    });
    this.#exited = new Promise((done) => {
      child.once('exit', (code) => {
        if (this.#child === child) this.#child = undefined;
        done(code);
      });
    });
  }

  /** `kill -9`: no goodbye, no handoff. Resolves once the process has gone. */
  async kill(): Promise<void> {
    this.#child?.kill('SIGKILL');
    await this.#exited;
  }

  /** SIGTERM: a graceful leave. Resolves with the exit code once the process has gone. */
  async stop(): Promise<number | null> {
    this.#child?.kill('SIGTERM');
    return this.#exited;
  }

  /** Resolves with the exit code once the process has gone of itself. */
  exited(): Promise<number | null> {
    return this.#exited;
  }
}

/** Options for {@link TestCluster.start}. */
export interface Options {
  readonly nodes?: number;
  /** As examples/cluster/env.ts reads TIMINGS. Default: none, so Troupe's and Steadfast's. */
  readonly timings?: Readonly<Record<string, unknown>>;
  /** A scale on the model's pace. Default 1: one to four seconds a call. */
  readonly pace?: number;
}

/** Hosting nodes and a dispatcher, on one fresh schema. */
export class TestCluster {
  readonly schema: string;
  readonly nodes: readonly Proc[];
  readonly dispatcher: Proc;
  seen: Seen[] = [];
  readonly #waiters = new Set<(seen: Seen) => void>();

  private constructor(
    schema: string,
    ports: readonly number[],
    dispatcherPort: number,
    opts: Options,
  ) {
    this.schema = schema;
    const env: Record<string, string> = {
      CLUSTER_SECRET: SECRET,
      SEEDS: ports.map((p) => `127.0.0.1:${String(p)}`).join(','),
      TROUPE_POSTGRES_URL: postgresUrl(process.env),
      TROUPE_SCHEMA: schema,
      PACE: String(opts.pace ?? 1),
      ...(opts.timings === undefined ? {} : { TIMINGS: JSON.stringify(opts.timings) }),
    };
    const onLine = (seen: Seen) => {
      this.seen.push(seen);
      for (const waiter of [...this.#waiters]) waiter(seen);
    };
    this.nodes = ports.map(
      (port, i) => new Proc(`node-${String(i + 1)}`, port, 'node.ts', env, onLine),
    );
    this.dispatcher = new Proc('dispatcher', dispatcherPort, 'dispatcher.ts', env, onLine);
  }

  /** Starts the nodes and waits for each to be up. The dispatcher waits for {@link dispatch}. */
  static async start(opts: Options = {}): Promise<TestCluster> {
    const ports = await freePorts((opts.nodes ?? 3) + 1);
    const dispatcherPort = ports.pop();
    if (dispatcherPort === undefined) throw new Error('no port for the dispatcher');
    const cluster = new TestCluster(freshSchema(), ports, dispatcherPort, opts);
    for (const node of cluster.nodes) node.start();
    await Promise.all(cluster.nodes.map((node) => cluster.up(node)));
    return cluster;
  }

  /** Starts the dispatcher, with its own environment (env.ts), and waits for it to be up. */
  async dispatch(env: Readonly<Record<string, string>>): Promise<void> {
    this.dispatcher.start(env);
    await this.up(this.dispatcher);
  }

  /** Waits for `proc`'s current incarnation to say it's up. */
  async up(proc: Proc, timeoutMs = 30_000): Promise<void> {
    if (proc.key !== undefined) return;
    await this.waitFor(`${proc.name} up`, (s) => s.from === proc.name && s.line.ev === 'up', {
      timeoutMs,
      since: 0,
      proc,
    });
  }

  /** Restarts a node that was killed or stopped, at the same address, and waits for it. */
  async restart(proc: Proc, timeoutMs = 30_000): Promise<void> {
    const since = this.seen.length;
    proc.start();
    await this.waitFor(`${proc.name} up again`, (s) => s.from === proc.name && s.line.ev === 'up', {
      timeoutMs,
      since,
      proc,
    });
  }

  /**
   * Resolves with the first line from `since` (an index into `seen`, default now) that `match`
   * accepts. Fails after `timeoutMs`, naming `what`, with the last lines and `proc`'s stderr.
   */
  waitFor(
    what: string,
    match: (seen: Seen) => boolean,
    opts: { timeoutMs?: number; since?: number; proc?: Proc; explain?: () => string } = {},
  ): Promise<Seen> {
    const { timeoutMs = 30_000, since = this.seen.length } = opts;
    const found = this.seen.slice(since).find(match);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((done, fail) => {
      const waiter = (seen: Seen) => {
        if (!match(seen)) return;
        clearTimeout(deadline);
        this.#waiters.delete(waiter);
        done(seen);
      };
      const deadline = setTimeout(() => {
        this.#waiters.delete(waiter);
        const tail = this.seen
          .slice(-20)
          .map((s) => `${s.from}: ${JSON.stringify(s.line)}`)
          .join('\n');
        const stderr = [this.dispatcher, ...this.nodes, ...(opts.proc ? [opts.proc] : [])]
          .filter((p, i, all) => all.indexOf(p) === i && p.stderr !== '')
          .map((p) => `\n${p.name} stderr:\n${p.stderr.slice(-2_000)}`)
          .join('');
        const explained = opts.explain === undefined ? '' : `\n${opts.explain()}`;
        fail(
          new Error(
            `timed out after ${String(timeoutMs)} ms waiting for ${what}\n${tail}${stderr}${explained}`,
          ),
        );
      }, timeoutMs);
      this.#waiters.add(waiter);
    });
  }

  /** Waits until `check` holds, checking again after every line. */
  async until(what: string, check: () => boolean, timeoutMs = 30_000): Promise<void> {
    if (check()) return;
    await this.waitFor(what, () => check(), { timeoutMs });
  }

  /** The lines from `since` with event `ev`, from `from` if given. */
  lines(ev: string, since = 0, from?: string): Seen[] {
    return this.seen
      .slice(since)
      .filter((s) => s.line.ev === ev && (from === undefined || s.from === from));
  }

  /**
   * The model calls `proc`'s incarnation had started but not answered by line `at`: what a kill
   * then cuts off. Keyed `<runId>:model:<step>`.
   */
  modelCallsInFlight(proc: Proc, at: number): Set<string> {
    const flying = new Set<string>();
    for (const { from, line } of this.seen.slice(0, at)) {
      if (from !== proc.name) continue;
      if (line.ev === 'call' && line['kind'] === 'model') flying.add(String(line['key']));
      else if (line.ev === 'answered') flying.delete(String(line['key']));
    }
    return flying;
  }

  /** The root runs `proc`'s incarnation had made a call for, by line `at`, but not finished. */
  runsOn(proc: Proc, at: number): Set<string> {
    const runs = new Set<string>();
    const finished = new Set<string>();
    for (const { from, line } of this.seen.slice(0, at)) {
      if (from === proc.name && line.ev === 'call') runs.add(String(line['run']));
      else if (line.ev === 'finished') finished.add(String(line['run']));
    }
    for (const run of finished) runs.delete(run);
    return runs;
  }

  /** Lines that would mean a second live instance: a `JournalConflictError` anywhere. */
  conflicts(): Seen[] {
    return this.seen.filter((s) => JSON.stringify(s.line).includes('JournalConflictError'));
  }

  /** Warnings and errors the processes logged, but for the ones a test expects. */
  problems(): Seen[] {
    return this.seen.filter(
      (s) => (s.line.ev === 'log' && s.line['level'] === 'error') || s.line.ev === 'failed',
    );
  }

  /** Stops the dispatcher, then every node, gracefully, and fails if any exits badly. */
  async stopAll(): Promise<void> {
    if (this.dispatcher.running) expectExit(this.dispatcher, await this.dispatcher.stop());
    for (const node of this.nodes) if (node.running) expectExit(node, await node.stop());
  }

  /** Every event in the journal, with its tags, in order: per stream, by sequence number. */
  async journal(): Promise<JournalRow[]> {
    const pool = testPool({ max: 1 });
    try {
      const { rows } = await pool.query<{
        id: string;
        seq: string;
        event: Record<string, unknown>;
        tags: string[];
      }>(
        `SELECT persistence_id AS id, seq, event, tags FROM "${this.schema}".events
         ORDER BY persistence_id, seq`,
      );
      return rows.map((r) => ({ id: r.id, seq: Number(r.seq), event: r.event, tags: r.tags }));
    } finally {
      await pool.end();
    }
  }

  /** What the example's tables say: outcomes, pages, and calls made again. */
  async tables(): Promise<TableSummary> {
    const pool = testPool({ max: 1 });
    try {
      return await summarize(pool, this.schema);
    } finally {
      await pool.end();
    }
  }

  /** Kills whatever still runs, and drops the schema. */
  async close(): Promise<void> {
    await Promise.all([this.dispatcher, ...this.nodes].map((p) => p.kill()));
    const pool = testPool({ max: 1 });
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${this.schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }
}

function expectExit(proc: Proc, code: number | null): void {
  if (code !== 0) throw new Error(`${proc.name} exited with ${String(code)}\n${proc.stderr}`);
}

/** The address part of an incarnation, `<address>#<uid>`. */
export function addressOf(key: string): string {
  return key.slice(0, key.indexOf('#'));
}
