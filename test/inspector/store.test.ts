// T2: the run view's store. Its oracle is readRun: whatever progress the store hears, lost or
// repeated, it must end up showing each run as readRun reads it from the journal.

import {
  inMemoryPersistence,
  type Journal,
  type Persistence,
} from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRunStore,
  type RunStore,
  type RunViewModel,
} from '../../inspector/src/store/store.ts';
import { matchStream } from '../../inspector/src/store/streams.ts';
import type { RunView } from '../../inspector/src/store/view.ts';
import {
  agent,
  delegate,
  ModelError,
  readRun,
  type Agent,
  type Model,
  type ModelResponse,
  type RunEvent,
  type RunProgress,
  type RunTimeline,
} from '../../src/index.ts';
import { callTool, callTools, say, scriptedModel } from '../../src/testkit/index.ts';
import { INPUT, PAST_BACKOFF, recordingTool, RUN_ID } from '../run/helpers.ts';

const kits: TestKit[] = [];

function newKit(): TestKit {
  const kit = createTestKit();
  kits.push(kit);
  return kit;
}

afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

const SUB_ID = `${RUN_ID}/1.1`;
const TASK = 'Find errors in checkout since 14:00.';

/**
 * A model that answers each step from `answers`, by how many responses the transcript holds, so a
 * resumed run gets the answer for the step it's on. It streams each answer's text a word at a time.
 */
function byStep(answers: readonly ModelResponse[]): Model {
  return {
    name: 'scripted',
    call(request, { onText }) {
      const answer = answers[request.transcript.filter((t) => t.role === 'assistant').length];
      if (answer === undefined) return Promise.reject(new Error('no answer for this step'));
      for (const word of answer.text.match(/\S+\s*/g) ?? []) onText?.(word);
      return Promise.resolve(answer);
    },
  };
}

/** Triage, which looks at metrics and hands the logs to the log analyst at once, then answers. */
function tree(
  persistence: Persistence,
  clock: () => number,
  models?: { triage: Model; analyst: Model },
) {
  const analyst = agent({
    name: 'log-analyst',
    model:
      models?.analyst ??
      byStep([
        callTool('read_log', { service: 'checkout' }, { id: 'toolu_r' }),
        say('Checkout has thrown 1,204 502s since 14:02, all from the payments client.'),
      ]),
    system: 'You read service logs.',
    tools: [recordingTool('read_log').tool],
    persistence,
    clock,
  });
  const triage = agent({
    name: 'triage',
    model:
      models?.triage ??
      byStep([
        callTools([
          { name: 'query_metrics', input: { metric: '5xx' }, id: 'toolu_q' },
          { name: 'ask_log_analyst', input: { task: TASK }, id: 'toolu_d' },
        ]),
        say('A bad payments deploy at 14:02. Rolling it back is the fix.'),
      ]),
    system: 'You triage production incidents.',
    tools: [
      recordingTool('query_metrics').tool,
      delegate(analyst, { name: 'ask_log_analyst', description: 'Give the log analyst a task.' }),
    ],
    persistence,
    clock,
  });
  return { triage, analyst, agents: [triage, analyst] as const };
}

/** Where each of a stream's writes ended, in order, by stream id. */
type Writes = ReadonlyMap<string, readonly number[]>;

/** Runs the tree to its end, and returns everything it told its one progress ref. */
async function recordTree(): Promise<{
  persistence: Persistence;
  writes: Writes;
  agents: readonly Agent[];
  triage: Agent;
  analyst: Agent;
  messages: RunProgress[];
}> {
  const kit = newKit();
  const memory = inMemoryPersistence({ clock: () => kit.scheduler.now() });
  const writes = new Map<string, number[]>();
  const persistence: Persistence = {
    ...memory,
    journal: {
      ...memory.journal,
      append(id, expectedSeq, events) {
        writes.set(id, [...(writes.get(id) ?? []), expectedSeq + events.length]);
        return memory.journal.append(id, expectedSeq, events);
      },
    },
  };
  const { triage, analyst, agents } = tree(persistence, () => kit.scheduler.now());
  const progress = kit.probe<RunProgress>('progress');
  kit.system.spawn(triage.run(RUN_ID, { input: INPUT, progressTo: progress.ref }), RUN_ID);
  await kit.settle();
  return { persistence, writes, agents, triage, analyst, messages: progress.messages() };
}

/**
 * A `read` over a journal as it was when the last message passed was told: each run's events up
 * to the end of the write that held the last one told. Feeding progress after the run has ended
 * would otherwise let a read see the future.
 */
function journalAsOfNow(writes: Writes) {
  const told = new Map<string, number>();
  const reads: { runId: string; upTo: number | undefined }[] = [];
  const quietly = (a: Agent, runId: string, upTo?: number): Promise<RunTimeline> => {
    const seq = told.get(runId) ?? 0;
    const written = writes.get(a.persistenceId(runId))?.find((end) => end >= seq) ?? seq;
    return readRun(a, runId, { upTo: Math.min(upTo ?? Infinity, written) });
  };
  return {
    reads,
    /** Moves "now" past `message`, whether or not the store is fed it. */
    pass(message: RunProgress): void {
      if (message.type !== 'journaled' && message.type !== 'resumed') return;
      told.set(message.runId, Math.max(told.get(message.runId) ?? 0, message.seq));
    },
    told: (runId: string): number => told.get(runId) ?? 0,
    heard: (): string[] => [...told.keys()],
    /** For the store under test: each read is recorded. */
    read(a: Agent, runId: string, upTo?: number): Promise<RunTimeline> {
      reads.push({ runId, upTo });
      return quietly(a, runId, upTo);
    },
    /** For the oracle, whose reads aren't the test's business. */
    quietly,
  };
}

/** The view with previews set aside, since readRun has none. */
function withoutPreviews(runs: readonly RunView[]): unknown[] {
  return runs.map((run) => ({
    ...run,
    steps: run.steps.map((step) =>
      Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'preview')),
    ),
  }));
}

/** A store that has heard nothing but where each run had got to, so it reads everything. */
async function readOnly(
  agents: readonly Agent[],
  journal: ReturnType<typeof journalAsOfNow>,
): Promise<RunViewModel> {
  const store = createRunStore({ agents, read: journal.quietly });
  const root = agents[0];
  if (root === undefined) throw new Error('no agents');
  store.add(root, RUN_ID);
  for (const runId of journal.heard()) {
    store.progress({ type: 'resumed', runId, seq: journal.told(runId) });
  }
  await store.idle();
  return store.view();
}

function expectUnbroken(view: RunViewModel, where: string): void {
  for (const run of view.runs) {
    expect(
      run.events.map((e) => e.seq),
      `${run.runId} ${where}`,
    ).toEqual(run.events.map((_, i) => i + 1));
  }
}

describe('the store, fed progress', () => {
  it('shows every run as readRun does, after every message of a two-level run', async () => {
    const { agents, writes, triage, analyst, messages } = await recordTree();
    expect(new Set(messages.map((m) => m.runId))).toEqual(new Set([RUN_ID, SUB_ID]));
    expect(messages.some((m) => m.type === 'text')).toBe(true);

    const journal = journalAsOfNow(writes);
    const store = createRunStore({ agents, read: (a, id, upTo) => journal.read(a, id, upTo) });
    store.add(triage, RUN_ID);
    const agentOf = new Map([
      [RUN_ID, triage],
      [SUB_ID, analyst],
    ]);
    for (const [i, message] of messages.entries()) {
      journal.pass(message);
      store.progress(message);
      await store.idle();
      const where = `after message ${String(i)} (${message.type})`;
      const view = store.view();
      expectUnbroken(view, where);
      expect(withoutPreviews(view.runs), where).toEqual(
        withoutPreviews((await readOnly(agents, journal)).runs),
      );
      for (const run of view.runs) {
        const a = agentOf.get(run.runId);
        if (a === undefined) throw new Error(`unexpected run ${run.runId}`);
        // It may be ahead of progress, with the rest of a write it read, but never behind it.
        expect(run.events.length, where).toBeGreaterThanOrEqual(journal.told(run.runId));
        const timeline = await readRun(a, run.runId, { upTo: run.events.length });
        expect(withoutPreviews([run])[0], where).toMatchObject({
          state: timeline.state,
          steps: timeline.steps,
        });
      }
    }
    const final = store.view();
    expect(final.runs.map((r) => [r.runId, r.depth, r.activity, r.state.outcome])).toEqual([
      [RUN_ID, 0, 'finished', 'completed'],
      [SUB_ID, 1, 'finished', 'completed'],
    ]);
    expect(final.runs[1]?.parent).toEqual({ runId: RUN_ID, step: 1, callId: 'toolu_d' });
    // Every event came as progress, so nothing needed reading but the ends of runs, each of
    // which comes in the same write as the response before it.
    expect(journal.reads.every((r) => r.upTo === undefined)).toBe(true);
  });

  it('reads a run again when any one journaled message is lost, and ends the same', async () => {
    const { agents, writes, triage, messages } = await recordTree();
    const journal = journalAsOfNow(writes);
    for (const message of messages) journal.pass(message);
    const expected = await readOnly(agents, journal);
    expect(expected.runs.map((r) => r.activity)).toEqual(['finished', 'finished']);

    const journaled = messages.flatMap((m, i) => (m.type === 'journaled' ? [i] : []));
    expect(journaled.length).toBeGreaterThan(10);
    for (const lost of journaled) {
      const now = journalAsOfNow(writes);
      const store = createRunStore({ agents, read: (a, id, upTo) => now.read(a, id, upTo) });
      store.add(triage, RUN_ID);
      for (const [i, message] of messages.entries()) {
        now.pass(message);
        if (i !== lost) store.progress(message);
        const where = `losing message ${String(lost)}, after ${String(i)}`;
        // Before the read fills the gap, as well as after.
        expectUnbroken(store.view(), `${where}, reading`);
        await store.idle();
        expectUnbroken(store.view(), where);
      }
      const where = `losing message ${String(lost)}`;
      expect(store.view().runs, where).toEqual(expected.runs);
      const missing = messages[lost];
      expect(
        now.reads.some((r) => r.runId === missing?.runId),
        where,
      ).toBe(true);
    }
  });

  it('reads a run it hears of before the delegation that started it', async () => {
    const { agents, writes, triage, messages } = await recordTree();
    const journal = journalAsOfNow(writes);
    const store = createRunStore({ agents, read: (a, id, upTo) => journal.read(a, id, upTo) });
    store.add(triage, RUN_ID);
    // The sub-run's first message, with the root's response that started it lost.
    const start = messages.findIndex((m) => m.runId === SUB_ID);
    for (const message of messages.slice(0, start)) journal.pass(message);
    const first = messages[start];
    if (first === undefined) throw new Error('no sub-run');
    journal.pass(first);
    store.progress(first);
    await store.idle();
    expect(store.view().runs.map((r) => r.runId)).toEqual([RUN_ID, SUB_ID]);
  });
});

/** Fails every append once `limit` events are stored across the tree, as a crash would. */
function crashAfterTotal(base: Persistence, limit: number): Persistence {
  let stored = 0;
  const journal: Journal = {
    async append(id, expectedSeq, events) {
      if (stored + events.length > limit) throw new Error(`crashed after ${String(limit)} events`);
      stored += events.length;
      return base.journal.append(id, expectedSeq, events);
    },
    read: (id, fromSeq, n) => base.journal.read(id, fromSeq, n),
    readByTag: (tag, afterOffset, n) => base.journal.readByTag(tag, afterOffset, n),
  };
  return { ...base, journal };
}

describe('after a restart', () => {
  /** The tree run until `limit` events are stored, then again from its journal to the end. */
  async function crashedAndResumed(limit: number) {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const heard: RunProgress[][] = [];
    for (const journalTo of [crashAfterTotal(persistence, limit), persistence]) {
      const kit = newKit();
      const { triage } = tree(journalTo, () => kit.scheduler.now());
      const progress = kit.probe<RunProgress>(`progress-${String(heard.length)}`);
      kit.system.spawn(triage.run(RUN_ID, { input: INPUT, progressTo: progress.ref }), RUN_ID);
      await kit.settle();
      await kit.advance(PAST_BACKOFF);
      await kit.shutdown();
      heard.push(progress.messages());
    }
    const { triage, agents } = tree(persistence, () => 0);
    const [before = [], after = []] = heard;
    return { persistence, triage, agents, before, after };
  }

  it('reads up to resumed’s seq when it lacks those events, and applies the rest once', async () => {
    const { triage, agents, after } = await crashedAndResumed(4);
    const resumed = after.find((m) => m.type === 'resumed' && m.runId === RUN_ID);
    expect(resumed).toMatchObject({ type: 'resumed', seq: 3 });

    // A store that joins only now, as a page would after a reload.
    const reads: { runId: string; upTo: number | undefined }[] = [];
    const store = createRunStore({
      agents,
      read: (a, id, upTo) => {
        reads.push({ runId: id, upTo });
        return readRun(a, id, upTo === undefined ? {} : { upTo });
      },
    });
    store.add(triage, RUN_ID);
    for (const message of after) {
      store.progress(message);
      await store.idle();
      expectUnbroken(store.view(), `after ${message.type}`);
    }
    expect(reads.filter((r) => r.runId === RUN_ID && r.upTo !== undefined)).toEqual([
      { runId: RUN_ID, upTo: 3 },
    ]);
    const whole = await readRun(triage, RUN_ID);
    const root = store.view().runs[0];
    expect(root?.events.map((e) => e.event)).toEqual(whole.events.map((e) => e.event));
    expect(store.view().runs.map((r) => [r.runId, r.state.outcome])).toEqual([
      [RUN_ID, 'completed'],
      [SUB_ID, 'completed'],
    ]);
  });

  it('needs no read when it heard the first incarnation, and shows each event once', async () => {
    const { triage, agents, before, after } = await crashedAndResumed(4);
    const reads: string[] = [];
    const store = createRunStore({
      agents,
      read: (a, id, upTo) => {
        reads.push(`${id}@${String(upTo)}`);
        return readRun(a, id, upTo === undefined ? {} : { upTo });
      },
    });
    store.add(triage, RUN_ID);
    for (const message of [...before, ...after]) {
      store.progress(message);
      await store.idle();
      expectUnbroken(store.view(), `after ${message.type}`);
    }
    expect(reads.filter((r) => !r.endsWith('@undefined'))).toEqual([]);
    const whole = await readRun(triage, RUN_ID);
    expect(store.view().runs[0]?.events.map((e) => e.event)).toEqual(
      whole.events.map((e) => e.event),
    );
  });
});

describe('text previews', () => {
  /** A model that streams half an answer and fails, then streams the whole one and answers. */
  function stutteringModel(): Model {
    let calls = 0;
    return {
      name: 'stutter',
      call(request, { onText }) {
        calls++;
        if (request.transcript.length > 1) return Promise.resolve(say('Done.'));
        if (calls === 1) {
          onText?.('The deploy ');
          onText?.('at 14:02');
          return Promise.reject(new ModelError('overloaded', { retryable: true }));
        }
        onText?.('A bad ');
        onText?.('deploy.');
        return Promise.resolve(callTool('query_metrics', {}, { id: 'toolu_q' }));
      },
    };
  }

  it('builds up in order, clears on a new attempt, and gives way to the response', async () => {
    const kit = newKit();
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const { triage, agents } = tree(persistence, () => kit.scheduler.now(), {
      triage: stutteringModel(),
      analyst: scriptedModel([]),
    });
    const progress = kit.probe<RunProgress>('progress');
    kit.system.spawn(triage.run(RUN_ID, { input: INPUT, progressTo: progress.ref }), RUN_ID);
    await kit.settle();
    await kit.advance(PAST_BACKOFF);
    await kit.settle();
    const messages = progress.messages();

    const store = createRunStore({
      agents,
      read: (a, id, upTo) => readRun(a, id, upTo === undefined ? {} : { upTo }),
    });
    store.add(triage, RUN_ID);
    const previews: (string | undefined)[] = [];
    let lateFromFirst: RunProgress | undefined;
    for (const message of messages) {
      store.progress(message);
      if (message.type === 'text' && message.attempt === 1) lateFromFirst = message;
      if (message.type === 'journaled' && message.event.type === 'attemptFailed' && lateFromFirst) {
        // A piece of the failed attempt that arrives after its failure is journaled.
        store.progress(lateFromFirst);
      }
      const step1 = store.view().runs[0]?.steps.find((s) => s.step === 1);
      previews.push(step1?.preview?.text);
    }
    expect(previews.filter((p, i) => i === 0 || p !== previews[i - 1])).toEqual([
      undefined,
      'The deploy ',
      'The deploy at 14:02',
      undefined,
      'A bad ',
      'A bad deploy.',
      undefined,
    ]);
    const step1 = store.view().runs[0]?.steps[0];
    expect(step1?.response?.toolCalls.map((c) => c.id)).toEqual(['toolu_q']);
    expect(step1?.attempts).toHaveLength(1);
  });

  it('forgets what an earlier incarnation streamed when the run resumes', () => {
    const persistence = inMemoryPersistence({ clock: () => 0 });
    const { triage, agents } = tree(persistence, () => 0);
    const store = createRunStore({ agents, read: () => Promise.reject(new Error('no reads')) });
    store.add(triage, RUN_ID);
    const started = {
      type: 'runStarted' as const,
      agent: 'triage',
      model: 'scripted',
      input: INPUT,
      startedAt: 0,
    };
    store.progress({ type: 'resumed', runId: RUN_ID, seq: 0 });
    store.progress({ type: 'journaled', runId: RUN_ID, seq: 1, event: started });
    store.progress({ type: 'text', runId: RUN_ID, step: 1, attempt: 1, text: 'The log ana' });
    expect(store.view().runs[0]?.steps[0]?.preview).toEqual({ attempt: 1, text: 'The log ana' });
    store.progress({ type: 'resumed', runId: RUN_ID, seq: 1 });
    expect(store.view().runs[0]?.steps[0]?.preview).toBeUndefined();
    store.progress({ type: 'text', runId: RUN_ID, step: 1, attempt: 1, text: 'The log analyst' });
    expect(store.view().runs[0]?.steps[0]?.preview?.text).toBe('The log analyst');
  });
});

describe('scrubbing', () => {
  /** A store whose reads are counted, as `<runId>@<upTo>`. */
  function counted(agents: readonly Agent[]) {
    const reads: string[] = [];
    const store = createRunStore({
      agents,
      read: (a, id, upTo) => {
        reads.push(`${id}@${String(upTo)}`);
        return readRun(a, id, upTo === undefined ? {} : { upTo });
      },
    });
    return { store, reads };
  }

  /** Scrubs `runId` from its end to 0 twice, checking each point against readRun. */
  async function scrubAll(store: RunStore, a: Agent, runId: string): Promise<void> {
    const whole = await readRun(a, runId);
    for (let pass = 0; pass < 2; pass++) {
      for (let seq = whole.events.length; seq >= 0; seq--) {
        store.select(runId, seq);
        await store.idle();
        const selected = store.view().selected;
        const timeline = await readRun(a, runId, { upTo: seq });
        const where = `${runId} at ${String(seq)}, pass ${String(pass)}`;
        expect(selected?.seq, where).toBe(seq);
        expect(selected?.run?.state, where).toEqual(timeline.state);
        expect(selected?.run?.steps, where).toEqual(timeline.steps);
        expect(
          selected?.run?.events.map((e) => e.event),
          where,
        ).toEqual(timeline.events.map((e) => e.event));
        expect(selected?.at, where).toEqual(
          seq === 0 ? undefined : { seq, event: timeline.events[seq - 1]?.event },
        );
      }
    }
  }

  it('shows the run as readRun with upTo does, reading each seq at most once', async () => {
    const { agents, triage } = await recordTree();
    // Nothing heard, so every point is read from the journal.
    const { store, reads } = counted(agents);
    store.add(triage, RUN_ID);
    await scrubAll(store, triage, RUN_ID);
    const whole = await readRun(triage, RUN_ID);
    expect(reads).toEqual(
      Array.from(
        { length: whole.events.length },
        (_, i) => `${RUN_ID}@${String(whole.events.length - i)}`,
      ),
    );
    expect(store.view().selected?.run?.steps.every((s) => s.preview === undefined)).toBe(true);
  });

  it('folds the events it has heard, with no read at all', async () => {
    const { agents, triage, analyst, messages } = await recordTree();
    const { store, reads } = counted(agents);
    store.add(triage, RUN_ID);
    for (const m of messages) store.progress(m);
    await store.idle();
    reads.length = 0;
    await scrubAll(store, triage, RUN_ID);
    await scrubAll(store, analyst, SUB_ID);
    expect(reads).toEqual([]);

    store.select(RUN_ID);
    expect(store.view().selected).toMatchObject({ runId: RUN_ID, run: { activity: 'finished' } });
    expect(store.view().selected?.seq).toBeUndefined();
  });

  it('reads a run known only from its parent’s journal when it’s selected live', async () => {
    const { agents, triage, messages } = await recordTree();
    let reads = 0;
    const store = createRunStore({
      agents,
      read: (a, id, upTo) => {
        if (id === SUB_ID) reads++;
        return readRun(a, id, upTo === undefined ? {} : { upTo });
      },
    });
    store.add(triage, RUN_ID);
    for (const m of messages) if (m.runId === RUN_ID) store.progress(m);
    await store.idle();
    const sub = store.view().runs[1];
    expect(sub?.runId).toBe(SUB_ID);
    store.select(SUB_ID);
    await store.idle();
    expect(store.view().selected?.run?.activity).toBe('finished');
    expect(reads).toBeGreaterThan(0);
  });
});

describe('stream ids', () => {
  const persistence = inMemoryPersistence();
  const named = (name: string): Agent =>
    agent({ name, model: scriptedModel([]), system: '', persistence, clock: () => 0 });
  const log = named('log');
  const logAnalyst = named('log-analyst');
  const triage = named('triage');
  const agents = [log, triage, logAnalyst];

  it('maps a stream id to its agent and run id when names contain -', () => {
    expect(matchStream(agents, 'run-log-analyst-incident-4211/1.1')).toEqual({
      agent: logAnalyst,
      runId: 'incident-4211/1.1',
    });
    expect(matchStream(agents, 'run-triage-incident-4211')).toEqual({
      agent: triage,
      runId: 'incident-4211',
    });
    expect(matchStream(agents, 'run-log-x')).toEqual({ agent: log, runId: 'x' });
    expect(matchStream(agents, 'run-log-')).toBeUndefined();
    expect(matchStream(agents, 'ticket-7')).toBeUndefined();
  });

  it('prefers a run the store knows, when two agents could own the stream', () => {
    const store = createRunStore({ agents, read: () => Promise.reject(new Error('no reads')) });
    expect(store.runForStream('run-log-analyst-x')).toEqual({ agent: 'log-analyst', runId: 'x' });
    store.add(log, 'analyst-x');
    expect(store.runForStream('run-log-analyst-x')).toEqual({ agent: 'log', runId: 'analyst-x' });
    expect(store.runForStream('ticket-7')).toBeUndefined();
  });
});

describe('createRunStore', () => {
  const persistence = inMemoryPersistence();
  const a = agent({
    name: 'triage',
    model: scriptedModel([]),
    system: '',
    persistence,
    clock: () => 0,
  });
  const read = (): Promise<RunTimeline> => Promise.reject(new Error('no reads'));

  it('throws at once for bad inputs', () => {
    // @ts-expect-error: inputs must be an object.
    expect(() => createRunStore(null)).toThrow(TypeError);
    expect(() => createRunStore({ agents: [], read })).toThrow('agents must be a non-empty array');
    expect(() => createRunStore({ agents: [a, a], read })).toThrow('two agents are named "triage"');
    // @ts-expect-error: read must be a function.
    expect(() => createRunStore({ agents: [a], read: 1 })).toThrow('read must be a function');
    const store: RunStore = createRunStore({ agents: [a], read });
    const other = agent({
      name: 'other',
      model: scriptedModel([]),
      system: '',
      persistence,
      clock: () => 0,
    });
    expect(() => {
      store.add(other, 'x');
    }).toThrow('one of the agents the store was given');
    expect(() => {
      store.add(a, '');
    }).toThrow('runId must be a non-empty string');
    expect(() => {
      store.select('x', -1);
    }).toThrow('seq must be a non-negative integer');
    expect(() => {
      store.select('x', 1.5);
    }).toThrow(TypeError);
  });

  it('keeps one view object until something changes, and tells its listeners', () => {
    const store = createRunStore({ agents: [a], read });
    let told = 0;
    const stop = store.subscribe(() => told++);
    const first = store.view();
    expect(store.view()).toBe(first);
    store.add(a, RUN_ID);
    expect(store.view()).not.toBe(first);
    expect(told).toBe(1);
    stop();
    store.select(RUN_ID);
    expect(told).toBe(1);
    expect(store.view().selected?.run?.activity).toBe('starting');
  });

  // A minor version can add event and progress types (0028). The view skips a progress type it
  // doesn't know, and shows a run up to an event of a type it doesn't know, saying why.
  it('skips what a later version adds, and shows a run up to an event it doesn’t know', async () => {
    const store = createRunStore({
      agents: [a],
      read: () => Promise.reject(new Error('no reads')),
    });
    store.add(a, RUN_ID);
    const started: RunEvent = {
      type: 'runStarted',
      agent: a.name,
      model: 'scripted',
      input: INPUT,
      startedAt: 0,
    };
    const newer = { type: 'contextCompacted', step: 1 } as unknown as RunEvent;
    const finished: RunEvent = { type: 'runFinished', outcome: 'completed', text: 'Done.' };
    store.progress({ type: 'resumed', runId: RUN_ID, seq: 0 });
    store.progress({ type: 'journaled', runId: RUN_ID, seq: 1, event: started });
    store.progress({ type: 'compacting', runId: RUN_ID } as unknown as RunProgress);
    expect(store.view().runs[0]?.newer).toBeUndefined();
    store.progress({ type: 'journaled', runId: RUN_ID, seq: 2, event: newer });
    store.progress({ type: 'journaled', runId: RUN_ID, seq: 3, event: finished });
    await store.idle();

    const run = store.view().runs[0];
    // Every event is listed, and the state is the fold of those before the one it doesn't know.
    expect(run?.events.map((e) => e.event.type)).toEqual([
      'runStarted',
      'contextCompacted',
      'runFinished',
    ]);
    expect(run?.state.phase).toBe('running');
    expect(run?.error).toBeUndefined();
    expect(run?.newer).toBe(
      'Event 2 is of type "contextCompacted", which this view doesn\'t know, so it\'s from a later ' +
        'version of Steadfast. The run is shown as of event 1.',
    );
    // Scrubbed past it, it's the same.
    store.select(RUN_ID, 3);
    await store.idle();
    expect(store.view().selected?.run?.state.phase).toBe('running');
  });

  it('shows why a read failed, and doesn’t read the same gap again', async () => {
    let reads = 0;
    const store = createRunStore({
      agents: [a],
      read: () => {
        reads++;
        return Promise.reject(new Error('journal unavailable'));
      },
    });
    store.add(a, RUN_ID);
    store.progress({ type: 'resumed', runId: RUN_ID, seq: 3 });
    await store.idle();
    expect(store.view().runs[0]?.error).toBe('journal unavailable');
    expect(reads).toBe(1);
    store.progress({ type: 'resumed', runId: RUN_ID, seq: 3 });
    await store.idle();
    expect(reads).toBe(1);
  });
});
