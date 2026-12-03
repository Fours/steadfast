// Milestone 4, T4: the example's recorded cases rehearsed on Rehearsal, under faults drawn from
// each seed (decision 0017). Each case holds on 200 seeds, every kind of fault is drawn, a seed's
// run replays exactly from its line, kills end as recorded except where 0003 says they can't, and
// a model or tool fault is retried with backoff, never journaled as the step's result.

import { rehearse, replay, type FaultPlan } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { CASES } from '../../examples/incident-triage/evals/cases.ts';
import { recordCase } from '../../examples/incident-triage/evals/cases.ts';
import { foldRecording } from '../../src/evals/index.ts';
import { NODE, rehearseRun, STEP_FAULTS } from '../../src/evals/rehearse-run.ts';
import type { RunEvent } from '../../src/index.ts';
import { VERSION } from '../../src/version.ts';
import {
  caseScenario,
  journalOf,
  loadCase,
  notesOf,
  TRIAGE_STREAM,
  writtenAt,
} from './rehearsal-helpers.ts';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';

const SEEDS = 200;
const approved = loadCase('4211-approved');

/** Every kind a case's plans can draw: Rehearsal's on one node with no spares, and Steadfast's own. */
const KINDS = [
  'kill',
  'pause',
  'leave',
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

describe('the example’s recorded cases', () => {
  it.each(CASES)(
    '%s holds on 200 seeds, the same each time it’s run',
    async (name) => {
      const s = caseScenario(loadCase(name), { nodes: 1 });
      const report = await rehearse(s, {
        seeds: { from: 1, count: SEEDS },
        determinismEvery: 10,
        maxShrinkRuns: 50,
      });
      expect(report.failures).toEqual([]);
      expect(report.failing).toEqual({});
      expect(report.nondeterministic).toEqual([]);
      expect(report.seeds).toBe(SEEDS);
    },
    60_000,
  );

  it('draws every kind of fault across them, and only survivable ones by default', () => {
    const drawn = new Set<string>();
    for (const name of CASES) {
      const s = caseScenario(loadCase(name), { nodes: 1 });
      for (let seed = 1; seed <= SEEDS; seed++) for (const f of s.plan(seed)) drawn.add(kindOf(f));
    }
    expect([...drawn].sort()).toEqual([...KINDS].sort());
  });

  it('replays a seed’s run from its line, byte for byte', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    for (const seed of [3, 7, 11]) {
      const run = await s.run({ seed });
      expect(run.plan.length).toBeGreaterThan(0);
      const again = await s.run({ replay: run.replay });
      expect(JSON.stringify(again.history)).toBe(JSON.stringify(run.history));
    }
  });
});

/** A line's fields, read as Troupe writes them: JSON, in base64url. */
function fieldsOf(line: string): Record<string, unknown> {
  return JSON.parse(atob(line.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
}

function lineOf(fields: Record<string, unknown>): string {
  return btoa(JSON.stringify(fields)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Milestone 6, T6: a line is promised within one version of Steadfast (0028), so it says which
// printed it, through Troupe's scenario version (Troupe's 0055).
describe('a replay line', () => {
  it.each([1, 3])('carries the Steadfast version that printed it, on %i node(s)', async (nodes) => {
    const run = await caseScenario(approved, { nodes }).run({ seed: 3 });
    expect(fieldsOf(run.replay)).toMatchObject({ scenarioVersion: VERSION });
  });

  it('from another version, that doesn’t reproduce, names both versions', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const run = await s.run({ seed: 3 });
    const violation = { invariant: 'finishes', message: 'The run never finished.' };
    const line = lineOf({ ...fieldsOf(run.replay), scenarioVersion: '1.0.0-old', violation });
    const replayed = await replay(s, line);
    expect(replayed.reproduced).toBe(false);
    expect(replayed.message).toContain('with the scenario at 1.0.0-old, and this is Troupe');
    expect(replayed.message).toContain(`with the scenario at ${VERSION}.`);
  });

  it('from before 1.0, with no Steadfast version, still runs', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const run = await s.run({ seed: 3 });
    const old = fieldsOf(run.replay);
    delete old.scenarioVersion;
    const replayed = await replay(s, lineOf(old));
    expect(replayed.reproduced).toBe(true);
    expect(JSON.stringify(replayed.run?.history)).toBe(JSON.stringify(run.history));
  });
});

describe('kills', () => {
  it('end as recorded, except one that cuts off the page, which ends as expected', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const clean = await s.run({ seed: 1, plan: [] });
    expect(clean.violations).toEqual([]);
    expect(clean.expected).toEqual([]);
    const events = journalOf(clean.history, TRIAGE_STREAM);
    const seqOf = (type: RunEvent['type']) => events.findIndex((e) => e.type === type) + 1;
    // From the decision being written to the page's result being written, a kill leaves a page
    // that may or may not have gone out: the run won't send it again (decision 0003).
    const from = writtenAt(clean.history, TRIAGE_STREAM, seqOf('approvalDecided'));
    const pageAt = notesOf(clean.history, 'toolEffect').find(
      (n) => (n.data as { tool: string }).tool === 'page_oncall',
    )?.time;
    const to = writtenAt(clean.history, TRIAGE_STREAM, events.length - 2);
    expect(pageAt).toBeGreaterThanOrEqual(from);

    // 40 ms into the page: it has gone out, and its result is still on its way.
    const cut = await s.run({
      seed: 1,
      plan: [{ at: (pageAt ?? 0) + 40, kill: NODE, restartAfterMs: 1_000 }],
    });
    expect(cut.violations).toEqual([]);
    expect(cut.expected).toEqual([
      expect.objectContaining({
        invariant: 'endsAsRecorded',
        expected: expect.stringContaining('page_oncall was cut off') as unknown,
      }),
    ]);
    expect(notesOf(cut.history, 'toolEffect').filter((n) => n.time >= from)).toHaveLength(1);

    // Every 250 ms across the run, a kill ends as recorded outside that window.
    const span = to + 1_000;
    let kills = 0;
    for (let at = 5; at < span; at += 250) {
      if (Math.abs(at - from) < 10 || Math.abs(at - to) < 10) continue;
      const run = await s.run({ seed: 1, plan: [{ at, kill: NODE, restartAfterMs: 500 }] });
      expect(run.violations, `a kill at ${String(at)} ms`).toEqual([]);
      const inside = at > from && at < to;
      expect(run.expected.length, `a kill at ${String(at)} ms`).toBe(inside ? 1 : 0);
      kills++;
    }
    expect(kills).toBeGreaterThan(300);
  }, 60_000);
});

describe('the approvals driver', () => {
  it('decides a wait it finds after a restart, though its first read of the journal is lost', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    // Killed while the page waits for its decision.
    const kill: FaultPlan = [{ at: 50_000, kill: NODE, restartAfterMs: 1_000 }];
    const restarted = await s.run({ seed: 1, plan: kill });
    const recovered = restarted.history.find(
      (e) => e.kind === 'event' && e.inc === 1 && e.event.type === 'recovered',
    );
    expect(recovered).toBeDefined();
    // Then every reply lost, from just after the run recovered: the driver's read of the journal.
    const plan: FaultPlan = [
      ...kill,
      { at: (recovered?.time ?? 0) + 1, disk: 'lostReplies', rate: 1, ms: 3_000 },
    ];
    const run = await s.run({ seed: 1, plan });
    expect(run.violations).toEqual([]);
    expect(run.expected).toEqual([]);
    const decided = journalOf(run.history, TRIAGE_STREAM).find((e) => e.type === 'approvalDecided');
    expect(decided).toMatchObject({ approved: true, by: 'oncall-lead' });
  });
});

describe('model and tool faults', () => {
  it('wait out a rate limit’s retry-after, and journal the recorded response, not the fault', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const retryAfterMs = 3_000;
    const run = await s.run({
      seed: 1,
      plan: [{ at: 5, own: 'rateLimited', node: NODE, ms: 2_000, data: { retryAfterMs } }],
    });
    expect(run.violations).toEqual([]);
    const calls = notesOf(run.history, 'modelCall').filter((n) => {
      const d = n.data as { runId: string; step: number };
      return d.runId === 'incident-4211' && d.step === 1;
    });
    expect(calls).toHaveLength(2);
    const [first, second] = calls.map((n) => n.time) as [number, number];
    // The node's clock drifts by at most 200 ppm, under a millisecond over three seconds.
    expect(second - first).toBeGreaterThanOrEqual(retryAfterMs - 1);
    const events = journalOf(run.history, TRIAGE_STREAM);
    expect(events[1]).toMatchObject({ type: 'attemptFailed', step: 1, target: { kind: 'model' } });
    const recorded = foldRecording(approved, 'incident-4211').steps[0]?.response;
    expect(events[2]).toEqual({ type: 'modelResponded', step: 1, response: recorded });
  });

  it('retry a tool with backoff, and journal its recorded result', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const clean = await s.run({ seed: 1, plan: [] });
    const at = notesOf(clean.history, 'toolCall')[0]?.time ?? 0;
    const run = await s.run({
      seed: 1,
      plan: [{ at: at - 1, own: 'toolError', node: NODE, ms: 4_000 }],
    });
    expect(run.violations).toEqual([]);
    const tries = notesOf(run.history, 'toolCall')
      .filter((n) => (n.data as { callId: string }).callId === 'toolu_01')
      .map((n) => n.time);
    expect(tries.length).toBeGreaterThanOrEqual(3);
    const gaps = tries.slice(1).map((t, i) => t - (tries[i] ?? 0));
    // Backoff from 1 s, doubling, with 20% jitter.
    expect(gaps[0]).toBeGreaterThanOrEqual(800);
    expect(gaps[1]).toBeGreaterThan(gaps[0] ?? 0);
    const events = journalOf(run.history, TRIAGE_STREAM);
    const failed = events.filter((e) => e.type === 'attemptFailed');
    expect(failed).toHaveLength(tries.length - 1);
    for (const e of failed)
      expect(e).toMatchObject({ target: { kind: 'tool', callId: 'toolu_01' } });
    const result = events.find((e) => e.type === 'toolFinished');
    const recorded = foldRecording(approved, 'incident-4211').steps[0]?.tools[0]?.result;
    expect(result).toMatchObject({ callId: 'toolu_01', result: recorded });
  });

  it('carry out hangs, cut streams, overloads and crashes, and the run still ends as recorded', async () => {
    const s = caseScenario(approved, { nodes: 1 });
    const clean = await s.run({ seed: 1, plan: [] });
    const toolAt = notesOf(clean.history, 'toolCall')[0]?.time ?? 0;
    const plans: FaultPlan[] = [
      [{ at: 5, own: 'overloaded', node: NODE, ms: 500 }],
      [{ at: 5, own: 'modelHang', node: NODE, ms: 500, data: { timeoutMs: 10_000 } }],
      [{ at: 5, own: 'streamCut', node: NODE, ms: 500, data: { percent: 50 } }],
      [{ at: toolAt - 1, own: 'toolHang', node: NODE, ms: 500 }],
      [{ at: toolAt - 1, own: 'toolCrash', node: NODE, ms: 500 }],
    ];
    for (const plan of plans) {
      const run = await s.run({ seed: 1, plan });
      expect(run.violations).toEqual([]);
      expect(run.expected).toEqual([]);
      const failed = journalOf(run.history, TRIAGE_STREAM).filter(
        (e) => e.type === 'attemptFailed',
      );
      expect(failed.length, JSON.stringify(plan)).toBeGreaterThan(0);
    }
    // A model hang waits its client's timeout before it fails.
    const hung = await s.run({ seed: 1, plan: plans[1] ?? [] });
    const calls = notesOf(hung.history, 'modelCall')
      .slice(0, 2)
      .map((n) => n.time);
    expect((calls[1] ?? 0) - (calls[0] ?? 0)).toBeGreaterThanOrEqual(10_000);
  });

  it('end the run, unexpectedly, on a fault it isn’t meant to survive, which is opt-in', async () => {
    const plan: FaultPlan = [{ at: 5, own: 'modelError', node: NODE, ms: 500 }];
    const s = caseScenario(approved, { faults: { unsurvivable: true } });
    const run = await s.run({ seed: 1, plan });
    expect(run.violations.map((v) => v.invariant)).toEqual(['endsAsRecorded']);
    await expect(caseScenario(approved).run({ seed: 1, plan })).rejects.toThrow(/modelError/);
  });
});

describe('rehearseRun', () => {
  it('draws only what its faults option says', () => {
    const only = caseScenario(approved, { faults: { only: ['kill'], steps: ['toolError'] } });
    const none = caseScenario(approved, {
      faults: { nodes: false, disks: false, clocks: false, steps: false },
    });
    for (let seed = 1; seed <= 20; seed++) {
      for (const f of only.plan(seed)) expect(['kill', 'toolError']).toContain(kindOf(f));
      expect(none.plan(seed)).toEqual([]);
    }
  });

  it.each([
    ['options that aren’t an object', null, /options must be an object/],
    ['an unknown option', { extra: 1 }, /unknown option "extra"/],
    ['no agents', { agents: [] }, /agents must be a non-empty array/],
    ['another root agent', { agents: [caseAgents()[1]] }, /agents\[0\] is "log-analyst"/],
    ['a bad assumption', { assume: ['prompt'] }, /assume must be an array/],
    ['a bad finishing time', { finishWithinMs: 0 }, /finishWithinMs must be a positive integer/],
    ['faults that aren’t an object', { faults: 3 }, /faults must be an object/],
    ['an unknown fault option', { faults: { chaos: true } }, /unknown option "faults\.chaos"/],
    ['a bad group', { faults: { nodes: 'yes' } }, /faults\.nodes must be a boolean/],
    ['a bad unsurvivable', { faults: { unsurvivable: 1 } }, /unsurvivable must be a boolean/],
    ['an unknown step fault', { faults: { steps: ['flood'] } }, /faults\.steps must be/],
    [
      'modelError without unsurvivable',
      { faults: { steps: ['modelError'] } },
      /only with unsurvivable/,
    ],
  ])('throws at once for %s', (_what, options, error) => {
    const base = { recording: approved, agents: caseAgents() };
    const given = options === null ? null : { ...base, ...options };
    expect(() => rehearseRun(given as never)).toThrow(error);
  });

  it('refuses a recording whose root hasn’t finished, or that a person cancelled', async () => {
    const recorded = await recordCase('4211-approved');
    const root = recorded.runs[0];
    if (root === undefined) throw new Error('no root');
    const unfinished = {
      ...recorded,
      runs: [{ ...root, events: root.events.slice(0, 3) }, ...recorded.runs.slice(1)],
    };
    expect(() => rehearseRun({ recording: unfinished, agents: caseAgents() })).toThrow(
      /hasn't finished/,
    );
    const last = root.events.at(-1);
    if (last === undefined) throw new Error('no events');
    const cancelled = {
      ...recorded,
      runs: [
        {
          ...root,
          events: [
            ...root.events.slice(0, -2),
            {
              ...last,
              seq: root.events.length - 1,
              event: { type: 'runFinished', outcome: 'cancelled', text: 'Cancelled: by hand' },
            },
          ],
        },
        ...recorded.runs.slice(1),
      ],
    } as typeof recorded;
    expect(() => rehearseRun({ recording: cancelled, agents: caseAgents() })).toThrow(
      /cancelled by a person/,
    );
  });
});
