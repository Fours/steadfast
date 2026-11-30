// The evals page's worker: incident 4211 rehearsed seed after seed, off the page's main thread, so
// the page keeps every frame however long a seed takes (decision 0019, as Troupe's 0044). One thing
// at a time: a request from the page is taken before the next seed. Seeds are posted in batches, at
// most one a frame's worth of time, so a flat-out run doesn't flood the page with messages.
import type { Recording } from '@kylewillett/steadfast/evals';
import approved from '../../../examples/incident-triage/evals/recordings/4211-approved.json';
import { STEADY_PER_SECOND, type FromWorker, type Pace, type ToWorker } from './domain/messages.ts';
import type { PagePlant } from './domain/plants.ts';
import { Rehearser, type SeedResult } from './domain/rehearser.ts';

/** How often a batch of seeds is posted, at most, in ms. */
const POST_EVERY_MS = 100;

// The JSON's inferred type is wider than a recording's (its `format` is a number, not 1).
const rehearser = new Rehearser(approved as unknown as Recording);
const post = (message: FromWorker): void => {
  self.postMessage(message);
};
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Seeds {
  readonly session: number;
  readonly plant: PagePlant | undefined;
  running: boolean;
  next: number;
  pending: SeedResult[];
  postedAt: number;
}

let seeds: Seeds | undefined;
let pace: Pace = 'steady';
const requests: Exclude<ToWorker, { t: 'start' | 'stop' | 'pace' }>[] = [];
let pumping = false;

const flush = (s: Seeds): void => {
  post({ t: 'seeds', session: s.session, results: s.pending, running: s.running });
  s.pending = [];
  s.postedAt = performance.now();
};

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function request(r: (typeof requests)[number]): Promise<void> {
  switch (r.t) {
    case 'hunt': {
      const found = await rehearser.hunt(r.seed, r.plant);
      if (found === undefined) post({ t: 'failed', message: `Seed ${String(r.seed)} held.` });
      else post({ t: 'found', found });
      break;
    }
    case 'open':
      post({ t: 'opened', opened: await rehearser.open(r.seed, r.plant) });
      break;
    case 'change':
      post({ t: 'changed', change: await rehearser.changeTool() });
      break;
  }
}

async function step(): Promise<void> {
  const r = requests.shift();
  if (r !== undefined) {
    try {
      await request(r);
    } catch (error) {
      post({ t: 'failed', message: messageOf(error) });
    }
    return;
  }
  const s = seeds;
  if (s === undefined || !s.running) return;
  const started = performance.now();
  try {
    s.pending.push(await rehearser.check(s.next, s.plant));
  } catch (error) {
    s.running = false;
    post({ t: 'failed', message: messageOf(error) });
  }
  s.next++;
  if (seeds !== s) return;
  if (performance.now() - s.postedAt >= POST_EVERY_MS || !s.running) flush(s);
  // Steady, a seed takes a twentieth of a second, however fast it ran. Flat out, the wait is only
  // a turn of the event loop, so the page's requests are heard between seeds.
  const spent = performance.now() - started;
  await wait(pace === 'steady' ? Math.max(0, 1_000 / STEADY_PER_SECOND - spent) : 0);
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (requests.length > 0 || seeds?.running === true) await step();
  } finally {
    pumping = false;
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  switch (m.t) {
    case 'start':
      pace = m.pace;
      seeds = {
        session: m.session,
        plant: m.plant,
        running: true,
        next: m.from,
        pending: [],
        postedAt: performance.now(),
      };
      break;
    case 'stop':
      if (seeds !== undefined) {
        seeds.running = false;
        flush(seeds);
      }
      break;
    case 'pace':
      pace = m.pace;
      break;
    default:
      requests.push(m);
  }
  void pump();
};
