// What the scripted models say in incident 4318, the long one (milestone 7, T4). The log analyst
// reads fourteen logs, one a step, before it reports, and finds the cause at its twelfth. Each
// response's usage is counted from the request it answers, a token for every four characters, so
// a transcript that grows costs more each step, and one that's compacted costs less after it. A
// call to summarize is answered with notes on every log read so far. The models answer by the
// step they're asked for, not by how many calls came before, so they answer a resumed run right.

import type { Model, ModelCallOptions, ModelRequest, ModelResponse } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import { LONG_LOG_LINES } from './long-world.ts';

/** Incident 4318's input: what the person reporting it says. */
export const LONG_INPUT =
  'A few checkouts in every hundred have failed with 502s since about 09:40. Find the cause, and ' +
  'page the team that owns it.';

/** The task the triage agent gives the log analyst. */
export const LONG_ANALYST_TASK =
  'Some checkouts fail with 502s since about 09:40. Find out why: follow the failing calls to ' +
  'whatever they wait on, and keep going until you find what changed, even if it was hours ' +
  'earlier. Quote the lines that matter.';

/** The cause, as the triage agent's answer and the analyst's report say it. */
export const LONG_CAUSE =
  'The cause is config push pc-7731 at 06:40, from the platform team’s right-sizing job ' +
  '(OPS-2291), which cut rates-cache’s maxmemory from 4gb to 512mb. The morning’s traffic ' +
  'outgrew it at 09:35, the cache began evicting tax rates, tax went to rates-db for each one, ' +
  'and checkout times out waiting for tax.';

/** One of the analyst's reads: the log, what it says as it reads it, and what it found there. */
export interface LongRead {
  readonly service: string;
  readonly why: string;
  readonly found: string;
}

/** The analyst's reads, one a step, in order. */
export const LONG_READS: readonly LongRead[] = [
  {
    service: 'checkout',
    why: "Checkout's log first, to see the failures.",
    found: 'checkout: 502s since 09:41:07, each upstream=tax at 10000 ms, about 3 in 100 calls.',
  },
  {
    service: 'gateway',
    why: 'Checking the gateway passes the 502s through rather than making them.',
    found: 'gateway: healthy, passes checkout’s 502s through (2.9% of requests).',
  },
  {
    service: 'tax',
    why: 'Checkout waits on tax. Reading its log.',
    found:
      'tax: cache misses since 09:36 send quotes to rates-db, taking 4 to 10 s, and time out ' +
      '("rates-cache miss rate 69% over the last 5 minutes (was 2%)").',
  },
  {
    service: 'payments',
    why: 'Ruling out payments, which checkout also calls.',
    found: 'payments: healthy, not involved.',
  },
  {
    service: 'inventory',
    why: 'Inventory deployed this morning. Checking it.',
    found: 'inventory: v3.8.2 at 08:10, warnings are stock-sync 409 retries, unrelated to tax.',
  },
  {
    service: 'auth',
    why: 'Checking auth for anything that slows every request.',
    found: 'auth: two unrelated warnings (jwks fetch, refresh token reuse), not involved.',
  },
  {
    service: 'cart',
    why: 'Checking cart, which checkout reads first.',
    found: 'cart: healthy, not involved.',
  },
  {
    service: 'rates-db',
    why: 'Tax falls back to rates-db. Reading its log.',
    found:
      'rates-db: 412 queries/s since 09:35 (was 44), vat_rates lookups up to 9.8 s, 181 of 187 ' +
      'connections from tax. It is slow because tax sends it every lookup.',
  },
  {
    service: 'tax-worker',
    why: "Checking whether last night's rate import emptied the cache.",
    found: 'tax-worker: nightly import at 05:00 changed nothing, not the cause.',
  },
  {
    service: 'rates-cache',
    why: 'The misses come from rates-cache. Reading its log.',
    found:
      'rates-cache: "config reloaded from platform-config: maxmemory 4294967296 -> 536870912 ' +
      '(512mb)" at 06:40:14; full since 09:35:20, evicting, hit rate 31% (was 98%).',
  },
  {
    service: 'deploys',
    why: 'Looking for a deploy that changed rates-cache.',
    found: 'deploys: no deploy to tax, rates-cache or rates-db, so the change came another way.',
  },
  {
    service: 'platform-config',
    why: 'The reload came from platform-config. Reading its pushes.',
    found:
      'platform-config: "push pc-7731 to rates-cache: maxmemory 4gb -> 512mb (OPS-2291)" at ' +
      '06:40:12, from the right-sizing job.',
  },
  {
    service: 'rates-cache-replica',
    why: 'Confirming the replica got the same push.',
    found: 'rates-cache-replica: same reload at 06:40:15, evicting since 09:35:31.',
  },
  {
    service: 'ops-audit',
    why: 'Finding who owns pc-7731.',
    found:
      'ops-audit: pc-7731 by the right-sizing job, owner=platform, ticket OPS-2291, sized to a ' +
      '7-day peak measured overnight only.',
  },
];

/** The analyst's report, after its last read. */
export const LONG_REPORT =
  `${LONG_CAUSE} Quotes: rates-cache "config reloaded from platform-config: maxmemory ` +
  '4294967296 -> 536870912 (512mb)" at 06:40:14 and "maxmemory reached, evicting keys" at ' +
  '09:35:20; platform-config "push pc-7731 to rates-cache: maxmemory 4gb -> 512mb (OPS-2291)"; tax "timed out after ' +
  '10000ms source=rates-db". Owner: platform. Fix: revert pc-7731.';

/** A token for every four characters, as the scripted models count them. */
export function tokensOf(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The tokens a request is counted as: its system prompt, its tools and its transcript. */
export function requestTokens(request: ModelRequest): number {
  return (
    tokensOf(request.system) +
    tokensOf(JSON.stringify(request.tools)) +
    tokensOf(JSON.stringify(request.transcript))
  );
}

/** `response`, with usage counted from `request` and from what it says and calls. */
function counted(request: ModelRequest, response: ModelResponse): ModelResponse {
  const written = response.text + JSON.stringify(response.toolCalls.map((c) => c.input));
  return {
    ...response,
    usage: { inputTokens: requestTokens(request), outputTokens: tokensOf(written) },
  };
}

/** The analyst's notes after `read` logs, as it writes them when asked to summarize. */
export function longSummary(read: number): string {
  const next = LONG_READS[read];
  return [
    `Task: ${LONG_ANALYST_TASK}`,
    '',
    'Found so far, log by log:',
    ...LONG_READS.slice(0, read).map((r) => `- ${r.found}`),
    '',
    next === undefined
      ? 'Next: report the cause.'
      : `Next: read the ${next.service} log. ${next.why}`,
  ].join('\n');
}

/** The step a call is for. A run always sends one. */
function stepOf(options: ModelCallOptions): number {
  return options.step ?? 1;
}

/** The log analyst's scripted model, named as the 4211 cases' are. */
export function longAnalystModel(): Model {
  return {
    name: 'scripted',
    call: (request, options) => {
      const step = stepOf(options);
      // Step `step` is about to be taken, so `step - 1` logs have been read.
      if (options.compacting === true) {
        return Promise.resolve(counted(request, say(longSummary(step - 1))));
      }
      const read = LONG_READS[step - 1];
      const response =
        read === undefined
          ? say(LONG_REPORT)
          : callTool(
              'read_log',
              { service: read.service, lines: LONG_LOG_LINES },
              { id: `toolu_l${String(step)}`, text: read.why },
            );
      return Promise.resolve(counted(request, response));
    },
  };
}

/** The triage agent's answers, one a step. */
const TRIAGE_STEPS: readonly ModelResponse[] = [
  callTool(
    'query_metrics',
    { service: 'checkout', metric: 'http_5xx_rate' },
    { id: 'toolu_t1', text: "I'll start with checkout's error rate." },
  ),
  callTool(
    'ask_log_analyst',
    { task: LONG_ANALYST_TASK },
    {
      id: 'toolu_t2',
      text: 'About 3% of checkouts fail since 09:40. Asking the log analyst to trace them.',
    },
  ),
  callTool(
    'query_metrics',
    { service: 'rates-cache', metric: 'hit_rate' },
    { id: 'toolu_t3', text: 'The analyst points at rates-cache. Checking its hit rate.' },
  ),
  callTool(
    'page_oncall',
    {
      team: 'platform',
      summary:
        'Checkout 502s since 09:41: config push pc-7731 (06:40) cut rates-cache maxmemory to ' +
        '512mb, evicting tax rates. Revert pc-7731.',
    },
    { id: 'toolu_t4', text: 'Confirmed: hit rate fell from 98% to 31%. Paging platform.' },
  ),
  say(`${LONG_CAUSE} Platform on-call is paged. Next: revert pc-7731.`),
];

/** The triage agent's scripted model, named as the 4211 cases' are. */
export function longTriageModel(): Model {
  return {
    name: 'scripted',
    call: (request, options) => {
      const response = TRIAGE_STEPS[stepOf(options) - 1];
      return response === undefined
        ? Promise.reject(new Error(`The triage script has no step ${String(stepOf(options))}.`))
        : Promise.resolve(counted(request, response));
    },
  };
}
