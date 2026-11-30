import { replay } from '@kylewillett/troupe/rehearsal';
import { describe, expect, it } from 'vitest';
import { foldRecording, recordedAgents } from '../../src/evals/index.ts';
import { faultWords } from '../../demo/src/evals/domain/faults.ts';
import { invariantFor, PAGE_PLANTS } from '../../demo/src/evals/domain/plants.ts';
import { Rehearser } from '../../demo/src/evals/domain/rehearser.ts';
import { caseScenario, loadCase } from '../evals/rehearsal-helpers.ts';

// Milestone 4, T6: the evals page's rehearsal, as its worker runs it. The page shows what these
// return, and e2e/evals.spec.ts checks it does.

const recording = loadCase('4211-approved');
const rehearser = new Rehearser(recording);

describe("the evals page's rehearsal", () => {
  it('holds on clean seeds, and says what each seed drew', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const result = await rehearser.check(seed);
      expect(result.broke, `seed ${String(seed)}`).toBeUndefined();
      expect(result.untilMs).toBeGreaterThan(0);
      for (const f of result.faults) expect(f.group).not.toBe('other');
    }
  });

  it('finds retry-unsafe-tool at seed 142, shrinks it to one kill, and its line replays', async () => {
    const result = await rehearser.check(142, 'retry-unsafe-tool');
    expect(result.broke?.invariant).toBe('atMostOnceEffects');
    const found = await rehearser.hunt(142, 'retry-unsafe-tool');
    expect(found).toBeDefined();
    if (found === undefined) return;
    expect(found.invariant).toBe(invariantFor('retry-unsafe-tool'));
    expect(found.shrunk).toHaveLength(1);
    expect(found.shrunk[0]?.group).toBe('process');
    expect(found.drawn.length).toBeGreaterThan(found.shrunk.length);
    const again = await replay(
      caseScenario(recording, { plant: 'retry-unsafe-tool' }),
      found.replay,
    );
    expect(again.reproduced).toBe(true);
  });

  it("opens seed 142's run at the moment it broke: the page going out a second time", async () => {
    const opened = await rehearser.open(142, 'retry-unsafe-tool');
    expect(opened.broke?.invariant).toBe('atMostOnceEffects');
    const { run } = opened;
    expect(run.runId).toBe(recording.root.runId);
    const timeline = foldRecording(run.recording, run.runId, run.seq);
    // The page was asked for and approved, and its result isn't in yet.
    const types = timeline.events.map((e) => e.event.type);
    expect(types.at(-1)).toBe('approvalDecided');
    expect(types).not.toContain('runFinished');
    // The whole run is there to scrub through, and its timestamps are when each was written.
    const whole = foldRecording(run.recording, run.runId);
    expect(whole.events.length).toBeGreaterThan(run.seq);
    expect(whole.events[run.seq]?.timestamp ?? 0).toBeGreaterThan(run.time);
    expect(whole.events[run.seq - 1]?.timestamp ?? Infinity).toBeLessThanOrEqual(run.time);
    // Opened with the recorded agents, as the page's run view opens it.
    expect(recordedAgents(run.recording).map((a) => a.name)).toEqual(['triage', 'log-analyst']);
    expect(run.recording.runs.map((r) => r.runId)).toEqual(recording.runs.map((r) => r.runId));
  });

  // A planted bug can break more than its own invariant, such as how the run ends, so the page
  // hunts the first seed that breaks the bug's own.
  it.each(PAGE_PLANTS)(
    'finds %s within 500 seeds by its invariant, and shrinks it',
    async (plant) => {
      let seed = 1;
      for (; seed <= 500; seed++) {
        const result = await rehearser.check(seed, plant);
        if (result.broke?.invariant === invariantFor(plant)) break;
      }
      expect(seed).toBeLessThanOrEqual(500);
      const found = await rehearser.hunt(seed, plant);
      expect(found?.invariant).toBe(invariantFor(plant));
      expect(found?.shrunk.length).toBeGreaterThan(0);
    },
  );

  it('opens a seed that held at its end', async () => {
    const opened = await rehearser.open(3);
    expect(opened.broke).toBeUndefined();
    const whole = foldRecording(opened.run.recording, opened.run.runId);
    expect(opened.run.seq).toBe(whole.events.length);
    expect(whole.state.phase).toBe('finished');
  });

  it('says where the changed tool leaves the recording, and what it returns now', async () => {
    const change = await rehearser.changeTool();
    expect(change).toMatchObject({ kind: 'diverged', runId: 'incident-4211', step: 2 });
    expect(change.message).toMatch(/query_metrics returned a different result/);
    expect(change.recorded).not.toEqual(change.now);
  });
});

describe('fault words', () => {
  it('names every kind a plan can hold, and one it doesn’t know', () => {
    const at = 1_000;
    const cases = [
      [{ at, kill: 'node', restartAfterMs: 2_000 }, 'process'],
      [{ at, pause: 'node', ms: 500 }, 'process'],
      [{ at, leave: 'node', rejoinAfterMs: 500 }, 'process'],
      [{ at, disk: 'error', rate: 0.5, ms: 500 }, 'journal'],
      [{ at, cut: 'node', ms: 500 }, 'journal'],
      [{ at, jump: 3_000 }, 'clock'],
      [{ at, drift: 'node', ppm: -200, ms: 500 }, 'clock'],
      [{ at, own: 'rateLimited', node: 'node', ms: 500 }, 'model'],
      [{ at, own: 'toolCrash', node: 'node', ms: 500 }, 'tool'],
      [{ at, own: 'somethingNew', node: 'node', ms: 500 }, 'other'],
      [{ at, partition: [['a'], ['b']], ms: 500 }, 'other'],
    ] as const;
    for (const [fault, group] of cases) {
      const words = faultWords(fault);
      expect(words.group).toBe(group);
      expect(words.at).toBe(at);
      expect(words.words).not.toBe('');
    }
    expect(faultWords({ at, kill: 'node', restartAfterMs: 2_000 }).words).toBe(
      'The process is killed, and starts again 2 s later',
    );
  });
});
