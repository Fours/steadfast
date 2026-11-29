// The eval harness (milestone 4, T5, decision 0018): replay mode scores each case from its
// recording with no model calls, live mode runs and records each case, a killed live eval resumes
// on SQLite with no model call repeated, and a case that throws never stops the rest, unless its
// error is one every case would hit.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { sqlitePersistence } from '@kylewillett/troupe/persistence/sqlite';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { caseAgents } from '../../examples/incident-triage/evals/cases.ts';
import type { IncidentScores } from '../../examples/incident-triage/evals/eval-cases.ts';
import {
  evaluate,
  replay,
  report,
  type AgentEnv,
  type EvalCase,
  type EvalResults,
  type LiveEvalOptions,
} from '../../src/evals/index.ts';
import { ModelError, type Model } from '../../src/index.ts';
import { VERSION } from '../../src/version.ts';
import { cases, drive, stepModels, type Call } from './eval-helpers.ts';

const kits: TestKit[] = [];
function kit(): TestKit {
  const k = createTestKit();
  kits.push(k);
  return k;
}
afterEach(async () => {
  await Promise.all(kits.splice(0).map((k) => k.shutdown()));
});

/** `c` with no `key`, as a case that never had it. */
function without(c: EvalCase<IncidentScores>, key: 'recording' | 'approve') {
  return Object.fromEntries(
    Object.entries(c).filter(([k]) => k !== key),
  ) as unknown as EvalCase<IncidentScores>;
}

/** A case whose agents' models are counted, so a test can say none was called. */
function counted(c: EvalCase<IncidentScores>, called: string[]): EvalCase<IncidentScores> {
  return {
    ...c,
    agents: (env: AgentEnv) =>
      c.agents({
        ...env,
        model: (agent): Model => {
          const model = env.model(agent);
          return {
            name: model.name,
            call: (request, options) => {
              called.push(agent);
              return model.call(request, options);
            },
          };
        },
      }),
  };
}

function live(k: TestKit, model: LiveEvalOptions['model'], id = 'eval-1') {
  const clock = () => k.scheduler.now();
  return {
    mode: 'live',
    id,
    system: k.system,
    scheduler: k.scheduler,
    model,
    persistence: inMemoryPersistence({ clock }),
  } as const;
}

describe('replay mode', () => {
  it('scores each case from its recording, with no model calls', async () => {
    const called: string[] = [];
    const results = await evaluate(
      cases().map((c) => counted(c, called)),
      { mode: 'replay' },
    );
    expect(called).toEqual([]);
    expect(results.config).toEqual({ steadfast: VERSION, mode: 'replay' });
    for (const c of results.cases) {
      expect(c.outcome).toEqual({ kind: 'matched' });
      expect(c.scores).toEqual({
        completed: true,
        namesCause: true,
        pageAsDecided: true,
        steps: 5,
      });
      expect(c.ending?.outcome).toBe('completed');
      expect(c.usage?.inputTokens).toBeGreaterThan(0);
      expect(c.agents).toEqual(c.recorded);
    }
  });

  it('reports a case that left its recording with its step and reason, and doesn’t score it', async () => {
    const results = await evaluate(cases('round-metrics'), { mode: 'replay' });
    for (const c of results.cases) {
      expect(c.scores).toBeUndefined();
      expect(c.outcome).toMatchObject({
        kind: 'diverged',
        runId: 'incident-4211',
        step: 2,
        via: [],
        reason: {
          kind: 'toolResult',
          tool: 'query_metrics',
          message: 'query_metrics returned a different result',
        },
      });
    }
    const text = report(results);
    expect(text).toContain(
      '**4211-approved** left its recording at step 2: query_metrics returned a different result. ' +
        'It needs recording again, with a live run.',
    );
    expect(text.trimEnd().split('\n').at(-1)).toBe('3 to record again, 0 failures');
  });

  it('records a scorer that throws as an error, and the rest still run', async () => {
    const [first, ...rest] = cases();
    const broken = {
      ...(first as EvalCase<IncidentScores>),
      score: () => {
        throw new Error('scorer broke');
      },
    };
    const results = await evaluate([broken, ...rest], { mode: 'replay' });
    expect(results.cases.map((c) => c.outcome.kind)).toEqual(['error', 'matched', 'matched']);
    expect(results.cases[0]?.outcome).toEqual({ kind: 'error', message: 'scorer broke' });
  });

  it('records a score that isn’t numbers and booleans as an error', async () => {
    const [first] = cases();
    const scoring = (score: unknown) => ({
      ...(first as EvalCase<IncidentScores>),
      score: () => score as IncidentScores,
    });
    const results = await evaluate([scoring(null)], { mode: 'replay' });
    expect(results.cases[0]?.outcome).toEqual({
      kind: 'error',
      message: 'score must return an object of numbers and booleans',
    });
    const nan = await evaluate([scoring({ steps: Number.NaN })], { mode: 'replay' });
    expect(nan.cases[0]?.outcome).toMatchObject({ message: /steps is NaN/ });
  });

  it('doesn’t run a case with no recording', async () => {
    const [first] = cases();
    const only = without(first as EvalCase<IncidentScores>, 'recording');
    const results = await evaluate([only], { mode: 'replay' });
    expect(results.cases[0]?.outcome).toEqual({
      kind: 'notRun',
      message: 'it has no recording to replay',
    });
  });

  it('rehearses each matched case on the seeds it’s given', async () => {
    const results = await evaluate(cases().slice(0, 1), {
      mode: 'replay',
      rehearse: { seeds: { from: 1, count: 20 } },
    });
    expect(results.config.rehearse).toEqual({ from: 1, count: 20 });
    expect(results.cases[0]?.rehearsal).toMatchObject({ from: 1, seeds: 20, failures: [] });
  });

  it('survives JSON as it is', async () => {
    const results = await evaluate(cases('round-metrics').slice(0, 1), { mode: 'replay' });
    expect(JSON.parse(JSON.stringify(results))).toEqual(results);
  });
});

describe('live mode', () => {
  it('runs and records each case, and each new recording replays to a match', async () => {
    const k = kit();
    const calls: Call[] = [];
    const done = evaluate(cases(), { ...live(k, stepModels(calls)), concurrency: 3 });
    await drive(k, done);
    const results = await done;
    expect(results.config).toEqual({
      steadfast: VERSION,
      mode: 'live',
      id: 'eval-1',
      concurrency: 3,
    });
    for (const c of results.cases) {
      expect(c.outcome).toEqual({ kind: 'finished', runId: `eval-1-${c.name}` });
      expect(c.scores).toEqual({
        completed: true,
        namesCause: true,
        pageAsDecided: true,
        steps: 5,
      });
      const recording = c.recording;
      if (recording === undefined) throw new Error(`${c.name} has no recording`);
      expect(recording.root.runId).toBe(`eval-1-${c.name}`);
      expect((await replay(recording, caseAgents())).kind).toBe('matched');
    }
    // Five triage steps and three analyst steps a case, each called once.
    expect(calls).toHaveLength(3 * 8);
  });

  it('resumes a killed eval on SQLite, with no model call repeated', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steadfast-eval-'));
    try {
      const path = join(dir, 'eval.db');
      const calls: Call[] = [];
      // The first process: case 1 finishes, and case 2 is killed while its page waits for a
      // person, after its step 4 answer is journaled.
      const first = kit();
      const db1 = sqlitePersistence({ path, clock: () => first.scheduler.now() });
      const killAt = (c: Call) => c.case === '4211-denied' && c.step === 4;
      const killed = evaluate(cases(), {
        ...live(first, stepModels(calls)),
        persistence: db1,
      });
      await drive(first, killed, () => calls.some(killAt));
      await first.advance(1_000);
      const stoppedAt = first.scheduler.now();
      await first.shutdown();
      db1.close();
      expect(calls.filter((c) => c.case === '4211-timed-out')).toEqual([]);

      // The second, on the same file, a little later.
      const second = kit();
      await second.advance(stoppedAt + 5_000);
      const db2 = sqlitePersistence({ path, clock: () => second.scheduler.now() });
      const before = calls.length;
      const resumed = evaluate(cases(), { ...live(second, stepModels(calls)), persistence: db2 });
      await drive(second, resumed);
      const results = await resumed;
      db2.close();

      const again = calls.slice(before);
      expect(again.filter((c) => c.case === '4211-approved')).toEqual([]);
      expect(again.filter((c) => c.case === '4211-denied')).toEqual([
        { case: '4211-denied', agent: 'triage', runId: 'eval-1-4211-denied', step: 5 },
      ]);
      const keys = calls.map((c) => `${c.runId}#${String(c.step)}`);
      expect(new Set(keys).size).toBe(keys.length);
      for (const c of results.cases) {
        expect(c.outcome.kind).toBe('finished');
        expect(c.scores).toEqual({
          completed: true,
          namesCause: true,
          pageAsDecided: true,
          steps: 5,
        });
      }
      // The wait the journal held was decided after the kill, as the case says: denied.
      expect(results.cases[1]?.ending?.text).toMatch(/the page was denied/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records a case that throws with its error, and still runs the rest', async () => {
    const k = kit();
    const [first, ...rest] = cases();
    const broken = {
      ...(first as EvalCase<IncidentScores>),
      agents: () => {
        throw new Error('no agents today');
      },
    };
    const done = evaluate([broken, ...rest], live(k, stepModels([])));
    await drive(k, done);
    const results = await done;
    expect(results.cases.map((c) => c.outcome.kind)).toEqual(['error', 'finished', 'finished']);
    expect(results.cases[0]?.outcome).toEqual({ kind: 'error', message: 'no agents today' });
    expect(results.stopped).toBeUndefined();
  });

  it('stops after the cases in flight on an error every case would hit', async () => {
    const k = kit();
    const calls: Call[] = [];
    const answer = stepModels(calls);
    const rejected = new ModelError('Invalid API key (401)', {
      retryable: false,
      cause: { status: 401 },
    });
    const model = (caseName: string, agent: string): Model =>
      caseName === '4211-approved'
        ? { name: 'scripted', call: () => Promise.reject(rejected) }
        : answer(caseName, agent);
    const done = evaluate(cases(), { ...live(k, model), concurrency: 2 });
    await drive(k, done);
    const results: EvalResults<IncidentScores> = await done;
    expect(results.stopped).toEqual({ case: '4211-approved', message: 'Invalid API key (401)' });
    expect(results.cases.map((c) => c.outcome.kind)).toEqual(['error', 'finished', 'notRun']);
    expect(results.cases[0]?.outcome).toMatchObject({ stoppedEval: true });
    expect(results.cases[1]?.scores?.completed).toBe(true);
    expect(calls.some((c) => c.case === '4211-timed-out')).toBe(false);
    expect(report(results)).toContain("Stopped early on case 4211-approved's error");
  });

  it('doesn’t stop on an error only one case hits', async () => {
    const k = kit();
    const answer = stepModels([]);
    const refused = new ModelError('Prompt is too long (400)', {
      retryable: false,
      cause: { status: 400 },
    });
    const model = (caseName: string, agent: string): Model =>
      caseName === '4211-approved'
        ? { name: 'scripted', call: () => Promise.reject(refused) }
        : answer(caseName, agent);
    const done = evaluate(cases(), live(k, model));
    await drive(k, done);
    const results = await done;
    expect(results.stopped).toBeUndefined();
    expect(results.cases.map((c) => c.outcome.kind)).toEqual(['finished', 'finished', 'finished']);
    expect(results.cases[0]?.ending?.outcome).toBe('failed');
    expect(results.cases[0]?.scores?.completed).toBe(false);
  });

  it('stops on what a stopOn of its own says would hit every case', async () => {
    const k = kit();
    const answer = stepModels([]);
    const model = (caseName: string, agent: string): Model =>
      caseName === '4211-approved'
        ? { name: 'scripted', call: () => Promise.reject(new Error('quota used up')) }
        : answer(caseName, agent);
    const done = evaluate(cases(), {
      ...live(k, model),
      stopOn: (error) => error instanceof Error && /quota/.test(error.message),
    });
    await drive(k, done);
    const results = await done;
    expect(results.stopped).toEqual({ case: '4211-approved', message: 'quota used up' });
    expect(results.cases.map((c) => c.outcome.kind)).toEqual(['error', 'notRun', 'notRun']);
  });

  it('decides nothing for a case with no approve, so its page times out', async () => {
    const k = kit();
    const [first] = cases();
    const undecided = without(first as EvalCase<IncidentScores>, 'approve');
    const done = evaluate([undecided], live(k, stepModels([])));
    await drive(k, done);
    const results = await done;
    expect(results.cases[0]?.ending?.text).toMatch(/the page was denied/);
    expect(results.cases[0]?.scores?.pageAsDecided).toBe(false);
  });
});

describe('options', () => {
  it('throws at once for bad cases or options', () => {
    const [c] = cases();
    const k = kit();
    expect(() => evaluate([], { mode: 'replay' })).toThrow(/non-empty array/);
    expect(() => evaluate([c] as never, null as never)).toThrow(/options object/);
    expect(() => evaluate([null] as never, { mode: 'replay' })).toThrow(/an object/);
    expect(() => evaluate([{ ...c, score: 1 }] as never, { mode: 'replay' })).toThrow(/score/);
    expect(() => evaluate([{ ...c, input: 1 }] as never, { mode: 'replay' })).toThrow(/input/);
    expect(() => evaluate([{ ...c, approve: 1 }] as never, { mode: 'replay' })).toThrow(/approve/);
    expect(() => evaluate([c] as never, { mode: 'replay', assume: 'system' } as never)).toThrow(
      /assume/,
    );
    expect(() => evaluate([c] as never, { mode: 'replay', rehearse: 1 } as never)).toThrow(
      /rehearse must be an object/,
    );
    expect(() =>
      evaluate([c] as never, {
        mode: 'replay',
        rehearse: { seeds: { from: 1, count: 1 }, maxFailures: 0 },
      }),
    ).toThrow(/maxFailures/);
    expect(() =>
      evaluate([c] as never, { ...live(k, stepModels([])), system: null } as never),
    ).toThrow(/actor system/);
    expect(() =>
      evaluate([c] as never, { ...live(k, stepModels([])), scheduler: {} } as never),
    ).toThrow(/scheduler/);
    expect(() =>
      evaluate([c] as never, { ...live(k, stepModels([])), persistence: null } as never),
    ).toThrow(/persistence/);
    expect(() =>
      evaluate([c] as never, { ...live(k, stepModels([])), stopOn: true } as never),
    ).toThrow(/stopOn/);
    expect(() => evaluate([c, c] as never, { mode: 'replay' })).toThrow(/two cases are named/);
    expect(() => evaluate([{ ...c, name: 'a b' }] as never, { mode: 'replay' })).toThrow(/name/);
    expect(() => evaluate([c] as never, { mode: 'later' } as never)).toThrow(/mode/);
    expect(() => evaluate([c] as never, { mode: 'replay', speed: 2 } as never)).toThrow(
      /unknown option "speed"/,
    );
    expect(() =>
      evaluate([c] as never, { mode: 'replay', rehearse: { seeds: { from: 0, count: 1 } } }),
    ).toThrow(/rehearse.seeds/);
    expect(() => evaluate([c] as never, { ...live(k, stepModels([])), id: 'a/b' })).toThrow(/id/);
    expect(() => evaluate([c] as never, { ...live(k, stepModels([])), concurrency: 0 })).toThrow(
      /concurrency/,
    );
    expect(() => evaluate([c] as never, { ...live(k, 'gpt' as never) })).toThrow(/model/);
  });
});
