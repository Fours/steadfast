// Readings of a Rehearsal history that the invariants for a cluster share (decision 0023): where
// each run entity was live, when each node was paused, every fault's span, and whether the clocks
// went past what the lease's margin covers. Each reads only the history's public JSON. Troupe
// computes the same things for its own invariants, without exporting them, so they're read here
// the way its README describes the history.

import type { Fault, History, RunEntry } from '@kylewillett/troupe/rehearsal';

/** An actor path that's an entity: `/system/sharding/<type>/<shard>/<id>`. */
const ENTITY = /^\/system\/sharding\/([^/]+)\/(\d+)\/([^/]+)$/;

/** One incarnation of an entity on one node incarnation, live from `from` to `to`. */
export interface EntityInstance {
  /** The entity type. */
  readonly type: string;
  /** The entity's id: for a run, its run id. */
  readonly id: string;
  readonly shard: number;
  /** The node it was on. */
  readonly node: string;
  /** That node's incarnation. */
  readonly inc: number;
  /** When it was spawned, in ms of simulation time. */
  readonly from: number;
  /** When it stopped, its process ended or its lease was lost: Infinity if it never did. */
  to: number;
}

/** A fault in the run, from its beginning to its end, or Infinity if it never ended. */
export interface FaultSpan {
  readonly index: number;
  readonly from: number;
  to: number;
  readonly fault: Fault;
}

/** The history's `run` entry, or undefined for one that doesn't start with it. */
export function runEntry(history: History): RunEntry | undefined {
  const first = history[0];
  return first?.kind === 'run' ? first : undefined;
}

/** When the history ends, in ms of simulation time. */
export function endOf(history: History): number {
  return history.at(-1)?.time ?? 0;
}

/**
 * Every entity instance in a history, in the order they were spawned. An instance is live from
 * its `spawned` event until it stops, its process ends, or its node loses its shard's lease,
 * whichever comes first, as Troupe's own invariants read it.
 */
export function entityInstances(history: History): EntityInstance[] {
  const all: EntityInstance[] = [];
  const open = new Map<string, EntityInstance>();
  const close = (match: (i: EntityInstance) => boolean, time: number): void => {
    for (const [key, instance] of open) {
      if (!match(instance)) continue;
      instance.to = time;
      open.delete(key);
    }
  };
  for (const e of history) {
    if (e.kind === 'stop') {
      close((i) => i.node === e.node && i.inc === e.inc, e.time);
      continue;
    }
    if (e.kind !== 'event') continue;
    const { event } = e;
    if (event.type === 'shardReleased' && event.reason === 'leaseLost') {
      close(
        (i) =>
          i.node === e.node &&
          i.inc === e.inc &&
          i.shard === event.shard &&
          i.type === event.entityType,
        e.time,
      );
      continue;
    }
    if (event.type !== 'spawned' && event.type !== 'stopped') continue;
    const m = typeof event.path === 'string' ? ENTITY.exec(event.path) : null;
    if (m === null) continue;
    const [, type = '', shard = '0', id = ''] = m;
    const key = `${e.node} ${String(e.inc)} ${type}/${id}`;
    if (event.type === 'spawned') {
      const instance = {
        type,
        id,
        shard: Number(shard),
        node: e.node,
        inc: e.inc,
        from: e.time,
        to: Infinity,
      };
      open.set(key, instance);
      all.push(instance);
    } else {
      const instance = open.get(key);
      if (instance !== undefined) instance.to = e.time;
      open.delete(key);
    }
  }
  return all;
}

/** Every fault in the history, in the order they began. */
export function faultSpans(history: History): FaultSpan[] {
  const spans: FaultSpan[] = [];
  for (const e of history) {
    if (e.kind !== 'fault') continue;
    if (e.phase === 'begin') {
      spans.push({ index: e.index, from: e.time, to: Infinity, fault: e.fault });
    } else {
      const span = spans.find((s) => s.index === e.index);
      if (span !== undefined) span.to = e.time;
    }
  }
  return spans;
}

/** The node a fault is on, if it's on one node. */
export function faultNode(fault: Fault): string | undefined {
  for (const key of ['kill', 'pause', 'leave', 'join', 'cut', 'drift', 'node'] as const) {
    const value = (fault as unknown as Record<string, unknown>)[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/**
 * Whether a run's clocks went past what the lease's margin covers (Troupe's 0029): how far a
 * node's clock can drift over one lease, plus how far the database's clock jumped within any one
 * lease, more than the margin. Then two live instances of a run are a limit Troupe states, not a
 * bug, as long as the journal held.
 */
export function pastTheMargin(history: History): boolean {
  const run = runEntry(history);
  if (run === undefined) return false;
  const { leases, plan } = run;
  let ppm = 0;
  for (const e of history) if (e.kind === 'start') ppm = Math.max(ppm, Math.abs(e.driftPpm));
  for (const f of plan) if ('drift' in f) ppm = Math.max(ppm, Math.abs(f.ppm));
  const drift = (ppm * leases.ttlMs) / 1_000_000;
  const jumps = plan.flatMap((f) => ('jump' in f ? [f] : [])).sort((a, b) => a.at - b.at);
  let worst = 0;
  for (const [i, first] of jumps.entries()) {
    let sum = 0;
    for (const next of jumps.slice(i)) {
      if (next.at - first.at >= leases.ttlMs) break;
      sum += next.jump;
    }
    worst = Math.max(worst, sum);
  }
  return drift + worst > leases.marginMs;
}

/** The most any node's clock drifted in the run, in parts per million. */
export function largestDrift(history: History): number {
  let ppm = 0;
  for (const e of history) {
    if (e.kind === 'start') ppm = Math.max(ppm, Math.abs(e.driftPpm));
    if (e.kind === 'fault' && 'drift' in e.fault) ppm = Math.max(ppm, Math.abs(e.fault.ppm));
  }
  return ppm;
}
