// Milestone 5, T5: a recorded tree rehearsed on a cluster (decision 0023). The dispatcher starts
// every copy and hears each one's report, every fault kind is drawn across the cases' seeds, a
// seed's run replays exactly from its line, a node paused past its lease never runs an unsafe tool
// twice, `nodes: 1` is milestone 4's scenario, and bad options throw at once.

import type { FaultPlan, History, NoteEntry } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { caseAgents, CASES } from '../../examples/incident-triage/evals/cases.ts';
import type { Recording } from '../../src/evals/index.ts';
import { rehearseRun, STEP_FAULTS } from '../../src/evals/rehearse-run.ts';
import { CLUSTER, CLUSTER_SEEDS, clusterCase } from './cluster-helpers.ts';
import { caseScenario, loadCase, notesOf } from './rehearsal-helpers.ts';

/** Every kind a cluster's plans can draw: Rehearsal's in contract mode, and Steadfast's own. */
const KINDS = [
  'kill',
  'pause',
  'leave',
  'join',
  'partition',
  'reset',
  'delay',
  'reorder',
  'slow',
  'hang',
  'error',
  'lostReplies',
  'cut',
  'drift',
  'jump',
  ...STEP_FAULTS.filter((k) => k !== 'modelError'),
];

function kindOf(fault: FaultPlan[number]): string {
  if ('own' in fault) return fault.own;
  if ('disk' in fault) return fault.disk;
  return Object.keys(fault).find((k) => k !== 'at' && KINDS.includes(k)) ?? 'unknown';
}

function data<T>(notes: readonly NoteEntry[]): T[] {
  return notes.map((n) => n.data as T);
}

/** The calls an incarnation made once its pause was over, before it ended. */
function afterWaking(history: History, node: string, inc: number, woke: number): NoteEntry[] {
  return history.filter(
    (e): e is NoteEntry =>
      e.kind === 'note' &&
      e.node === node &&
      e.inc === inc &&
      e.time >= woke &&
      (e.name === 'modelCall' || e.name === 'toolCall'),
  );
}

describe('a recording rehearsed on a cluster', () => {
  it('starts every copy through the dispatcher, spread over the nodes, and each reports what its journal holds', async () => {
    const run = await clusterCase('4211-approved').run({ seed: 1, plan: [] });
    expect(run.violations).toEqual([]);
    expect(run.expected).toEqual([]);
    const ids = Array.from({ length: CLUSTER.runs }, (_, i) => `incident-4211-${String(i + 1)}`);
    expect(data<{ runId: string }>(notesOf(run.history, 'dispatched')).map((d) => d.runId)).toEqual(
      ids,
    );
    const reports = data<{ runId: string; outcome: string }>(notesOf(run.history, 'reported'));
    expect(reports.map((r) => r.runId).sort()).toEqual([...ids].sort());
    expect(new Set(reports.map((r) => r.outcome))).toEqual(new Set(['completed']));
    // Every host ran some, and the dispatcher none.
    const callers = new Set(notesOf(run.history, 'modelCall').map((n) => n.node));
    expect([...callers].sort()).toEqual(['node-1', 'node-2', 'node-3']);
    // Each copy's tree has its own streams, its sub-run's under its id.
    const last = run.history.at(-1);
    const streams = new Set(
      last?.kind === 'journal' ? last.events.map((e) => e.persistenceId) : [],
    );
    for (const id of ids) {
      expect(streams).toContain(`run-triage-${id}`);
      expect(streams).toContain(`run-log-analyst-${id}/2.0`);
    }
  }, 60_000);

  it('draws every kind of fault across the cases’ seeds, Rehearsal’s and Steadfast’s', () => {
    const drawn = new Set<string>();
    for (const name of CASES) {
      const s = clusterCase(name);
      for (let seed = 1; seed <= CLUSTER_SEEDS; seed++) {
        for (const f of s.plan(seed)) drawn.add(kindOf(f));
      }
    }
    expect([...drawn].sort()).toEqual([...KINDS].sort());
  }, 60_000);

  it('replays a seed’s run from its line, byte for byte', async () => {
    const s = clusterCase('4211-approved');
    for (const seed of [3, 7]) {
      const run = await s.run({ seed });
      expect(run.plan.length).toBeGreaterThan(0);
      const again = await s.run({ replay: run.replay });
      expect(JSON.stringify(again.history)).toBe(JSON.stringify(run.history));
    }
  }, 60_000);

  it('a node paused past its lease acts when it wakes, and never runs a tool that isn’t safe to repeat twice', async () => {
    // Pauses alone, long and often: every node is paused past its lease's 10 s more than once.
    const s = clusterCase('4211-approved', {
      faults: { only: ['pause'], steps: false, perMinute: 12, lastingMs: [10_000, 30_000] },
    });
    let woken = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const run = await s.run({ seed });
      expect(run.violations).toEqual([]);
      // A repeated call from a node that woke after its runs moved is expected, never a violation.
      for (const v of run.expected.filter((x) => x.invariant === 'noRepeatedCalls')) {
        expect(v.expected).toMatch(/woke from a pause/);
      }
      for (const e of run.history) {
        if (e.kind !== 'fault' || e.phase !== 'end' || !('pause' in e.fault)) continue;
        if (e.fault.ms <= 10_000) continue;
        const node = e.fault.pause;
        const inc =
          run.history.filter((x) => x.kind === 'start' && x.node === node && x.time <= e.time)
            .length - 1;
        woken += afterWaking(run.history, node, inc, e.time).length;
      }
      const pages = data<{ runId: string; callId: string; tool: string }>(
        notesOf(run.history, 'toolEffect'),
      ).filter((d) => d.tool === 'page_oncall');
      expect(new Set(pages.map((p) => `${p.runId} ${p.callId}`)).size).toBe(pages.length);
    }
    // The pauses did catch nodes with work to do when they woke.
    expect(woken).toBeGreaterThan(0);
  }, 120_000);

  it('with nodes: 1 is milestone 4’s scenario, with no cluster', async () => {
    const approved = loadCase('4211-approved');
    const one = await caseScenario(approved, { nodes: 1 }).run({ seed: 5 });
    const unset = await caseScenario(approved).run({ seed: 5 });
    expect(JSON.stringify(one.history)).toBe(JSON.stringify(unset.history));
    const first = one.history[0];
    expect(first?.kind === 'run' ? [first.nodes, first.clients] : undefined).toEqual([
      ['node'],
      [],
    ]);
  }, 60_000);

  /** The approved case, with its root id written longer, in every place it appears. */
  function longIds(): Recording {
    const text = JSON.stringify(loadCase('4211-approved'));
    return JSON.parse(text.replaceAll('incident-4211', `incident-${'4'.repeat(54)}`)) as Recording;
  }

  it.each([
    [
      'nodes that aren’t a whole number',
      { nodes: 1.5 },
      /nodes must be a whole number from 1 to 8/,
    ],
    ['no nodes', { nodes: 0 }, /nodes must be a whole number from 1 to 8/],
    ['too many nodes', { nodes: 9 }, /nodes must be a whole number from 1 to 8/],
    ['runs on one node', { runs: 3 }, /runs needs a cluster/],
    ['no runs', { nodes: 3, runs: 0 }, /runs must be a positive whole number/],
    [
      'network faults on one node',
      { faults: { network: true } },
      /faults\.network needs a cluster/,
    ],
    [
      'a bad network group',
      { nodes: 3, faults: { network: 'yes' } },
      /faults\.network must be a boolean/,
    ],
    [
      'a root id too long for its copies',
      { nodes: 3, recording: longIds() },
      /must be an actor name, as an entity id is/,
    ],
  ])('throws at once for %s', (_what, options, error) => {
    const base = { recording: loadCase('4211-approved'), agents: caseAgents() };
    expect(() => rehearseRun({ ...base, ...options } as never)).toThrow(error);
  });
});
