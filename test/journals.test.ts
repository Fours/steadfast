// T2: journals across versions (decision 0027). Every folder in test/fixtures/journals/ holds the
// journals one build of Steadfast wrote, recorded by scripts/record-journals.ts. Each is loaded into
// a fresh in-memory journal, and the current build must fold it to the state that build printed,
// and resume each unfinished run at the step it was on, to the end. From 1.0.0, a release's folder
// is never changed, so a fold or a recovery that reads an older journal differently fails here.

import { readdirSync, readFileSync } from 'node:fs';
import { inMemoryPersistence, type InMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import * as steadfast from '../src/index.ts';
import {
  foldRun,
  readRun,
  type JsonValue,
  type ModelRequest,
  type RunEvent,
  type RunState,
} from '../src/index.ts';
import { INTERRUPTED, SNAPSHOTS } from '../src/run/actor.ts';
import { COMPACTION_PROMPT } from '../src/run/compaction.ts';
import * as testkit from '../src/testkit/index.ts';
import { say, scriptedModel, type ScriptEntry } from '../src/testkit/index.ts';
import { VERSION } from '../src/version.ts';
import {
  agentsOf,
  INPUT,
  JOURNAL_RUNS,
  OLDER_SNAPSHOT,
  streamOf,
  type Agents,
  type Fixture,
} from '../scripts/journal-runs.ts';

const FIXTURES = new URL('./fixtures/journals/', import.meta.url);
const build = { steadfast, testkit };

const folders = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const fixtures: [string, string, Fixture][] = folders.flatMap((folder) =>
  readdirSync(new URL(`${folder}/`, FIXTURES))
    .filter((file) => file.endsWith('.json'))
    .map((file): [string, string, Fixture] => [
      folder,
      file.slice(0, -'.json'.length),
      JSON.parse(readFileSync(new URL(`${folder}/${file}`, FIXTURES), 'utf8')) as Fixture,
    ]),
);

const kits: TestKit[] = [];

afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

/** A kit for one process, starting at time 0, as a new deploy's would. */
function newKit(): TestKit {
  const kit = createTestKit();
  kits.push(kit);
  return kit;
}

/** A fresh in-memory journal holding the fixture's streams and snapshots. */
async function load(kit: TestKit, fixture: Fixture): Promise<InMemoryPersistence> {
  const memory = inMemoryPersistence({ clock: () => kit.scheduler.now() });
  for (const [id, events] of Object.entries(fixture.streams)) {
    await memory.journal.append(
      id,
      0,
      events.map(({ event, version, tags }) => ({ event, version, tags })),
    );
  }
  for (const [id, snapshot] of Object.entries(fixture.snapshots)) {
    await memory.snapshots.save(id, snapshot);
  }
  return memory;
}

interface Scripts {
  readonly triage?: readonly ScriptEntry[];
  readonly researcher?: readonly ScriptEntry[];
  readonly investigator?: readonly ScriptEntry[];
}

/** Each agent's model requests, by the agent's name. */
type Requests = Readonly<Record<'triage' | 'researcher' | 'investigator', readonly ModelRequest[]>>;

interface Setup {
  readonly kit: TestKit;
  readonly memory: InMemoryPersistence;
  readonly agents: Agents;
  readonly requests: Requests;
  /** Every tool that ran, in order. */
  readonly ran: { readonly tool: string; readonly input: JsonValue }[];
}

async function setUp(fixture: Fixture, scripts: Scripts = {}): Promise<Setup> {
  const kit = newKit();
  const memory = await load(kit, fixture);
  const triage = scriptedModel(scripts.triage ?? []);
  const researcher = scriptedModel(scripts.researcher ?? []);
  const investigator = scriptedModel(scripts.investigator ?? []);
  const ran: { tool: string; input: JsonValue }[] = [];
  const agents = agentsOf(build, {
    persistence: memory,
    clock: () => kit.scheduler.now(),
    models: { triage, researcher, investigator },
    run: (tool, input) => {
      ran.push({ tool, input });
      return Promise.resolve({ tool, input });
    },
  });
  return {
    kit,
    memory,
    agents,
    requests: {
      triage: triage.requests,
      researcher: researcher.requests,
      investigator: investigator.requests,
    },
    ran,
  };
}

async function eventsOf(memory: InMemoryPersistence, id: string): Promise<RunEvent[]> {
  return (await memory.journal.read(id, 1, 100_000)).map((e) => e.event as RunEvent);
}

/** The root's stream: the first a fixture lists. */
function rootOf(fixture: Fixture): string {
  const [root] = Object.keys(fixture.streams);
  if (root === undefined) throw new Error(`${fixture.run.name} has no streams`);
  return root;
}

/**
 * How each unfinished run is resumed: what the models say, and what's checked beyond what every
 * unfinished run must do. A fixture of a run with none fails, so a new run can't go untested.
 */
const RESUMES: Record<
  string,
  {
    readonly scripts: Scripts;
    /** Decides the call waiting for approval, once the run has resumed. */
    readonly decide?: true;
    /** The tools that run on resume, by name. */
    readonly ran: readonly string[];
    /** A tool that isn't idempotent was in flight, so the model is told it may have run. */
    readonly interrupted?: true;
    /** It stopped while its summary was being written, so it asks for the summary again first. */
    readonly compacting?: true;
  }
> = {
  'mid-model': { scripts: { triage: [say('A bad deploy of checkout.')] }, ran: [] },
  'mid-tool': { scripts: { triage: [say('A bad deploy of checkout.')] }, ran: ['read_log'] },
  // Not idempotent, so it's never run again: the model is told it may have run (decision 0003).
  'mid-tool-not-idempotent': {
    scripts: { triage: [say('Checked; it restarted.')] },
    ran: [],
    interrupted: true,
  },
  'tree-mid-sub-run': {
    scripts: {
      researcher: [say('A bad deploy of checkout.')],
      triage: [say('The researcher found a bad deploy.')],
    },
    ran: [],
  },
  'approval-pending': {
    scripts: { triage: [say('Payments on-call is paged.')] },
    decide: true,
    ran: ['page_oncall'],
  },
  snapshot: { scripts: { triage: [say('Nothing in a hundred pages.')] }, ran: [] },
  'snapshot-older': { scripts: { triage: [say('Nothing in a hundred pages.')] }, ran: [] },
  // Its step's tools had finished, so the summary is asked for again before the next step.
  'mid-compaction': {
    scripts: {
      investigator: [
        say('Checkout 502s since the 14:02 deploy.'),
        say('A bad deploy of checkout.'),
      ],
    },
    ran: [],
    compacting: true,
  },
};

describe('the fixtures', () => {
  it('include a folder with every run the script records', () => {
    const names = [...JOURNAL_RUNS, OLDER_SNAPSHOT].map((r) => r.name).sort();
    const complete = folders.filter((folder) => {
      const have = fixtures.filter(([f]) => f === folder).map(([, name]) => name);
      return names.every((name) => have.includes(name));
    });
    expect(complete).not.toEqual([]);
  });

  it.each(fixtures)('%s/%s is a run the script records', (_, name, fixture) => {
    const run = [...JOURNAL_RUNS, OLDER_SNAPSHOT].find((r) => r.name === name);
    expect(run).toEqual(fixture.run);
  });
});

describe.each(fixtures)('%s/%s', (_, name, fixture) => {
  it('folds with readRun to the state its version printed', async () => {
    const { agents } = await setUp(fixture);
    for (const id of Object.keys(fixture.streams)) {
      const { agent, runId } = streamOf(agents, id);
      const { state } = await readRun(agent, runId);
      expect(state, id).toEqual(fixture.states[id]);
    }
  });

  it.runIf(!fixture.run.finished)(
    'resumes at the step it was on, runs no unsafe tool again, and finishes',
    async () => {
      const resume = RESUMES[name];
      if (resume === undefined) throw new Error(`no resume for ${name}: add one to RESUMES`);
      const { kit, memory, agents, requests, ran } = await setUp(fixture, resume.scripts);
      const root = rootOf(fixture);
      const before = fixture.states[root] as RunState;
      const { agent, runId } = streamOf(agents, root);
      const ref = kit.system.spawn(agent.run(runId, { input: INPUT }), runId);
      await kit.settle();
      if (resume.decide === true) {
        const [callId] = Object.keys(before.approvals);
        if (callId === undefined) throw new Error(`${name} has no call waiting`);
        ref.tell({ type: 'decide', runId, callId, approved: true, by: 'incident-lead' });
        await kit.settle();
      }

      for (const [id, events] of Object.entries(fixture.streams)) {
        const after = await eventsOf(memory, id);
        // Nothing it had journaled changed, and it finished as the model said.
        expect(after.slice(0, events.length), id).toEqual(events.map((e) => e.event));
        expect(after.at(-1), id).toMatchObject({ type: 'runFinished', outcome: 'completed' });
      }

      // At the step it was on: its next model call starts from the transcript it had, with the
      // step's tool results if it was waiting on tools, and is the next step.
      const [first] = requests[agent.name as keyof Requests];
      const waitingOnModel = before.pending.kind === 'model';
      expect(first?.transcript.slice(0, before.transcript.length)).toEqual(before.transcript);
      const added = (await eventsOf(memory, root)).slice(fixture.streams[root]?.length ?? 0);
      if (resume.compacting === true) {
        // Its summary first, of the transcript it had, then the step from the summary (0031).
        expect(first?.transcript).toEqual([
          ...before.transcript,
          { role: 'user', text: COMPACTION_PROMPT },
        ]);
        expect(added.slice(0, 2)).toMatchObject([
          { type: 'transcriptCompacted', step: before.step + 1 },
          { type: 'modelResponded', step: before.step + 1 },
        ]);
      } else {
        expect(first?.transcript).toHaveLength(before.transcript.length + (waitingOnModel ? 0 : 1));
      }
      expect(added.find((e) => e.type === 'modelResponded')).toMatchObject({
        step: before.step + 1,
      });
      // A sub-run stopped mid-way resumes at its own step, under the parent that recovered it.
      for (const [id, state] of Object.entries(fixture.states)) {
        if (id === root || (state as RunState).phase !== 'running') continue;
        expect(requests.researcher[0]?.transcript, id).toEqual((state as RunState).transcript);
      }

      // Only the tools that were safe to run again, or never started, ran.
      expect(ran.map((r) => r.tool)).toEqual(resume.ran);
      if (resume.interrupted === true) {
        expect(added[0]).toMatchObject({
          type: 'toolFinished',
          result: { ok: false, error: INTERRUPTED },
        });
      }
    },
  );

  it.runIf(Object.keys(fixture.snapshots).length > 0)(
    "recovers from its snapshot only when the snapshot is the reader's version",
    async () => {
      const { kit, agents } = await setUp(fixture, RESUMES[name]?.scripts);
      const root = rootOf(fixture);
      const { agent, runId } = streamOf(agents, root);
      kit.system.spawn(agent.run(runId, { input: INPUT }), runId);
      await kit.settle();
      const snapshot = fixture.snapshots[root];
      const recovered = kit.events.find((e) => e.type === 'recovered' && e.persistenceId === root);
      // Skipped, the run folds from its events: the older snapshot's state says it finished, so
      // using it would end the run without a word from the model.
      expect(recovered).toMatchObject({
        snapshotSeq: snapshot?.version === SNAPSHOTS.version ? snapshot.seq : 0,
      });
    },
  );
});

describe('an event the fold doesn’t know', () => {
  /** A journal from a newer version, with an event this one has never seen. */
  const newer = (version?: string, unknown: unknown = { type: 'contextCompacted', step: 1 }) => ({
    run: { name: 'newer', about: 'From a newer version.', finished: false },
    steadfast: version ?? 'unknown',
    troupe: '1.4.0',
    streams: {
      'run-triage-newer': [
        {
          seq: 1,
          timestamp: 0,
          version: 1,
          tags: ['steadfast.run'],
          event: {
            type: 'runStarted',
            agent: 'triage',
            model: 'scripted',
            input: INPUT,
            startedAt: 0,
            ...(version === undefined ? {} : { version }),
          },
        },
        { seq: 2, timestamp: 0, version: 1, tags: [], event: unknown },
      ],
    },
    snapshots: {},
    states: {},
  });

  it('fails readRun with an error naming the version that wrote it and this one', async () => {
    const { agents } = await setUp(newer('1.1.0'));
    await expect(readRun(agents.triage, 'newer')).rejects.toThrow(
      `Steadfast ${VERSION} can't fold this run's journal: it has an event of type ` +
        `"contextCompacted", which ${VERSION} doesn't know, in a run started by Steadfast 1.1.0.`,
    );
  });

  it('says so when the journal recorded no version, or the event has no type', async () => {
    const { agents } = await setUp(newer(undefined, { step: 1 }));
    await expect(readRun(agents.triage, 'newer')).rejects.toThrow(
      /it has an event with no type, .* in a run started by a version that didn't record one/,
    );
  });

  it('fails foldRun the same way', async () => {
    const fixture = newer('1.1.0');
    const { agents } = await setUp(fixture);
    const events = fixture.streams['run-triage-newer'].map((e) => e.event as RunEvent);
    expect(() => foldRun(agents.triage, 'newer', events)).toThrow(/Steadfast 1\.1\.0/);
  });

  it('fails the run’s recovery, so it never resumes in the wrong place', async () => {
    const { kit, memory, agents, requests } = await setUp(newer('1.1.0'), {
      triage: [say('Resumed anyway.')],
    });
    kit.system.spawn(agents.triage.run('newer', { input: INPUT }), 'newer');
    await kit.settle();
    const failed = kit.events.find((e) => e.type === 'failed' && e.path === '/user/newer');
    expect(failed?.type === 'failed' ? String(failed.error) : '').toMatch(/Steadfast 1\.1\.0/);
    expect(await eventsOf(memory, 'run-triage-newer')).toHaveLength(2);
    expect(requests.triage).toEqual([]);
  });
});
