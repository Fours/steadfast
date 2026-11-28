// The process switch (decision 0013): once killed, a process can't write, read, wait or act, so
// nothing a dying system does between the kill and its termination reaches the outside world.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { ManualScheduler } from '@kylewillett/troupe/testkit';
import { describe, expect, it } from 'vitest';
import { ProcessDeadError, startProcess, type Write } from '../../demo/src/domain/process.ts';

function newProcess() {
  const scheduler = new ManualScheduler();
  const shared = inMemoryPersistence({ clock: () => scheduler.now() });
  const writes: Write[] = [];
  const process = startProcess({
    generation: 3,
    scheduler,
    persistence: shared,
    onAppend: (write) => writes.push(write),
  });
  return { scheduler, shared, process, writes };
}

const event = (n: number) => ({ event: { n }, version: 1, tags: [] });

describe('a process', () => {
  it('writes and reads the shared storage while it lives, and reports each write', async () => {
    const { shared, process, writes } = newProcess();
    expect(process.generation).toBe(3);
    await process.persistence.journal.append('run-a', 0, [event(1), event(2)]);
    expect(writes).toEqual([{ streamId: 'run-a', seq: 2, events: 2 }]);
    expect(await process.persistence.journal.read('run-a', 1, 10)).toHaveLength(2);
    expect(await shared.journal.read('run-a', 1, 10)).toHaveLength(2);
    await process.persistence.snapshots?.save('run-a', { seq: 2, state: { n: 2 }, version: 1 });
    expect(await process.persistence.snapshots?.load('run-a')).toMatchObject({ seq: 2 });
  });

  it('once killed, can write, read and snapshot nothing, and the storage keeps what it had', async () => {
    const { shared, process } = newProcess();
    await process.persistence.journal.append('run-a', 0, [event(1)]);
    process.kill();
    expect(process.alive).toBe(false);
    expect(() => {
      process.check();
    }).toThrow(ProcessDeadError);
    const { journal, snapshots } = process.persistence;
    await expect(journal.append('run-a', 1, [event(2)])).rejects.toThrow(ProcessDeadError);
    await expect(journal.read('run-a', 1, 10)).rejects.toThrow(ProcessDeadError);
    await expect(journal.readByTag('t', 0, 10)).rejects.toThrow(ProcessDeadError);
    await expect(snapshots?.save('run-a', { seq: 1, state: 1, version: 1 })).rejects.toThrow(
      ProcessDeadError,
    );
    await expect(snapshots?.load('run-a')).rejects.toThrow(ProcessDeadError);
    expect(await shared.journal.read('run-a', 1, 10)).toHaveLength(1);
  });

  it('keeps a write that was under way when it died, but tells the dead process it failed', async () => {
    const { shared, process, writes } = newProcess();
    const writing = process.persistence.journal.append('run-a', 0, [event(1)]);
    process.kill();
    await expect(writing).rejects.toThrow(ProcessDeadError);
    expect(await shared.journal.read('run-a', 1, 10)).toHaveLength(1);
    expect(writes).toEqual([{ streamId: 'run-a', seq: 1, events: 1 }]);
  });

  it('waits on virtual time, and a kill or an abort ends the wait at once', async () => {
    const { scheduler, process } = newProcess();
    const controller = new AbortController();
    let waited = false;
    const wait = process.wait(1_000, controller.signal).then(() => (waited = true));
    scheduler.advanceTo(999);
    await Promise.resolve();
    expect(waited).toBe(false);
    scheduler.advanceTo(1_000);
    await wait;
    expect(waited).toBe(true);

    const aborted = process.wait(1_000, controller.signal);
    controller.abort(new Error('stopped'));
    await expect(aborted).rejects.toThrow('stopped');
    await expect(process.wait(1, controller.signal)).rejects.toThrow('stopped');

    const killed = process.wait(1_000, new AbortController().signal);
    process.kill();
    await expect(killed).rejects.toThrow(ProcessDeadError);
    // Its timer is gone: nothing is left to fire.
    expect(scheduler.pendingTimers()).toBe(0);
    await expect(process.wait(1, new AbortController().signal)).rejects.toThrow(ProcessDeadError);
    process.kill();
  });
});
