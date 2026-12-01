import { describe, expect, it } from 'vitest';
import { ModelError, type ModelRequest } from '@kylewillett/steadfast';
import { pacedModels, paceOf, PACE_MS, sleep } from '../../examples/cluster/model.ts';
import { TRIAGE } from '../../examples/incident-triage/incident/script.ts';
import { INPUT, TRIAGE_SYSTEM } from '../../examples/incident-triage/incident/agents.ts';

const request: ModelRequest = {
  system: TRIAGE_SYSTEM,
  transcript: [{ role: 'user', text: INPUT }],
  tools: [],
};

describe("the cluster example's paced model", () => {
  it('answers by the step a call is for, the same on any node and any number of times', async () => {
    const waits: number[] = [];
    const started: string[] = [];
    const options = {
      pace: 1,
      wait: (ms: number) => {
        waits.push(ms);
        return Promise.resolve();
      },
      onStart: (call: { runId: string; step: number }) => {
        started.push(`${call.runId}:${String(call.step)}`);
        return Promise.resolve();
      },
    };
    const one = pacedModels(options);
    const other = pacedModels(options);
    const signal = new AbortController().signal;
    const third = await one.triage.call(request, { signal, runId: 'incident-7', step: 3 });
    const again = await other.triage.call(request, { signal, runId: 'incident-7', step: 3 });
    expect(third).toEqual(TRIAGE[2]);
    expect(again).toEqual(third);
    expect(started).toEqual(['incident-7:3', 'incident-7:3']);
    expect(waits[0]).toBe(waits[1]);
  });

  it('refuses a call with no step, or past its script', async () => {
    const { analyst } = pacedModels({ pace: 1, wait: () => Promise.resolve() });
    const signal = new AbortController().signal;
    await expect(analyst.call(request, { signal })).rejects.toBeInstanceOf(ModelError);
    await expect(analyst.call(request, { signal, runId: 'r', step: 4 })).rejects.toThrow(
      'no answer for step 4',
    );
  });

  it('paces each call from one to four seconds, scaled', () => {
    const paces = Array.from({ length: 200 }, (_, i) =>
      paceOf('triage', `incident-${String(i)}`, 1, 1),
    );
    expect(Math.min(...paces)).toBeGreaterThanOrEqual(PACE_MS.min);
    expect(Math.max(...paces)).toBeLessThanOrEqual(PACE_MS.max);
    expect(new Set(paces).size).toBeGreaterThan(100);
    const full = paceOf('triage', 'incident-1', 2, 1);
    expect(Math.abs(paceOf('triage', 'incident-1', 2, 0.1) - full * 0.1)).toBeLessThanOrEqual(1);
  });

  it('stops waiting when the call is stopped', async () => {
    const stopped = new AbortController();
    const waiting = sleep(60_000, stopped.signal);
    stopped.abort();
    await expect(waiting).rejects.toBeInstanceOf(ModelError);
    await expect(sleep(1, stopped.signal)).rejects.toBeInstanceOf(ModelError);
    await expect(sleep(1, new AbortController().signal)).resolves.toBeUndefined();
  });
});
