// Incident 4318, the long one (milestone 7, T4): checkout's 502s are a few in every hundred, and the
// cause is three hours older than they are. A config push at 06:40 cut rates-cache's memory from
// 4gb to 512mb. The cache coped until the morning's traffic grew its working set past that, at
// about 09:35, then evicted the tax rates it was serving, so tax went to rates-db for each one,
// rates-db slowed down, and checkout timed out waiting for tax. Each log is forty lines, mostly
// the noise a real one has, so reading the logs it takes to find that fills a model's context.
// Shared by the example and the demo, so it uses nothing from Node.

/** How many lines each of the incident's logs has. */
export const LONG_LOG_LINES = 40;

/** A line of a log: its time, in seconds after midnight, and the rest of it. */
type Line = readonly [seconds: number, text: string];

/** `hh:mm:ss` for a time in seconds after midnight. */
function clock(seconds: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

/** `hh:mm:ss` to seconds after midnight. */
function at(time: string): number {
  const [h = 0, m = 0, s = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

/**
 * A log of {@link LONG_LOG_LINES} lines: the lines that matter at their times, and noise from
 * `noise`, in turn, spread evenly from `from` to `to` around them. The same every time it's made.
 */
function log(
  from: string,
  to: string,
  noise: readonly string[],
  signal: readonly (readonly [time: string, text: string])[],
): readonly string[] {
  const start = at(from);
  const span = at(to) - start;
  const count = LONG_LOG_LINES - signal.length;
  const lines: Line[] = signal.map(([time, text]) => [at(time), text]);
  for (let i = 0; i < count; i++) {
    const seconds = start + Math.floor((span * i) / count) + ((i * 7) % 11);
    lines.push([seconds, noise[i % noise.length] ?? '']);
  }
  lines.sort((a, b) => a[0] - b[0]);
  return lines.map(([seconds, text]) => `${clock(seconds)} ${text}`);
}

/** The incident's logs, by service. */
export const LONG_LOGS: Readonly<Record<string, readonly string[]>> = {
  checkout: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  POST /checkout 200 upstream=tax latency=212ms',
      'INFO  GET /cart/summary 200 latency=38ms',
      'INFO  POST /checkout 200 upstream=tax latency=187ms',
      'DEBUG session refreshed for anonymous cart',
      'INFO  POST /checkout 200 upstream=tax latency=240ms',
    ],
    [
      ['09:41:07', 'ERROR POST /checkout 502 upstream=tax latency=10001ms'],
      ['09:44:31', 'ERROR POST /checkout 502 upstream=tax latency=10000ms'],
      ['09:47:52', 'ERROR POST /checkout 502 upstream=tax latency=10002ms'],
      ['09:50:16', 'WARN  tax client: 3 of the last 100 calls timed out at 10000ms'],
    ],
  ),
  gateway: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  route /checkout -> checkout-7f9c pool=eu-1 healthy=12/12',
      'INFO  route /cart -> cart-55d1 pool=eu-1 healthy=8/8',
      'INFO  tls handshake ok client=edge-3',
      'INFO  route /account -> account-2a0e pool=eu-1 healthy=6/6',
    ],
    [['09:45:00', 'INFO  upstream checkout returned 502 for 2.9% of requests (passed through)']],
  ),
  tax: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  quote basket=4 items region=DE 18ms cache=hit',
      'INFO  quote basket=2 items region=FR 15ms cache=hit',
      'INFO  quote basket=7 items region=NL 21ms cache=hit',
      'DEBUG rates-cache pool 32/64 connections in use',
    ],
    [
      ['09:36:12', 'WARN  quote basket=3 items region=DE 4210ms cache=miss source=rates-db'],
      ['09:39:48', 'WARN  quote basket=5 items region=IT 8875ms cache=miss source=rates-db'],
      ['09:41:06', 'ERROR quote basket=6 items region=DE timed out after 10000ms source=rates-db'],
      ['09:46:30', 'WARN  rates-cache miss rate 69% over the last 5 minutes (was 2%)'],
    ],
  ),
  payments: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  POST /charge 200 psp=adyen latency=410ms',
      'INFO  POST /charge 200 psp=adyen latency=388ms',
      'INFO  webhook settled charge batch=118',
      'INFO  db pool 11/50 connections in use',
    ],
    [],
  ),
  inventory: log(
    '08:00:00',
    '09:52:00',
    [
      'INFO  stock sync warehouse=ams-2 skus=1840 12s',
      'INFO  GET /stock/sku 200 latency=9ms',
      'INFO  stock sync warehouse=fra-1 skus=2210 14s',
    ],
    [
      ['08:10:03', 'INFO  deploy inventory v3.8.2 (stock sync batches of 500)'],
      ['08:42:19', 'WARN  stock sync warehouse=ams-2 retried batch 3 after a 409'],
      ['09:21:40', 'WARN  stock sync warehouse=fra-1 retried batch 7 after a 409'],
    ],
  ),
  auth: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  token issued client=web ttl=900s',
      'INFO  token refreshed client=ios ttl=900s',
      'INFO  token issued client=android ttl=900s',
    ],
    [
      ['09:33:02', 'WARN  jwks fetch took 1200ms, served from cache'],
      ['09:48:44', 'WARN  refresh token reuse detected client=web, session revoked'],
    ],
  ),
  cart: log(
    '09:30:00',
    '09:52:00',
    [
      'INFO  PUT /cart/items 200 latency=22ms',
      'INFO  GET /cart 200 latency=14ms',
      'INFO  cart merged anonymous -> account',
    ],
    [],
  ),
  'rates-db': log(
    '09:30:00',
    '09:52:00',
    [
      'LOG  checkpoint complete: wrote 812 buffers',
      'LOG  autovacuum: table rates.vat_rates, 0 dead tuples',
      'LOG  connection authorized: user=tax',
    ],
    [
      ['09:35:41', 'LOG  queries per second 412 (5-minute average was 44)'],
      ['09:38:10', 'LOG  duration: 6120 ms  statement: SELECT rate FROM vat_rates WHERE region=$1'],
      ['09:42:55', 'LOG  duration: 9840 ms  statement: SELECT rate FROM vat_rates WHERE region=$1'],
      ['09:44:02', 'LOG  connections 187 of max 200, 181 from tax'],
    ],
  ),
  'tax-worker': log(
    '05:00:00',
    '09:52:00',
    [
      'INFO  nightly rate import region=EU rows=0 changed',
      'INFO  heartbeat',
      'INFO  warm cache region=DE keys=0 (already warm)',
    ],
    [['05:00:02', 'INFO  nightly rate import finished in 41s, no changes']],
  ),
  'rates-cache': log(
    '06:30:00',
    '09:52:00',
    [
      'INFO  keyspace hits 9821/s misses 188/s',
      'INFO  background save ok',
      'INFO  client connected from tax-7d2b',
    ],
    [
      [
        '06:40:14',
        'WARN  config reloaded from platform-config: maxmemory 4294967296 -> 536870912 (512mb)',
      ],
      ['06:41:02', 'WARN  used_memory 498mb of maxmemory 512mb'],
      ['09:35:20', 'WARN  maxmemory reached, evicting keys (allkeys-lru)'],
      ['09:41:00', 'WARN  evicted 41200 keys in the last 5 minutes, hit rate 31% (was 98%)'],
    ],
  ),
  deploys: log(
    '00:00:00',
    '09:52:00',
    [
      'INFO  no deploys to tax, rates-cache or rates-db in this window',
      'INFO  deploy pipeline idle',
    ],
    [
      ['08:10:00', 'INFO  inventory v3.8.2 deployed by ci (change INV-311)'],
      ['09:05:00', 'INFO  storefront-web v12.4.0 deployed by ci (change WEB-1940)'],
    ],
  ),
  'platform-config': log(
    '06:00:00',
    '09:52:00',
    [
      'INFO  config sync ok, 214 services, no drift',
      'INFO  schedule right-sizing job next run 2026-12-06 06:40',
    ],
    [
      ['06:40:00', 'INFO  right-sizing job started: 38 caches considered, 6 changed'],
      ['06:40:12', 'INFO  push pc-7731 to rates-cache: maxmemory 4gb -> 512mb (OPS-2291)'],
      ['06:40:13', 'INFO  push pc-7732 to session-cache: maxmemory 2gb -> 1gb (OPS-2291)'],
    ],
  ),
  'rates-cache-replica': log(
    '06:30:00',
    '09:52:00',
    ['INFO  replication offset in sync', 'INFO  keyspace hits 4410/s misses 92/s'],
    [
      [
        '06:40:15',
        'WARN  config reloaded from platform-config: maxmemory 4294967296 -> 536870912 (512mb)',
      ],
      ['09:35:31', 'WARN  maxmemory reached, evicting keys (allkeys-lru)'],
    ],
  ),
  'ops-audit': log(
    '06:00:00',
    '09:52:00',
    ['INFO  audit log rotated', 'INFO  read access granted user=analytics-bot scope=metrics'],
    [
      [
        '06:40:12',
        'INFO  change pc-7731 by right-sizing job, owner=platform, ticket=OPS-2291 ' +
          '"right-size caches to their 7-day peak", 7-day peak measured overnight only',
      ],
    ],
  ),
};

/** The incident's metrics, by service: each one's last six five-minute averages, oldest first. */
export const LONG_METRICS: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>> = {
  checkout: { http_5xx_rate: [0.001, 0.001, 0.009, 0.027, 0.031, 0.029] },
  'rates-cache': {
    hit_rate: [0.98, 0.98, 0.61, 0.33, 0.31, 0.31],
    used_memory_mb: [498, 506, 512, 512, 512, 512],
  },
  'rates-db': { queries_per_second: [44, 47, 236, 398, 412, 409] },
};
