import { describe, expect, it } from 'vitest';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { tagWithNode, writerOf } from '../../examples/cluster/journal-tap.ts';
import {
  interruptedTools,
  overlapProblems,
  rootOutcomes,
  writersByStream,
  type JournalRow,
} from '../multiprocess/journal.ts';

const A = 'node-1:2552#1';
const B = 'node-2:2552#2';

function row(id: string, seq: number, writer: string | undefined, event: object = {}): JournalRow {
  return {
    id,
    seq,
    event: event as JournalRow['event'],
    tags: writer === undefined ? [] : [`node:${writer}`],
  };
}

describe('the journal tap', () => {
  it("tags every event a node appends with its incarnation, beside the run's own tags", async () => {
    const persistence = inMemoryPersistence();
    const tapped = tagWithNode(persistence, A);
    await tapped.journal.append('run-triage-incident-1', 0, [
      { event: { type: 'runStarted' }, version: 1, tags: ['steadfast.run'] },
      { event: { type: 'modelResponded' }, version: 1, tags: [] },
    ]);
    const events = await persistence.journal.read('run-triage-incident-1', 1, 10);
    expect(events.map((e) => e.tags)).toEqual([['steadfast.run', `node:${A}`], [`node:${A}`]]);
    expect(events.map((e) => writerOf(e.tags))).toEqual([A, A]);
    expect(await tapped.journal.readByTag('steadfast.run', 0, 10)).toHaveLength(1);
    expect(await tapped.journal.read('run-triage-incident-1', 2, 10)).toHaveLength(1);
    expect(writerOf(['steadfast.run'])).toBeUndefined();
  });
});

describe('the journal checks', () => {
  it('accept a run that moved once, from one node to another', () => {
    const rows = [row('r', 1, A), row('r', 2, A), row('r', 3, B), row('s', 1, B)];
    expect(overlapProblems(rows)).toEqual([]);
    expect(writersByStream(rows).get('r')).toEqual([A, B]);
  });

  it('find two incarnations writing at once, a gap, and an event no node tagged', () => {
    expect(overlapProblems([row('r', 1, A), row('r', 2, B), row('r', 3, A)])).toEqual([
      `r: ${A} wrote seq 3 after a later incarnation had written`,
    ]);
    expect(overlapProblems([row('r', 1, A), row('r', 3, A)])).toEqual(['r: seq 3 at position 2']);
    expect(overlapProblems([row('r', 1, undefined)])).toEqual(['r: seq 1 has no node tag']);
  });

  it('find tools reported interrupted, and each root run’s outcome', () => {
    const rows = [
      row('run-triage-incident-1', 1, A, {
        type: 'toolFinished',
        result: { ok: false, interrupted: true },
      }),
      row('run-triage-incident-1', 2, A, { type: 'toolFinished', result: { ok: true } }),
      row('run-triage-incident-1', 3, A, { type: 'runFinished', outcome: 'completed' }),
      row('run-log-analyst-incident-1/2.0', 1, A, { type: 'runFinished', outcome: 'completed' }),
      row('run-triage-incident-2/1.0', 1, A, { type: 'runFinished', outcome: 'failed' }),
    ];
    expect(interruptedTools(rows)).toEqual(['run-triage-incident-1: seq 1']);
    expect(rootOutcomes(rows)).toEqual(new Map([['incident-1', 'completed']]));
  });
});
