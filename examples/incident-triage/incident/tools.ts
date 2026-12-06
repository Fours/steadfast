// The incident's tools, over a fake checkout outage: a payments deploy at 14:02 shrank the database
// connection pool, payments started timing out, and checkout returns 502s. Reading logs and
// metrics is safe to repeat. Paging someone isn't, so it needs a person's approval too. Shared by
// the example and the demo, so it uses nothing from Node.

import { tool, type Tool } from '@kylewillett/steadfast';
import { LONG_LOGS, LONG_METRICS } from './long-world.ts';

const LOGS: Record<string, readonly string[]> = {
  checkout: [
    '14:03:12 ERROR POST /checkout 502 upstream=payments latency=30001ms',
    '14:03:14 ERROR POST /checkout 502 upstream=payments latency=30002ms',
    '14:03:15 WARN  payments client: circuit half-open after 12 timeouts',
    '14:03:19 ERROR POST /checkout 502 upstream=payments latency=30000ms',
  ],
  payments: [
    '14:02:01 INFO  deploy payments v2.14.0 (db.pool.max 50 -> 5)',
    '14:02:40 WARN  db pool: waited 4800ms for a connection',
    '14:03:02 ERROR db pool: timed out after 30000ms waiting for a connection',
    '14:03:09 ERROR POST /charge 504 reason=db_pool_timeout',
  ],
  'payments-db': ['14:03:30 LOG  connections: 5 of max_connections 400, all from payments'],
};

const METRICS: Record<string, Record<string, readonly number[]>> = {
  checkout: { http_5xx_rate: [0.001, 0.002, 0.001, 0.31, 0.44, 0.47] },
  payments: { p99_latency_ms: [180, 175, 190, 30_000, 30_000, 30_000] },
  'payments-db': { active_connections: [48, 47, 50, 5, 5, 5] },
};

// Types, not interfaces: an interface has no index signature, so it isn't a JsonValue.
type LogInput = {
  readonly service: string;
  readonly lines: number;
};

type MetricsInput = {
  readonly service: string;
  readonly metric: string;
};

type PageInput = {
  readonly team: string;
  readonly summary: string;
};

/** A page as `page_oncall` sends it. */
export interface Page {
  readonly team: string;
  readonly summary: string;
  /** The call's idempotency key, the same on every attempt and every node. */
  readonly idempotencyKey: string;
}

/** The names of the incident's tools, as the model calls them. */
export type ToolName = 'read_log' | 'query_metrics' | 'page_oncall';

/** What the example and the demo can do to the tools, to pace them and to break them. */
export interface ToolOptions {
  /**
   * Awaited before each call does its work, with the call's signal and idempotency key. The demo
   * waits here, so a tool takes time, and throws here to take a tool down. The cluster example
   * counts calls here. Default: nothing, at once.
   */
  readonly before?: (name: ToolName, signal: AbortSignal, idempotencyKey: string) => Promise<void>;
  /** Called inside `page_oncall` as the page goes out, with who it's to and what it says. */
  readonly onPage?: (team: string, summary: string) => void;
  /** Called inside `page_oncall`, after the page has gone out and before it returns. */
  readonly afterPage?: () => void;
  /**
   * Sends the page, awaited inside `page_oncall` before it returns, with its idempotency key. The
   * cluster example writes it to a table in Postgres, so a page sent twice, from any node, is a
   * row with a count of two. Default: nothing.
   */
  readonly sendPage?: (page: Page, signal: AbortSignal) => Promise<void>;
  /**
   * `query_metrics` rounds its values to two places, as a change someone might make to it. The
   * evals' demo makes it, to show a replay finding where it takes a run off its recording.
   */
  readonly roundMetrics?: boolean;
  /**
   * Which incident the logs and metrics are from: 4211, the payments deploy, or 4318, the long
   * one, whose cause is a config push three hours before its errors. Default `'4211'`.
   */
  readonly incident?: '4211' | '4318';
}

/** The incident's tools: the log analyst's `readLog`, and the triage agent's other two. */
export interface Tools {
  readonly readLog: Tool;
  readonly queryMetrics: Tool;
  readonly pageOncall: Tool;
}

/** The incident's tools. */
export function incidentTools(options: ToolOptions = {}): Tools {
  const long = options.incident === '4318';
  const logs = long ? LONG_LOGS : LOGS;
  const metrics = long ? LONG_METRICS : METRICS;
  const before = async (name: ToolName, signal: AbortSignal, idempotencyKey: string) => {
    await options.before?.(name, signal, idempotencyKey);
  };

  const readLog = tool({
    name: 'read_log',
    description: 'Read the last lines of a service log.',
    input: {
      type: 'object',
      properties: { service: { type: 'string' }, lines: { type: 'integer', minimum: 1 } },
      required: ['service', 'lines'],
      additionalProperties: false,
    },
    idempotent: true,
    timeoutMs: 10_000,
    run: async ({ service, lines }: LogInput, { idempotencyKey, signal }) => {
      await before('read_log', signal, idempotencyKey);
      return { service, lines: (logs[service] ?? []).slice(-lines) };
    },
  });

  const queryMetrics = tool({
    name: 'query_metrics',
    description: "A service metric's last six five-minute averages, oldest first.",
    input: {
      type: 'object',
      properties: { service: { type: 'string' }, metric: { type: 'string' } },
      required: ['service', 'metric'],
      additionalProperties: false,
    },
    idempotent: true,
    timeoutMs: 10_000,
    run: async ({ service, metric }: MetricsInput, { idempotencyKey, signal }) => {
      await before('query_metrics', signal, idempotencyKey);
      const values = metrics[service]?.[metric];
      if (values === undefined) throw new Error(`No metric ${metric} for ${service}.`);
      const round = (v: number) => Math.round(v * 100) / 100;
      return {
        service,
        metric,
        values: options.roundMetrics === true ? values.map(round) : [...values],
      };
    },
  });

  const pageOncall = tool({
    name: 'page_oncall',
    description: "Page a team's on-call engineer. Each call sends a new page.",
    input: {
      type: 'object',
      properties: { team: { type: 'string' }, summary: { type: 'string' } },
      required: ['team', 'summary'],
      additionalProperties: false,
    },
    // A person approves each page before it goes out, and has ten minutes to decide. The run's
    // deadline is fifteen, so a page nobody answers still leaves the model time to say so.
    needsApproval: true,
    approvalTimeoutMs: 10 * 60_000,
    // Not idempotent: a page sent twice wakes someone twice. After a crash it isn't run again,
    // and the model is told it may or may not have gone out.
    run: async ({ team, summary }: PageInput, { idempotencyKey, signal }) => {
      await before('page_oncall', signal, idempotencyKey);
      options.onPage?.(team, summary);
      await options.sendPage?.({ team, summary, idempotencyKey }, signal);
      options.afterPage?.();
      return { paged: team, pageId: idempotencyKey };
    },
  });

  return { readLog, queryMetrics, pageOncall };
}
