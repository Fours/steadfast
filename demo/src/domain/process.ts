// The process the demo's system runs in. "Kill the process" kills it at once: from then on, its
// journal writes and reads fail, its models and tools stop and fail, and nothing it does reaches
// the outside world, as with a real process killed by SIGKILL. The system is terminated in the
// clock's next turn, but by then it can't page anyone or write anything (decision 0013).

import type { Journal, Persistence } from '@kylewillett/troupe/persistence';
import type { Scheduler } from '@kylewillett/troupe';

/** Thrown by anything a dead process tries to do. */
export class ProcessDeadError extends Error {
  /** Always `"ProcessDeadError"`. */
  override readonly name = 'ProcessDeadError';
  constructor() {
    super('The process was killed');
  }
}

/** One process: a view of the shared storage, and waits on the shared clock, until it's killed. */
export interface Process {
  /** Which process this is: 0 for the first, then one more for each restart. */
  readonly generation: number;
  readonly alive: boolean;
  /** The shared storage, as this process sees it: dead once it's killed. */
  readonly persistence: Persistence;
  /** Kills it at once. Every wait it has rejects, and everything after fails. */
  kill(): void;
  /** Throws {@link ProcessDeadError} if it's dead. */
  check(): void;
  /**
   * Resolves after `ms` of virtual time. Rejects when `signal` aborts, with its reason, or when the
   * process is killed, with {@link ProcessDeadError}.
   */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/** One write to the journal: the stream it went to, and the `seq` of its last event. */
export interface Write {
  readonly streamId: string;
  readonly seq: number;
  /** How many events it wrote. */
  readonly events: number;
}

/** What a process is given. */
export interface ProcessOptions {
  readonly generation: number;
  readonly scheduler: Scheduler;
  /** The storage every process shares: what survives a kill. */
  readonly persistence: Persistence;
  /**
   * Called after each write of the process's lands: the stream, and its last `seq` now. That
   * includes a write already under way when the process died, which the journal keeps.
   */
  readonly onAppend?: (write: Write) => void;
}

/** Why a wait stopped: the signal's reason, as an error. */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('The wait was aborted');
}

/** Starts a process on the shared storage and clock. */
export function startProcess(options: ProcessOptions): Process {
  const { scheduler, persistence: shared, generation } = options;
  let alive = true;
  const onKill = new Set<() => void>();

  const check = (): void => {
    if (!alive) throw new ProcessDeadError();
  };
  const dead = (): Promise<never> => Promise.reject(new ProcessDeadError());

  const journal: Journal = {
    async append(id, expectedSeq, events) {
      check();
      await shared.journal.append(id, expectedSeq, events);
      options.onAppend?.({ streamId: id, seq: expectedSeq + events.length, events: events.length });
      // A write that was already under way when the process died still landed: the journal has
      // it. The process hears nothing back, so it acts on none of it.
      check();
    },
    read: (id, fromSeq, limit) => (alive ? shared.journal.read(id, fromSeq, limit) : dead()),
    readByTag: (tag, afterOffset, limit) =>
      alive ? shared.journal.readByTag(tag, afterOffset, limit) : dead(),
  };
  const { snapshots } = shared;
  const persistence: Persistence =
    snapshots === undefined
      ? { journal }
      : {
          journal,
          snapshots: {
            save: (id, snapshot) => (alive ? snapshots.save(id, snapshot) : dead()),
            load: (id) => (alive ? snapshots.load(id) : dead()),
          },
        };

  return {
    generation,
    get alive() {
      return alive;
    },
    persistence,
    kill() {
      if (!alive) return;
      alive = false;
      for (const stop of [...onKill]) stop();
      onKill.clear();
    },
    check,
    wait(ms, signal) {
      return new Promise((resolve, reject) => {
        if (!alive) {
          reject(new ProcessDeadError());
          return;
        }
        if (signal.aborted) {
          reject(abortReason(signal));
          return;
        }
        const done = () => {
          onKill.delete(killed);
          signal.removeEventListener('abort', aborted);
        };
        const cancel = scheduler.setTimer(() => {
          done();
          resolve();
        }, ms);
        const aborted = () => {
          cancel();
          done();
          reject(abortReason(signal));
        };
        const killed = () => {
          cancel();
          done();
          reject(new ProcessDeadError());
        };
        signal.addEventListener('abort', aborted, { once: true });
        onKill.add(killed);
      });
    },
  };
}
