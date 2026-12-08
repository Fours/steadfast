// Milestone 7's T1: compaction in the run (decision 0031). An agent with `context.compactAt`
// summarizes its transcript in a supervised step once the last response's usage reaches it,
// journals the summary as `transcriptCompacted`, and carries on from one user turn.

import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readRun,
  type Agent,
  type AgentOptions,
  type JsonValue,
  type Model,
  type ModelRequest,
  type ModelResponse,
  type RunEvent,
  type RunMsg,
  type RunProgress,
  type RunReport,
  type Tool,
  type Turn,
  type Usage,
} from '../../src/index.ts';
import { COMPACTION_PROMPT, summaryTurn } from '../../src/run/compaction.ts';
import {
  badRequest,
  callTool,
  callTools,
  overloaded,
  pause,
  say,
  scriptedModel,
  type ScriptEntry,
} from '../../src/testkit/index.ts';
import {
  crashAfter,
  deferred,
  drive,
  INPUT,
  journalOf,
  makeAgent,
  PAST_BACKOFF,
  recordedPersistence,
  recordingTool,
  RUN_ID,
  startRun,
  SYSTEM,
} from './helpers.ts';

const kits: TestKit[] = [];

function newKit(): TestKit {
  const kit = createTestKit();
  kits.push(kit);
  return kit;
}

afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

const COMPACT_AT = 1_000;
const SUMMARY =
  'Checkout 502s since the 14:02 deploy. read_log found pool exhaustion. Next: metrics.';

/** A usage of `tokens` in all: input, with 10% of it as output. */
function used(tokens: number): { readonly usage: Usage } {
  const outputTokens = Math.floor(tokens / 10);
  return { usage: { inputTokens: tokens - outputTokens, outputTokens } };
}

function compacting(
  kit: TestKit,
  persistence: Persistence,
  model: Model,
  tools: readonly Tool[],
  options: Partial<AgentOptions> = {},
): Agent {
  return makeAgent(kit, persistence, model, tools, {
    context: { compactAt: COMPACT_AT },
    ...options,
  });
}

function readLog() {
  return recordingTool('read_log', (input: JsonValue) => Promise.resolve({ lines: [input] }));
}

/** The request the run sends to compact `transcript`. */
function compactionRequest(tools: readonly Tool[], transcript: readonly Turn[]): ModelRequest {
  return {
    system: SYSTEM,
    transcript: [...transcript, { role: 'user', text: COMPACTION_PROMPT }],
    tools: tools.map((t) => ({ name: t.name, description: t.description, input: t.input })),
  };
}

function types(events: readonly RunEvent[]): string[] {
  return events.map((e) => e.type);
}

function compactions(events: readonly RunEvent[]) {
  return events.flatMap((e) => (e.type === 'transcriptCompacted' ? [e] : []));
}

describe('compaction', () => {
  it('compacts before the first model call whose last response reached compactAt', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const summary = say(SUMMARY, used(1_100));
    const model = scriptedModel([
      callTool('read_log', { service: 'checkout' }, used(600)),
      // One short of compactAt: no compaction yet.
      callTool('read_log', { service: 'payments' }, used(COMPACT_AT - 1)),
      callTool('read_log', { service: 'db' }, used(COMPACT_AT)),
      summary,
      say('A payments deploy exhausted the pool.', used(200)),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    const progress = kit.probe<RunProgress>('progress');
    const reporter = kit.probe<RunReport>('desk');
    kit.system.spawn(
      a.run(RUN_ID, { input: INPUT, reportTo: reporter.ref, progressTo: progress.ref }),
      RUN_ID,
    );
    await kit.settle();

    const events = await journalOf(persistence, a);
    expect(types(events)).toEqual([
      'runStarted',
      'modelResponded',
      'toolFinished',
      'modelResponded',
      'toolFinished',
      'modelResponded',
      'toolFinished',
      'transcriptCompacted',
      'modelResponded',
      'runFinished',
    ]);
    // Before step 4, replacing the input and three responses with their results.
    const responded = events.flatMap((e) => (e.type === 'modelResponded' ? [e.step] : []));
    expect(responded).toEqual([1, 2, 3, 4]);
    const before = model.requests[3]?.transcript ?? [];
    expect(compactions(events)).toEqual([
      {
        type: 'transcriptCompacted',
        step: 4,
        summary: SUMMARY,
        response: summary,
        replaced: 7,
      },
    ]);
    expect(before).toHaveLength(8);
    expect(model.requests[3]).toEqual(compactionRequest([log.tool], before.slice(0, -1)));
    // Told when the summarizing call starts, before its event is journaled.
    const told = progress.messages();
    const at = told.findIndex((m) => m.type === 'compacting');
    expect(told[at]).toEqual({ type: 'compacting', runId: RUN_ID, step: 4 });
    expect(told.slice(at + 1).find((m) => m.type === 'journaled')).toMatchObject({
      event: { type: 'transcriptCompacted' },
    });
    expect(told.filter((m) => m.type === 'compacting')).toHaveLength(1);

    const [report] = reporter.messages();
    expect(report?.outcome).toBe('completed');
    // The summary's tokens count as any call's do.
    expect(report?.usage).toEqual({ inputTokens: 3_510, outputTokens: 389 });
    const { state, steps } = await readRun(a, RUN_ID);
    expect(state.compactions).toBe(1);
    expect(state.step).toBe(4);
    // readRun shows step 4 asked with the compacted transcript.
    expect(steps[3]?.request.transcript).toEqual([summaryTurn(INPUT, SUMMARY)]);
  });

  it("answers every compaction from a scripted model's summary, and keeps one entry per step", async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    // Every response reaches compactAt, so the run compacts before each step from 2 on.
    const model = scriptedModel(
      [
        ...[1, 2, 3, 4, 5].map((page) => callTool('read_log', { page }, used(COMPACT_AT))),
        say('Nothing in five pages.'),
      ],
      { summary: (_request, { step }) => say(`Read up to step ${String(step)}.`) },
    );
    const a = compacting(kit, persistence, model, [log.tool]);
    const reporter = kit.probe<RunReport>('desk');
    kit.system.spawn(a.run(RUN_ID, { input: INPUT, reportTo: reporter.ref }), RUN_ID);
    await kit.settle();

    expect(reporter.messages()[0]?.outcome).toBe('completed');
    const events = await journalOf(persistence, a);
    expect(compactions(events).map((e) => [e.step, e.summary])).toEqual(
      [2, 3, 4, 5, 6].map((step) => [step, `Read up to step ${String(step)}.`]),
    );
    expect(log.calls.map((c) => c.input)).toEqual([1, 2, 3, 4, 5].map((page) => ({ page })));
    expect(model.requests).toHaveLength(11);
  });

  it('sends only the input and the summary after it, as one user turn', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', { service: 'checkout' }, used(COMPACT_AT)),
      say(SUMMARY),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    startRun(kit, a);
    await kit.settle();

    expect(model.requests).toHaveLength(3);
    const next = model.requests[2];
    expect(next?.transcript).toEqual<Turn[]>([
      {
        role: 'user',
        text:
          `${INPUT}\n\nThe conversation about this task grew too long, so it was replaced by this ` +
          'summary of the work so far, written by you. Carry on from it.\n\n' +
          `<summary>\n${SUMMARY}\n</summary>`,
      },
    ]);
    expect(next?.system).toBe(SYSTEM);
    expect(next?.tools.map((t) => t.name)).toEqual(['read_log']);
  });

  it('compacts again later, from a transcript that starts with the summary before', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', { n: 1 }, used(COMPACT_AT)),
      say('First summary.'),
      callTool('read_log', { n: 2 }, used(400)),
      callTool('read_log', { n: 3 }, used(COMPACT_AT + 500)),
      say('Second summary.'),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    const { reporter } = startRun(kit, a);
    await kit.settle();

    const events = await journalOf(persistence, a);
    expect(compactions(events).map((e) => [e.step, e.replaced, e.summary])).toEqual([
      [2, 3, 'First summary.'],
      [4, 5, 'Second summary.'],
    ]);
    const second = model.requests[4]?.transcript ?? [];
    expect(second[0]).toEqual(summaryTurn(INPUT, 'First summary.'));
    expect(model.requests[5]?.transcript).toEqual([summaryTurn(INPUT, 'Second summary.')]);
    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
    expect((await readRun(a, RUN_ID)).state.compactions).toBe(2);
  });

  it('waits for every tool of the step, whatever order they finish in', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const slow = deferred<JsonValue>();
    const first = recordingTool('read_log', () => slow.promise);
    const second = recordingTool('query_metrics');
    const model = scriptedModel([
      callTools(
        [
          { name: 'read_log', input: {}, id: 'toolu_a' },
          { name: 'query_metrics', input: {}, id: 'toolu_b' },
        ],
        used(COMPACT_AT * 2),
      ),
      say(SUMMARY),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [first.tool, second.tool]);
    startRun(kit, a);
    await drive(kit);

    // The second call has finished and the first hasn't: the round is open, so nothing is asked.
    const open = await journalOf(persistence, a);
    expect(types(open)).toEqual(['runStarted', 'modelResponded', 'toolFinished']);
    expect(model.requests).toHaveLength(1);

    slow.resolve({ lines: [] });
    await kit.settle();
    const events = await journalOf(persistence, a);
    expect(types(events).slice(3)).toEqual([
      'toolFinished',
      'transcriptCompacted',
      'modelResponded',
      'runFinished',
    ]);
    // The summary was asked with both results, in call order.
    expect(model.requests[1]?.transcript.at(-2)).toEqual<Turn>({
      role: 'toolResults',
      results: [
        { callId: 'toolu_a', result: { ok: true, output: { lines: [] } } },
        { callId: 'toolu_b', result: { ok: true, output: { from: 'query_metrics' } } },
      ],
    });
  });

  it('waits for a call’s approval before it compacts', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const page = recordingTool('page_oncall');
    const approved = { ...page.tool, needsApproval: () => true } as Tool;
    const model = scriptedModel([
      callTool('page_oncall', { team: 'payments' }, { id: 'toolu_p', ...used(COMPACT_AT) }),
      say(SUMMARY),
      say('Paged.'),
    ]);
    const a = compacting(kit, persistence, model, [approved]);
    const { ref, reporter } = startRun(kit, a);
    await kit.settle();

    expect(types(await journalOf(persistence, a))).toEqual([
      'runStarted',
      'modelResponded',
      'approvalRequested',
    ]);
    expect(model.requests).toHaveLength(1);

    const decision: RunMsg = {
      type: 'decide',
      runId: RUN_ID,
      callId: 'toolu_p',
      approved: true,
      by: 'kyle',
    };
    ref.tell(decision);
    await kit.settle();
    expect(types(await journalOf(persistence, a)).slice(3)).toEqual([
      'approvalDecided',
      'toolFinished',
      'transcriptCompacted',
      'modelResponded',
      'runFinished',
    ]);
    expect(page.calls).toHaveLength(1);
    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
  });

  it('resumes a paused response before it compacts', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      pause('Searching…', used(COMPACT_AT * 2)),
      callTool('read_log', {}, used(COMPACT_AT)),
      say(SUMMARY),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    startRun(kit, a);
    await kit.settle();

    const events = await journalOf(persistence, a);
    // The paused turn goes back as it is, and the compaction waits for the step after it.
    expect(model.requests[1]?.transcript.at(-1)).toMatchObject({ role: 'assistant' });
    expect(compactions(events).map((e) => e.step)).toEqual([3]);
  });

  it('never compacts an agent without context', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(10_000_000)),
      say('Done.', used(10_000_000)),
    ]);
    const a = makeAgent(kit, persistence, model, [log.tool]);
    startRun(kit, a);
    await kit.settle();

    const events = await journalOf(persistence, a);
    expect(types(events)).toEqual([
      'runStarted',
      'modelResponded',
      'toolFinished',
      'modelResponded',
      'runFinished',
    ]);
    // Its state is the one 1.0 had: no count of compactions.
    expect('compactions' in (await readRun(a, RUN_ID)).state).toBe(false);
  });

  it('asks the summarizer, when there is one, with the same request', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([callTool('read_log', {}, used(COMPACT_AT)), say('Done.')]);
    const summarizer = scriptedModel([say(SUMMARY)], { name: 'summarizer' });
    const a = compacting(kit, persistence, model, [log.tool], {
      context: { compactAt: COMPACT_AT, summarizer },
    });
    startRun(kit, a);
    await kit.settle();

    expect(model.requests).toHaveLength(2);
    const [response] = (await journalOf(persistence, a)).flatMap((e) =>
      e.type === 'modelResponded' ? [e.response] : [],
    );
    expect(response).toBeDefined();
    expect(summarizer.requests).toEqual([
      compactionRequest(
        [log.tool],
        [
          { role: 'user', text: INPUT },
          { role: 'assistant', response: response as ModelResponse },
          {
            role: 'toolResults',
            results: [{ callId: 'read_log_1_1', result: { ok: true, output: { lines: [{}] } } }],
          },
        ],
      ),
    ]);
    expect(model.requests[1]?.transcript).toEqual([summaryTurn(INPUT, SUMMARY)]);
  });
});

describe('compaction and the budget', () => {
  it('counts the summary’s tokens toward maxTokens, and runs out in the same write', async () => {
    const kit = newKit();
    const recorded = recordedPersistence(() => kit.scheduler.now());
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      say(SUMMARY, used(300)),
      say('Never asked.'),
    ]);
    const a = compacting(kit, recorded.persistence, model, [log.tool], {
      budget: { maxTokens: COMPACT_AT + 300 },
    });
    const { reporter } = startRun(kit, a);
    await kit.settle();

    expect(recorded.appends.at(-1)).toEqual(['transcriptCompacted', 'runFinished']);
    expect(model.requests).toHaveLength(2);
    const [report] = reporter.messages();
    expect(report?.outcome).toBe('tokensExceeded');
    expect(report?.treeUsage).toEqual({ inputTokens: 1_170, outputTokens: 130 });
  });

  it('isn’t a step for maxSteps', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      say(SUMMARY),
      callTool('read_log', {}, used(10)),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool], { budget: { maxSteps: 3 } });
    const { reporter } = startRun(kit, a);
    await kit.settle();

    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
    expect(model.requests).toHaveLength(4);
    const { state } = await readRun(a, RUN_ID);
    expect(state.step).toBe(3);
  });

  it('retries a failed summary, one that calls a tool included, within maxAttemptsPerStep', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      () => Promise.reject(overloaded()),
      callTool('read_log', { more: true }),
      pause('Thinking…'),
      say('   '),
      say(SUMMARY),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    const { reporter } = startRun(kit, a);
    for (let i = 0; i < 10; i++) await kit.advance(PAST_BACKOFF * 10);
    await kit.settle();

    const events = await journalOf(persistence, a);
    const failed = events.flatMap((e) => (e.type === 'attemptFailed' ? [e] : []));
    expect(failed.map((e) => [e.step, e.target, e.compacting, e.error.message])).toEqual([
      [2, { kind: 'model' }, true, 'Overloaded (529)'],
      [
        2,
        { kind: 'model' },
        true,
        'The summary called a tool (read_log) instead of answering with text.',
      ],
      [2, { kind: 'model' }, true, 'The summary stopped with "paused" instead of ending its turn.'],
      [2, { kind: 'model' }, true, 'The summary was empty.'],
    ]);
    // The tool the summary called never ran.
    expect(log.calls).toHaveLength(1);
    expect(compactions(events).map((e) => e.summary)).toEqual([SUMMARY]);
    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
    const { state, steps } = await readRun(a, RUN_ID);
    expect(state.attempts).toEqual({ '2:compaction': 4 });
    // They aren't step 2's own attempts.
    expect(steps[1]?.attempts).toEqual([]);
  });

  it('counts a compaction’s attempts apart from its step’s', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      () => Promise.reject(overloaded()),
      say(SUMMARY),
      () => Promise.reject(overloaded()),
      say('Done.'),
    ]);
    const a = compacting(kit, persistence, model, [log.tool], {
      budget: { maxAttemptsPerStep: 2 },
    });
    const { reporter } = startRun(kit, a);
    for (let i = 0; i < 5; i++) await kit.advance(PAST_BACKOFF * 10);
    await kit.settle();

    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
    const { state, steps } = await readRun(a, RUN_ID);
    expect(state.attempts).toEqual({ '2:compaction': 1, '2:model': 1 });
    expect(steps[1]?.attempts.map((t) => t.error.message)).toEqual(['Overloaded (529)']);
  });

  it('fails the run once every attempt has failed, saying it was compacting', async () => {
    const kit = newKit();
    const recorded = recordedPersistence(() => kit.scheduler.now());
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      callTool('read_log', {}),
      callTool('read_log', {}),
    ]);
    const a = compacting(kit, recorded.persistence, model, [log.tool], {
      budget: { maxAttemptsPerStep: 2 },
    });
    const { reporter } = startRun(kit, a);
    for (let i = 0; i < 5; i++) await kit.advance(PAST_BACKOFF * 10);
    await kit.settle();

    expect(recorded.appends.at(-1)).toEqual(['attemptFailed', 'runFinished']);
    const [report] = reporter.messages();
    expect(report?.outcome).toBe('failed');
    expect(report?.text).toBe(
      'The compaction before step 2 failed 2 times. The last error: The summary called a tool ' +
        '(read_log) instead of answering with text.',
    );
    expect(model.requests).toHaveLength(3);
    expect(log.calls).toHaveLength(1);
  });

  it('fails the run on an error that can’t be retried, saying it was compacting', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const model = scriptedModel([
      callTool('read_log', {}, used(COMPACT_AT)),
      () => Promise.reject(badRequest('Prompt is too long (400)')),
    ]);
    const a = compacting(kit, persistence, model, [log.tool]);
    const { reporter } = startRun(kit, a);
    await kit.settle();

    const [report] = reporter.messages();
    expect(report?.outcome).toBe('failed');
    expect(report?.text).toBe('The compaction before step 2 failed: Prompt is too long (400)');
  });
});

describe('compaction and recovery', () => {
  const script = (tail: readonly ScriptEntry[]): ScriptEntry[] => [
    callTool('read_log', { service: 'checkout' }, used(COMPACT_AT)),
    ...tail,
  ];

  it('compacts again after a crash during compaction, and runs no tool twice', async () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const page = recordingTool('page_oncall', undefined, false);
    const tools = [log.tool, page.tool];
    const first = scriptedModel([
      // Both tools, one not safe to repeat, in one step.
      callTools(
        [
          { name: 'read_log', input: {} },
          { name: 'page_oncall', input: {} },
        ],
        used(COMPACT_AT),
      ),
      say('Lost summary.'),
    ]);
    // The process dies as it writes the summary: it was asked, and never journaled.
    const kit1 = newKit();
    const a1 = compacting(kit1, crashAfter(persistence, 4), first, tools);
    startRun(kit1, a1);
    await kit1.settle();
    await kit1.shutdown();
    const left = await journalOf(persistence, a1);
    expect(types(left)).toEqual(['runStarted', 'modelResponded', 'toolFinished', 'toolFinished']);
    expect(first.requests).toHaveLength(2);

    const kit2 = newKit();
    const second = scriptedModel([say(SUMMARY), say('Done.')]);
    const progress = kit2.probe<RunProgress>('progress');
    const reporter = kit2.probe<RunReport>('desk');
    const a2 = compacting(kit2, persistence, second, tools);
    kit2.system.spawn(
      a2.run(RUN_ID, { input: INPUT, reportTo: reporter.ref, progressTo: progress.ref }),
      RUN_ID,
    );
    await kit2.settle();

    const events = await journalOf(persistence, a2);
    expect(types(events).slice(left.length)).toEqual([
      'transcriptCompacted',
      'modelResponded',
      'runFinished',
    ]);
    // Asked again with the same request the lost summary had.
    expect(second.requests[0]).toEqual(first.requests[1]);
    expect(second.requests[1]?.transcript).toEqual([summaryTurn(INPUT, SUMMARY)]);
    expect(progress.messages().filter((m) => m.type === 'compacting')).toEqual([
      { type: 'compacting', runId: RUN_ID, step: 2 },
    ]);
    expect(log.calls).toHaveLength(1);
    expect(page.calls).toHaveLength(1);
    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
  });

  it('compacts again after a crash while the summarizing call is in flight', async () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const log = readLog();
    const kit1 = newKit();
    const first = scriptedModel(script([() => new Promise<ModelResponse>(() => undefined)]));
    const a1 = compacting(kit1, persistence, first, [log.tool]);
    startRun(kit1, a1);
    await drive(kit1);
    await kit1.shutdown();
    expect(first.requests).toHaveLength(2);

    const kit2 = newKit();
    const second = scriptedModel([say(SUMMARY), say('Done.')]);
    const a2 = compacting(kit2, persistence, second, [log.tool]);
    const { reporter } = startRun(kit2, a2);
    await kit2.settle();

    expect(second.requests[0]).toEqual(first.requests[1]);
    expect(log.calls).toHaveLength(1);
    expect(reporter.messages().map((r) => r.outcome)).toEqual(['completed']);
    expect(compactions(await journalOf(persistence, a2))).toHaveLength(1);
  });
});
