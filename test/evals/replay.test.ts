// Milestone 4, T3: replay against a changed agent. The recording is incident 4211's: a two-level
// tree with an approval, a rate-limited model call and a sub-run. Each test changes one thing about
// the agents and checks that the replay leaves the recording where, and why, it should.

import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { inMemoryPersistence, type StandardSchemaV1 } from '@kylewillett/troupe/persistence';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ANALYST_AGENT,
  ANALYST_SYSTEM,
  DEADLINE_MS,
  TRIAGE_SYSTEM,
} from '../../examples/incident-triage/incident/agents.ts';
import { incidentTools, type Tools } from '../../examples/incident-triage/incident/tools.ts';
import { record, replay, type Recording, type ReplayResult } from '../../src/evals/index.ts';
import {
  agent,
  delegate,
  tool,
  type Budget,
  type JsonValue,
  type Model,
  type RunEvent,
  type Tool,
} from '../../src/index.ts';
import { callTool, say, scriptedModel, type ScriptEntry } from '../../src/testkit/index.ts';
import { startRun, type RunHandle } from '../../src/index.ts';
import { ANALYST_RUN, incident, RUN_ID } from './helpers.ts';

const kits: TestKit[] = [];
afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

/** Incident 4211, recorded once for every test: approved after a wait, rate limited at step 3. */
let recording: Recording;
beforeAll(async () => {
  const kit = createTestKit();
  const tree = await incident(kit);
  recording = await record([tree.triage, tree.analyst], RUN_ID);
  await kit.shutdown();
});

/** A model replay must never call: it throws, and counts how often it was asked. */
function throwingModel(name: string): Model & { calls: number } {
  const model = {
    name,
    calls: 0,
    call() {
      model.calls += 1;
      return Promise.reject(new Error(`${name} was called during a replay`));
    },
  };
  return model;
}

interface Changes {
  readonly triageSystem?: string;
  readonly analystSystem?: string;
  readonly tools?: (tools: Tools) => Partial<Tools>;
  /** The triage agent's tools, given its usual three, in order. */
  readonly triageTools?: (tools: readonly Tool[]) => readonly Tool[];
  readonly triageBudget?: Budget;
  readonly analystBudget?: Budget;
  readonly triageModel?: string;
}

/** The incident's agents as they are now, with `changes`, on models that throw. */
function agentsWith(changes: Changes = {}) {
  const base = incidentTools();
  const tools: Tools = { ...base, ...changes.tools?.(base) };
  // Its own persistence: the replay must use none of it.
  const persistence = inMemoryPersistence();
  const models = {
    triage: throwingModel(changes.triageModel ?? 'scripted'),
    analyst: throwingModel('scripted'),
  };
  const analyst = agent({
    name: ANALYST_AGENT,
    model: models.analyst,
    system: changes.analystSystem ?? ANALYST_SYSTEM,
    tools: [tools.readLog],
    budget: changes.analystBudget ?? { maxSteps: 10 },
    persistence,
  });
  const usual = [
    tools.queryMetrics,
    tools.pageOncall,
    delegate(analyst, {
      name: 'ask_log_analyst',
      description:
        'Give the log analyst a task, such as "find errors in checkout since 14:00". It reads ' +
        'service logs and says what they show.',
    }),
  ];
  const triage = agent({
    name: 'triage',
    model: models.triage,
    system: changes.triageSystem ?? TRIAGE_SYSTEM,
    tools: changes.triageTools?.(usual) ?? usual,
    budget: changes.triageBudget ?? { maxSteps: 20, maxTokens: 200_000, deadlineMs: DEADLINE_MS },
    persistence,
  });
  return { agents: [triage, analyst] as const, models };
}

/** Events with every time taken out: the journal's timestamps and the clock's fields. */
function untimed(events: readonly { readonly event: RunEvent }[]): JsonValue[] {
  const TIMES = new Set(['startedAt', 'requestedAt', 'decidedAt', 'failedAt', 'deadlineAt']);
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([k, v]) => (TIMES.has(k) ? [] : [[k, strip(v)]])),
    );
  };
  return events.map((e) => strip(e.event) as JsonValue);
}

function diverged(result: ReplayResult) {
  if (result.kind !== 'diverged') {
    throw new Error(`expected the replay to diverge, and it matched`);
  }
  return result;
}

describe('replay of an unchanged agent', () => {
  it('matches at every step, with the same journal but for timestamps', async () => {
    const { agents, models } = agentsWith();
    const result = await replay(recording, agents);
    expect(result.kind).toBe('matched');
    if (result.kind !== 'matched') return;
    expect(result.report).toMatchObject({ runId: RUN_ID, outcome: 'completed' });
    expect(result.assumed).toEqual([]);
    // Every run of the tree, with its sub-run, approval and failed attempt.
    expect(result.recording.runs.map((r) => r.runId)).toEqual([RUN_ID, ANALYST_RUN]);
    for (const [i, run] of recording.runs.entries()) {
      expect(untimed(result.recording.runs[i]?.events ?? []), run.runId).toEqual(
        untimed(run.events),
      );
    }
    const types = recording.runs[0]?.events.map((e) => e.event.type) ?? [];
    expect(types).toContain('attemptFailed');
    expect(types).toContain('approvalDecided');
    expect(result.timeline.events).toEqual(result.recording.runs[0]?.events);
    // The agents' own models were never asked.
    expect(models.triage.calls + models.analyst.calls).toBe(0);
  });
});

/** `t` with its definition changed, as a person editing the tool would change it. */
function changed(t: Tool, change: Partial<Parameters<typeof tool>[0]>): Tool {
  return tool({
    name: t.name,
    description: t.description,
    input: t.input,
    idempotent: t.idempotent,
    timeoutMs: t.timeoutMs,
    needsApproval: t.needsApproval,
    ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
    run: (input, ctx) => t.run(input, ctx),
    ...change,
  });
}

/** A Standard Schema that rejects a log read of more than `max` lines. */
function atMostLines(max: number): StandardSchemaV1<unknown, JsonValue> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) => {
        const lines = (value as { lines?: unknown }).lines;
        return typeof lines === 'number' && lines > max
          ? { issues: [{ message: `at most ${String(max)}`, path: ['lines'] }] }
          : { value: value as JsonValue };
      },
    },
  };
}

describe('replay of a changed agent', () => {
  it('finds a tool that returns another result at the request that departs', async () => {
    const { agents, models } = agentsWith({
      tools: (t) => ({
        queryMetrics: changed(t.queryMetrics, {
          run: async (input, ctx) => {
            const out = (await t.queryMetrics.run(input, ctx)) as { values: number[] };
            return { ...out, values: out.values.map((v) => Math.round(v)) };
          },
        }),
      }),
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 2, via: [] });
    expect(result.reason).toMatchObject({
      kind: 'toolResult',
      message: 'query_metrics returned a different result',
      callId: 'toolu_01',
      tool: 'query_metrics',
      now: { ok: true, output: { values: [0, 0, 0, 0, 0, 0] } },
    });
    // The run as far as it went: step 1's call finished, and nothing of step 2 was answered.
    expect(result.timeline.state.step).toBe(1);
    expect(models.triage.calls + models.analyst.calls).toBe(0);
  });

  it('finds an input the tool’s parse now rejects, in the sub-run, via the step that delegated', async () => {
    const { agents } = agentsWith({
      tools: (t) => ({ readLog: changed(t.readLog, { parse: atMostLines(10) }) }),
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({
      runId: ANALYST_RUN,
      step: 1,
      via: [{ runId: RUN_ID, step: 2 }],
    });
    expect(result.reason).toEqual({
      kind: 'inputRejected',
      message:
        'read_log now rejects the recorded input: Invalid input for read_log: lines: at most 10',
      callId: 'toolu_a1',
      tool: 'read_log',
      error: 'Invalid input for read_log: lines: at most 10',
    });
    // Found before the response was given, so the tool never ran.
    expect(result.timeline.events.map((e) => e.event.type)).toEqual(['runStarted']);
  });

  it('finds a removed tool in the tool specs, or, assuming them, at the call', async () => {
    const without = () =>
      agentsWith({ triageTools: (tools) => tools.filter((t) => t.name !== 'query_metrics') });
    const strict = diverged(await replay(recording, without().agents));
    expect(strict).toMatchObject({ runId: RUN_ID, step: 1 });
    expect(strict.reason).toEqual({
      kind: 'tools',
      message: 'the agent no longer has query_metrics',
      change: 'removed',
      tool: 'query_metrics',
    });

    const assuming = diverged(await replay(recording, without().agents, { assume: ['tools'] }));
    expect(assuming).toMatchObject({ runId: RUN_ID, step: 1, assumed: ['tools'] });
    expect(assuming.reason).toEqual({
      kind: 'toolRemoved',
      message: 'the agent no longer has query_metrics',
      callId: 'toolu_01',
      tool: 'query_metrics',
    });
  });

  it('finds a call that now needs approval', async () => {
    const { agents } = agentsWith({
      tools: (t) => ({ queryMetrics: changed(t.queryMetrics, { needsApproval: true }) }),
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 1 });
    expect(result.reason).toMatchObject({
      kind: 'approvalNeeded',
      callId: 'toolu_01',
      tool: 'query_metrics',
    });
  });

  it('finds a call that no longer needs approval, before it runs', async () => {
    const pages: string[] = [];
    const { agents } = agentsWith({
      tools: () => ({
        pageOncall: changed(incidentTools({ onPage: (team) => pages.push(team) }).pageOncall, {
          needsApproval: false,
          approvalTimeoutMs: undefined,
        } as never),
      }),
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 4 });
    expect(result.reason).toMatchObject({
      kind: 'approvalNotNeeded',
      callId: 'toolu_04',
      tool: 'page_oncall',
    });
    expect(pages).toEqual([]);
  });

  it('finds a budget the recorded run would break', async () => {
    const { agents } = agentsWith({
      triageBudget: { maxSteps: 3, maxTokens: 200_000, deadlineMs: DEADLINE_MS },
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 3 });
    expect(result.reason).toEqual({
      kind: 'budget',
      message: 'the run now stops on its budget: The run reached its budget of 3 model calls.',
      now: { outcome: 'stepsExceeded', text: 'The run reached its budget of 3 model calls.' },
      recorded: {
        outcome: 'completed',
        text: expect.stringContaining('Payments on-call is paged') as never,
      },
    });
  });

  it('finds a changed system prompt at step 1', async () => {
    const { agents } = agentsWith({ triageSystem: `${TRIAGE_SYSTEM} Be brief.` });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 1 });
    expect(result.reason).toEqual({
      kind: 'system',
      message: 'the system prompt has changed',
      recorded: TRIAGE_SYSTEM,
      now: `${TRIAGE_SYSTEM} Be brief.`,
    });
  });

  it('finds a changed tool description at step 1', async () => {
    const { agents } = agentsWith({
      tools: (t) => ({ queryMetrics: changed(t.queryMetrics, { description: 'Metrics.' }) }),
    });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 1 });
    expect(result.reason).toEqual({
      kind: 'tools',
      message: "query_metrics's description has changed",
      change: 'description',
      tool: 'query_metrics',
    });
  });

  it('finds another model at step 1, unless assumed', async () => {
    const result = diverged(await replay(recording, agentsWith({ triageModel: 'other' }).agents));
    expect(result).toMatchObject({ runId: RUN_ID, step: 1 });
    expect(result.reason).toEqual({
      kind: 'model',
      message: 'the model is now other, not scripted',
      recorded: 'scripted',
      now: 'other',
    });
    const assumed = await replay(recording, agentsWith({ triageModel: 'other' }).agents, {
      assume: ['model'],
    });
    expect(assumed).toMatchObject({ kind: 'matched', assumed: ['model'] });
  });

  it('finds a changed sub-agent in its sub-run, with the step that delegated to it', async () => {
    const { agents } = agentsWith({ analystSystem: `${ANALYST_SYSTEM} Be brief.` });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({
      runId: ANALYST_RUN,
      step: 1,
      via: [{ runId: RUN_ID, step: 2 }],
      reason: { kind: 'system' },
    });
  });
});

describe('replay of a sub-run that ends another way', () => {
  it('is found in the sub-run, from the parent’s next request, via the step that delegated', async () => {
    const { agents } = agentsWith({ analystBudget: { maxSteps: 2 } });
    const result = diverged(await replay(recording, agents));
    expect(result).toMatchObject({
      runId: ANALYST_RUN,
      step: 2,
      via: [{ runId: RUN_ID, step: 2 }],
      reason: {
        kind: 'budget',
        now: { outcome: 'stepsExceeded', text: 'The run reached its budget of 2 model calls.' },
      },
    });
    expect(result.timeline.state.outcome).toBe('stepsExceeded');
  });
});

describe('replay with assumptions', () => {
  const prompts: Changes = {
    triageSystem: `${TRIAGE_SYSTEM} Be brief.`,
    tools: (t) => ({ queryMetrics: changed(t.queryMetrics, { description: 'Metrics.' }) }),
  };

  it('replays a changed system prompt and description to the end, and says it assumed them', async () => {
    const result = await replay(recording, agentsWith(prompts).agents, {
      assume: ['system', 'tools'],
    });
    expect(result).toMatchObject({
      kind: 'matched',
      report: { outcome: 'completed' },
      assumed: ['system', 'tools'],
    });
  });

  it('still stops at a changed tool result', async () => {
    const { agents } = agentsWith({
      ...prompts,
      tools: (t) => ({
        queryMetrics: changed(t.queryMetrics, {
          description: 'Metrics.',
          run: () => Promise.resolve({ values: [] }),
        }),
      }),
    });
    const result = diverged(await replay(recording, agents, { assume: ['system', 'tools'] }));
    expect(result).toMatchObject({ runId: RUN_ID, step: 2, reason: { kind: 'toolResult' } });
  });
});

/** A one-agent run, `solo`, with an `echo` tool, a `page` tool that needs approval, and `script`. */
function soloAgent(model: Model, budget: Budget = {}, kit?: TestKit) {
  const clock = kit === undefined ? {} : { clock: () => kit.scheduler.now() };
  const persistence = inMemoryPersistence(clock);
  const echo = tool({
    name: 'echo',
    description: 'Says its input back.',
    input: { type: 'object' },
    idempotent: true,
    run: (input) => Promise.resolve(input),
  });
  const page = tool({
    name: 'page',
    description: 'Pages someone.',
    input: { type: 'object' },
    needsApproval: true,
    run: () => Promise.resolve('paged'),
  });
  return agent({
    name: 'solo',
    model,
    system: 'Solo.',
    tools: [echo, page],
    budget,
    persistence,
    ...clock,
  });
}

/** Records a run of `solo` on `script`, letting `drive` act on its handle, for `ms` of virtual time. */
async function recordSolo(
  script: readonly ScriptEntry[],
  budget: Budget = {},
  drive: (handle: RunHandle, kit: TestKit) => void = () => undefined,
  ms = 60_000,
): Promise<Recording> {
  const kit = createTestKit();
  kits.push(kit);
  const live = soloAgent(scriptedModel(script), budget, kit);
  const handle = startRun(kit.system, live, 'solo-1', { input: 'Go.' });
  drive(handle, kit);
  await kit.advance(ms);
  return record([live], 'solo-1');
}

const SOLO_SCRIPT: readonly ScriptEntry[] = [
  callTool('echo', { said: 'hi' }, { id: 'c1' }),
  say('Done.'),
];

describe('replay of runs that ended another way', () => {
  it('reports a step the recording never reached', async () => {
    const recorded = await recordSolo(SOLO_SCRIPT, { maxSteps: 1 });
    expect(recorded.runs[0]?.events.at(-1)?.event).toMatchObject({ outcome: 'stepsExceeded' });
    const result = diverged(await replay(recorded, [soloAgent(throwingModel('scripted'))]));
    expect(result).toMatchObject({ runId: 'solo-1', step: 2 });
    expect(result.reason).toEqual({
      kind: 'pastRecording',
      message: 'the recording ends before step 2: it finished stepsExceeded',
      recorded: { outcome: 'stepsExceeded', text: 'The run reached its budget of 1 model calls.' },
    });
  });

  it('replays a model failure that ended the run', async () => {
    const recorded = await recordSolo([]);
    expect(recorded.runs[0]?.events.at(-1)?.event).toMatchObject({ outcome: 'failed' });
    const result = await replay(recorded, [soloAgent(throwingModel('scripted'))]);
    expect(result).toMatchObject({ kind: 'matched', report: { outcome: 'failed' } });
  });

  it('replays a person’s cancel at the recorded time', async () => {
    const recorded = await recordSolo([callTool('page', {}, { id: 'p1' })], {}, (handle, kit) => {
      kit.scheduler.setTimer(() => {
        handle.cancel('Not needed.');
      }, 5_000);
    });
    const result = await replay(recorded, [soloAgent(throwingModel('scripted'))]);
    expect(result).toMatchObject({
      kind: 'matched',
      report: { outcome: 'cancelled', text: 'Cancelled: Not needed.' },
    });
  });

  it('replays a deadline that passed during an approval', async () => {
    const recorded = await recordSolo([callTool('page', {}, { id: 'p1' })], { deadlineMs: 5_000 });
    const result = await replay(recorded, [
      soloAgent(throwingModel('scripted'), { deadlineMs: 5_000 }),
    ]);
    expect(result).toMatchObject({ kind: 'matched', report: { outcome: 'deadlineExceeded' } });
    // A longer deadline still passes, since nobody recorded a decision, but later.
    const longer = diverged(
      await replay(recorded, [soloAgent(throwingModel('scripted'), { deadlineMs: 50_000 })]),
    );
    expect(longer.reason).toMatchObject({
      kind: 'ending',
      message: 'the run still ends deadlineExceeded, but with other text',
    });
  });
});

describe('replay’s arguments', () => {
  it('throws at once for bad ones', async () => {
    const { agents } = agentsWith();
    expect(() => replay(recording, [])).toThrow(/agents must be a non-empty array/);
    expect(() => replay(recording, [agents[1]])).toThrow(
      'replay: the recording\'s root is a run of "triage", and agents[0] is "log-analyst"',
    );
    expect(() => replay(recording, agents, { assume: ['budget'] } as never)).toThrow(/assume/);
    expect(() => replay(recording, agents, { only: 1 } as never)).toThrow(/unknown option "only"/);
    expect(() => replay(recording, agents, null as never)).toThrow(/options must be an object/);
    expect(() => replay({ ...recording, format: 2 } as never, agents)).toThrow(/format 1, not 2/);
    const unfinished = await recordSolo([callTool('page', {}, { id: 'p1' })]);
    expect(() => replay(unfinished, [soloAgent(throwingModel('scripted'))])).toThrow(
      "replay: the recording's root run solo-1 hasn't finished, so it has no end to replay to",
    );
  });
});
