// Milestone 6, T6: milestone 4's open question 12, settled before 1.0 (0028). A scripted call's
// default id was `<name>_1` whichever step it was in, so a run that called one tool in two steps
// had two calls with one id, and its recording failed `stableIdempotencyKeys` at seed 1 with no
// faults. The default is `<name>_<step>_<n>` now, which is unique within the run.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { describe, expect, it } from 'vitest';
import { record, type Recording } from '../../src/evals/index.ts';
import { rehearseRun } from '../../src/evals/rehearse-run.ts';
import { agent, startRun, tool, type Agent, type Model } from '../../src/index.ts';
import { callTool, say, scriptedModel } from '../../src/testkit/index.ts';

const RUN_ID = 'ids-1';

/** An agent that reads two logs, one a step, with `model`, on a persistence of its own. */
function reader(model: Model, clock?: () => number): Agent {
  const readLog = tool<{ service: string }, string>({
    name: 'read_log',
    description: 'Reads a service’s log.',
    input: { type: 'object', properties: { service: { type: 'string' } } },
    idempotent: true,
    run: ({ service }) => Promise.resolve(`${service}: ok`),
  });
  return agent({
    name: 'reader',
    model,
    system: 'You read logs.',
    tools: [readLog],
    persistence: inMemoryPersistence(clock === undefined ? {} : { clock }),
    ...(clock === undefined ? {} : { clock }),
  });
}

/** Two steps that each call `read_log`, with the ids given, or the defaults. */
function script(ids: readonly [string, string] | undefined) {
  const opts = (i: 0 | 1) => (ids === undefined ? {} : { id: ids[i] });
  return [
    callTool('read_log', { service: 'checkout' }, opts(0)),
    callTool('read_log', { service: 'payments' }, opts(1)),
    say('Both logs are fine.'),
  ];
}

async function recorded(ids?: readonly [string, string]): Promise<Recording> {
  const kit = createTestKit();
  try {
    const a = reader(scriptedModel(script(ids)), () => kit.scheduler.now());
    const handle = startRun(kit.system, a, RUN_ID, { input: 'Check the logs.' });
    await kit.settle();
    expect((await handle.done).outcome).toBe('completed');
    return await record([a], RUN_ID);
  } finally {
    await kit.shutdown();
  }
}

function callIdsOf(recording: Recording): string[] {
  return recording.runs.flatMap((r) =>
    r.events.flatMap((e) => {
      const event = e.event as { type: string; response?: { toolCalls: { id: string }[] } };
      return event.type === 'modelResponded'
        ? (event.response?.toolCalls ?? []).map((c) => c.id)
        : [];
    }),
  );
}

async function violationsAtSeedOne(recording: Recording) {
  const scenario = rehearseRun({ recording, agents: [reader(scriptedModel([]))], faults: {} });
  const run = await scenario.run({ seed: 1, plan: [] });
  return run.violations;
}

describe('scripted call ids', () => {
  it('default to the step, so one tool called in two steps has two ids', async () => {
    expect(callIdsOf(await recorded())).toEqual(['read_log_1_1', 'read_log_2_1']);
  });

  it('keep an id given by hand', async () => {
    expect(callIdsOf(await recorded(['toolu_a', 'toolu_b']))).toEqual(['toolu_a', 'toolu_b']);
  });

  it('give a recording that passes stableIdempotencyKeys at seed 1 with no faults', async () => {
    expect(await violationsAtSeedOne(await recorded())).toEqual([]);
  });

  // What 0.4's default ids gave: the same id in both steps, which the invariant rightly fails.
  it('as they were, failed stableIdempotencyKeys at seed 1 with no faults', async () => {
    const violations = await violationsAtSeedOne(await recorded(['read_log_1', 'read_log_1']));
    expect(violations.map((v) => v.invariant)).toContain('stableIdempotencyKeys');
  });
});
