// Milestone 4, T2: recordings. The oracle is readRun: a recording folded with foldRecording, with
// no journal and no live agent, must give exactly what readRun gives from the journal, at every
// seq of every run in the tree.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  agentHash,
  foldRecording,
  record,
  recordedAgents,
  type Recording,
} from '../../src/evals/index.ts';
import {
  agent,
  delegate,
  readRun,
  tool,
  type Agent,
  type RunEvent,
  type Tool,
} from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';
import { ANALYST_RUN, APPROVAL_WAIT_MS, incident, RUN_ID } from './helpers.ts';

const kits: TestKit[] = [];

function newKit(): TestKit {
  const kit = createTestKit();
  kits.push(kit);
  return kit;
}

afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

describe('record and foldRecording', () => {
  it('fold a two-level run with an approval to the timeline readRun gives, at every seq', async () => {
    const tree = await incident(newKit());
    expect(tree.report?.outcome).toBe('completed');
    const recording = await record([tree.triage, tree.analyst], RUN_ID);

    expect(recording.format).toBe(1);
    expect(recording.root).toEqual({ agent: 'triage', runId: RUN_ID });
    expect(recording.agents.map((a) => a.name)).toEqual(['triage', 'log-analyst']);
    expect(recording.runs.map((r) => [r.agent, r.runId])).toEqual([
      ['triage', RUN_ID],
      ['log-analyst', ANALYST_RUN],
    ]);

    const live = { triage: tree.triage, 'log-analyst': tree.analyst } as Record<string, Agent>;
    for (const run of recording.runs) {
      const agentOf = live[run.agent] as Agent;
      const whole = await readRun(agentOf, run.runId);
      expect(run.events).toStrictEqual(whole.events);
      for (let seq = 0; seq <= whole.events.length; seq++) {
        expect(foldRecording(recording, run.runId, seq), `${run.runId} at ${String(seq)}`).toEqual(
          await readRun(agentOf, run.runId, { upTo: seq }),
        );
      }
      expect(foldRecording(recording, run.runId)).toEqual(whole);
    }

    // What the tree is meant to hold: the approval, decided after its wait, and the failed attempt
    // with when it failed, both as the journal has them.
    const root = foldRecording(recording, RUN_ID);
    const page = root.steps[3]?.tools[0];
    expect(page?.approval?.decision).toMatchObject({ approved: true, by: 'tester' });
    const asked = page?.approval?.requestedAt ?? 0;
    expect((page?.approval?.decision?.decidedAt ?? 0) - asked).toBe(APPROVAL_WAIT_MS);
    expect(root.steps[2]?.attempts).toEqual([
      { seq: expect.any(Number) as never, error: expect.any(Object) as never, failedAt: 0 },
    ]);
    expect(root.steps[1]?.tools[0]?.subRun).toEqual({ agent: 'log-analyst', runId: ANALYST_RUN });
  });

  it('survive JSON.stringify and JSON.parse unchanged', async () => {
    const tree = await incident(newKit());
    const recording = await record([tree.triage, tree.analyst], RUN_ID);
    const copy = JSON.parse(JSON.stringify(recording)) as Recording;
    expect(copy).toStrictEqual(recording);
    expect(foldRecording(copy, RUN_ID)).toEqual(foldRecording(recording, RUN_ID));
  });

  it('refuse a format foldRecording doesn’t know, plainly', async () => {
    const tree = await incident(newKit());
    const recording = await record([tree.triage], RUN_ID);
    const later = { ...recording, format: 2 } as unknown as Recording;
    expect(() => foldRecording(later, RUN_ID)).toThrow(
      new TypeError('foldRecording: this Steadfast reads recordings of format 1, not 2'),
    );
    expect(() => recordedAgents(later)).toThrow(/format 1, not 2/);
    expect(() => foldRecording({} as Recording, RUN_ID)).toThrow(/format 1, not undefined/);
  });

  it('take the root as the first agent, and find its sub-agents through its delegations', async () => {
    const tree = await incident(newKit());
    const withAnalyst = await record([tree.triage, tree.analyst], RUN_ID);
    // The list is a case's agents, as the harness has them: only the root's tree is recorded.
    const other = agent({
      name: 'other',
      model: scriptedModel([]),
      system: 'Never runs.',
      persistence: tree.persistence,
    });
    expect(await record([tree.triage, other], RUN_ID)).toStrictEqual(withAnalyst);
    expect(await record([tree.triage], RUN_ID)).toStrictEqual(withAnalyst);
  });
});

describe('record and the agent’s hash', () => {
  it('refuses an agent whose hash doesn’t match its journal', async () => {
    const tree = await incident(newKit());
    const changed = agent({
      name: 'triage',
      model: tree.triage.model,
      system: `${tree.triage.system} Be brief.`,
      tools: tree.triage.tools,
      budget: tree.triage.budget,
      persistence: tree.persistence,
    });
    await expect(record([changed], RUN_ID)).rejects.toThrow(
      `record: agent "triage" has changed since run ${RUN_ID}: its journal has hash ` +
        `${agentHash(tree.triage)}, and the agent's is ${agentHash(changed)}. Pass ` +
        '{ unchecked: true } to record it anyway, marked unchecked.',
    );

    // Told to, it records the agent as it is now, marked unchecked. The analyst didn't change.
    const recording = await record([changed], RUN_ID, { unchecked: true });
    expect(recording.agents.map((a) => [a.name, a.unchecked, a.hash])).toEqual([
      ['triage', true, agentHash(changed)],
      ['log-analyst', undefined, agentHash(tree.analyst)],
    ]);
    expect(recording.agents[0]?.system).toBe(changed.system);
  });

  it('marks a journal’s agent checked when its hash matches', async () => {
    const tree = await incident(newKit());
    const recording = await record([tree.triage], RUN_ID);
    for (const spec of recording.agents) expect(spec.unchecked).toBeUndefined();
    expect(recording.agents.map((a) => a.hash)).toEqual([
      agentHash(tree.triage),
      agentHash(tree.analyst),
    ]);
  });
});

/** Events as a journal from before milestone 4 holds them: no agentHash and no failedAt. */
const OLD_EVENTS: readonly RunEvent[] = [
  {
    type: 'runStarted',
    agent: 'triage',
    model: 'scripted',
    input: 'Checkout is down.',
    startedAt: 0,
  },
  {
    type: 'attemptFailed',
    step: 1,
    target: { kind: 'model' },
    error: { message: 'Rate limited (429)' },
  },
  {
    type: 'modelResponded',
    step: 1,
    response: {
      text: 'A bad deploy.',
      toolCalls: [],
      stop: 'endTurn',
      usage: { inputTokens: 10, outputTokens: 5 },
      model: 'scripted',
      raw: [{ type: 'text', text: 'A bad deploy.' }],
    },
  },
  { type: 'runFinished', outcome: 'completed', text: 'A bad deploy.' },
];

describe('a journal from before milestone 4', () => {
  it('still folds and records, as unchecked', async () => {
    const persistence = inMemoryPersistence({ clock: () => 42 });
    const triage = agent({
      name: 'triage',
      model: scriptedModel([]),
      system: 'You triage production incidents.',
      persistence,
    });
    await persistence.journal.append(
      triage.persistenceId(RUN_ID),
      0,
      OLD_EVENTS.map((event) => ({ event, version: 1, tags: [] })),
    );

    const read = await readRun(triage, RUN_ID);
    expect(read.state.outcome).toBe('completed');
    expect(read.steps[0]?.attempts).toEqual([{ seq: 2, error: { message: 'Rate limited (429)' } }]);

    const recording = await record([triage], RUN_ID);
    expect(recording.agents).toEqual([
      expect.objectContaining({ name: 'triage', unchecked: true, hash: agentHash(triage) }),
    ]);
    expect(recording.runs[0]?.events.map((e) => e.event)).toStrictEqual(OLD_EVENTS);
    expect(foldRecording(recording, RUN_ID)).toEqual(read);
  });
});

// A type, not an interface, so it's a JsonValue.
type PageInput = { readonly team: string };

describe('recordedAgents', () => {
  it('are stand-ins with the recorded specs, which can’t call a model or a tool', async () => {
    const tree = await incident(newKit());
    const recording = await record([tree.triage], RUN_ID);
    const [triage, analyst] = recordedAgents(recording);
    expect(triage?.name).toBe('triage');
    expect(analyst?.name).toBe('log-analyst');
    // The same fingerprint, so a fold through one asks what the live agent asked.
    expect(triage && agentHash(triage)).toBe(agentHash(tree.triage));
    expect(analyst && agentHash(analyst)).toBe(agentHash(tree.analyst));
    expect(triage?.budget).toEqual(tree.triage.budget);
    expect(triage?.tools.find((t) => t.name === 'ask_log_analyst')?.delegatesTo).toBe(analyst);
    expect(recordedAgents(recording)[0]).toBe(triage);

    const signal = new AbortController().signal;
    await expect(
      triage?.model.call({ system: '', transcript: [], tools: [] }, { signal }),
    ).rejects.toThrow("scripted is from a recording, and can't be called");
    const page = triage?.tools.find((t) => t.name === 'page_oncall') as Tool;
    expect(page.needsApproval).toBe(true);
    await expect(
      page.run({}, { runId: RUN_ID, callId: 'c', idempotencyKey: 'k', signal }),
    ).rejects.toThrow("page_oncall is from a recording, and can't run");
    await expect(triage?.persistence.journal.append('x', 0, [])).rejects.toThrow(
      "a recording's agents can't run",
    );
    await expect(triage?.persistence.journal.read('x', 1, 10)).resolves.toEqual([]);
    await expect(triage?.persistence.journal.readByTag('t', 0, 10)).resolves.toEqual([]);
  });

  it('keep what the spec says about approval and its timeout', async () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const byInput: Tool = tool<PageInput, null>({
      name: 'page',
      description: 'Pages a team.',
      input: { type: 'object' },
      needsApproval: (input) => input.team === 'payments',
      approvalTimeoutMs: 60_000,
      run: () => Promise.resolve(null),
    });
    const sub = agent({ name: 'sub', model: scriptedModel([]), system: 's', persistence });
    const root = agent({
      name: 'root',
      model: scriptedModel([]),
      system: 'r',
      tools: [
        byInput,
        delegate(sub, { description: 'Asks sub.', needsApproval: true, approvalTimeoutMs: 5_000 }),
      ],
      persistence,
    });
    const recording = await record([root], 'r1');
    expect(recording.agents[0]?.tools).toEqual([
      expect.objectContaining({
        name: 'page',
        needsApproval: 'byInput',
        approvalTimeoutMs: 60_000,
      }),
      expect.objectContaining({
        name: 'sub',
        needsApproval: true,
        approvalTimeoutMs: 5_000,
        delegatesTo: 'sub',
      }),
    ]);
    const [standIn] = recordedAgents(recording);
    expect(standIn?.tools.map((t) => [t.needsApproval, t.approvalTimeoutMs])).toEqual([
      [true, 60_000],
      [true, 5_000],
    ]);
    // An agent with no run yet records an empty journal, and is nothing to check.
    expect(recording.runs).toEqual([{ agent: 'root', runId: 'r1', events: [] }]);
    expect(recording.agents.map((a) => a.unchecked)).toEqual([undefined, undefined]);
    expect(foldRecording(recording, 'r1').state.phase).toBe('new');
  });
});

describe('bad arguments', () => {
  it('record throws at once', () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const a = agent({ name: 'a', model: scriptedModel([]), system: 's', persistence });
    expect(() => record([], RUN_ID)).toThrow(TypeError);
    expect(() => record([{} as Agent], RUN_ID)).toThrow(/made by agent\(\)/);
    expect(() => record([a], '')).toThrow(/runId/);
    expect(() => record([a], RUN_ID, null as never)).toThrow(/options must be an object/);
    expect(() => record([a], RUN_ID, { other: 1 } as never)).toThrow(/unknown option "other"/);
    expect(() => record([a], RUN_ID, { unchecked: 'yes' } as never)).toThrow(/boolean/);
  });

  it('record rejects two different agents of one name in a tree', async () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const sub = (system: string) =>
      agent({ name: 'sub', model: scriptedModel([]), system, persistence });
    const root = agent({
      name: 'root',
      model: scriptedModel([]),
      system: 'r',
      tools: [
        delegate(sub('one'), { name: 'one', description: 'One.' }),
        delegate(sub('two'), { name: 'two', description: 'Two.' }),
      ],
      persistence,
    });
    await expect(record([root], 'r1')).rejects.toThrow(
      'record: two different agents in the tree are named "sub"',
    );
  });

  it('foldRecording throws for a run, an upTo or events it can’t fold', async () => {
    const tree = await incident(newKit());
    const recording = await record([tree.triage], RUN_ID);
    const length = recording.runs[0]?.events.length ?? 0;
    expect(() => foldRecording(recording, 'nope')).toThrow(
      'foldRecording: the recording has no run nope',
    );
    expect(() => foldRecording(recording, '')).toThrow(/runId/);
    expect(() => foldRecording(recording, RUN_ID, -1)).toThrow(TypeError);
    expect(() => foldRecording(recording, RUN_ID, length + 1)).toThrow(
      new RangeError(
        `foldRecording: run ${RUN_ID} ends at event ${String(length)}, before ${String(length + 1)}`,
      ),
    );
    const [first, , ...rest] = recording.runs[0]?.events ?? [];
    const gap = {
      ...recording,
      runs: [{ agent: 'triage', runId: RUN_ID, events: [first, ...rest] }],
    } as Recording;
    expect(() => foldRecording(gap, RUN_ID)).toThrow(`run ${RUN_ID} skips from event 1 to 3`);
    const stranger = { ...recording, runs: [{ agent: 'nobody', runId: 'x', events: [] }] };
    expect(() => foldRecording(stranger, 'x')).toThrow(/agent "nobody", which it lacks/);
  });

  it('a malformed recording is refused', () => {
    const base = { format: 1, root: { agent: 'a', runId: 'r' }, agents: [], runs: [] };
    const bad = (value: unknown) => () => foldRecording(value as Recording, 'r');
    expect(bad(null)).toThrow('foldRecording: a recording must be an object');
    expect(bad({ ...base, root: null })).toThrow(/root is missing/);
    expect(bad({ ...base, agents: {} })).toThrow(/agents must be an array/);
    expect(bad({ ...base, runs: {} })).toThrow(/runs must be an array/);
    expect(bad({ ...base, runs: [{ agent: 'a' }] })).toThrow(/each run needs/);
    expect(bad({ ...base, runs: [null] })).toThrow(/each run needs/);
    const delegating = (to: string) => ({
      name: 'a',
      model: 'm',
      hash: '0',
      system: 's',
      budget: { maxSteps: 1, maxAttemptsPerStep: 1, maxDepth: 1 },
      tools: [
        {
          name: 'ask',
          description: 'Asks.',
          input: { type: 'object' },
          idempotent: false,
          timeoutMs: 1,
          needsApproval: false,
          delegatesTo: to,
        },
      ],
    });
    expect(() => recordedAgents({ ...base, agents: [delegating('b')] } as never)).toThrow(
      /ask delegates to "b", which it lacks/,
    );
    expect(() => recordedAgents({ ...base, agents: [delegating('a')] } as never)).toThrow(
      /agent "a" delegates to itself/,
    );
  });
});
