// Records the journals of scripts/journal-runs.ts's runs from a build of Steadfast, as fixtures that
// every later build folds and resumes (decision 0027). Each run goes on Troupe's testkit, with the
// in-memory journal on virtual time, so a recording is the same every time it's made.
//
//   npm run journals:record                  dist/, into test/fixtures/journals/unreleased/
//   npm run journals:record -- 1.0.0         1.0.0 from npm, into test/fixtures/journals/1.0.0/
//   npm run journals:record -- 1.0.0 --out <dir>   anywhere else
//
// From npm, the version is installed in a clean folder of its own, with the Troupe its peer range
// picks, and both are loaded from there. A version's folder is never changed once it's committed,
// so the script refuses to write over one. Only `unreleased/` is recorded again. It never runs in
// CI, since a release's folder comes from npm.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { ActorRef } from '@kylewillett/troupe';
import type * as TroupePersistence from '@kylewillett/troupe/persistence';
import type { Journal, Persistence } from '@kylewillett/troupe/persistence';
import type * as TroupeTestkit from '@kylewillett/troupe/testkit';
import type { TestKit } from '@kylewillett/troupe/testkit';
import type { JsonValue, Model, ModelResponse, RunMsg } from '../src/index.ts';
import {
  agentsOf,
  INPUT,
  JOURNAL_RUNS,
  OLDER_SNAPSHOT,
  streamOf,
  type Agents,
  type Build,
  type Fixture,
  type FixtureEvent,
  type JournalRun,
} from './journal-runs.ts';

const root = resolve(import.meta.dirname, '..');

/** A build, with the Troupe it runs on. */
interface Loaded extends Build {
  readonly persistence: typeof TroupePersistence;
  readonly troupeTestkit: typeof TroupeTestkit;
  /** Steadfast's and Troupe's versions, from the package.json each was loaded from. */
  readonly versions: { readonly steadfast: string; readonly troupe: string };
}

/** dist/, and the repository's own Troupe. Node resolves the package's own name to dist/. */
async function fromDist(): Promise<Loaded> {
  if (!existsSync(join(root, 'dist', 'index.js'))) {
    throw new Error('record-journals: no dist/. Run `npm run build` first.');
  }
  return {
    steadfast: await import('@kylewillett/steadfast'),
    testkit: await import('@kylewillett/steadfast/testkit'),
    persistence: await import('@kylewillett/troupe/persistence'),
    troupeTestkit: await import('@kylewillett/troupe/testkit'),
    versions: {
      steadfast: versionOf(root),
      troupe: versionOf(join(root, 'node_modules', '@kylewillett', 'troupe')),
    },
  };
}

/** `version` from npm, installed in a clean folder with nothing from this repository. */
async function fromNpm(version: string): Promise<Loaded> {
  const dir = mkdtempSync(join(tmpdir(), 'steadfast-journals-'));
  writeFileSync(join(dir, 'package.json'), '{ "private": true, "type": "module" }\n');
  // npm installs the peer, Troupe, from Steadfast's range.
  execFileSync(
    'npm',
    ['install', '--silent', '--no-audit', '--no-fund', `@kylewillett/steadfast@${version}`],
    {
      cwd: dir,
      stdio: 'inherit',
    },
  );
  // Imported from a module in that folder, so every specifier resolves there, and Steadfast and
  // the testkit share one Troupe.
  const loader = join(dir, 'load.mjs');
  writeFileSync(
    loader,
    [
      "export * as steadfast from '@kylewillett/steadfast';",
      "export * as testkit from '@kylewillett/steadfast/testkit';",
      "export * as persistence from '@kylewillett/troupe/persistence';",
      "export * as troupeTestkit from '@kylewillett/troupe/testkit';",
      '',
    ].join('\n'),
  );
  const loaded = (await import(pathToFileURL(loader).href)) as Omit<Loaded, 'versions'>;
  const scope = join(dir, 'node_modules', '@kylewillett');
  return {
    ...loaded,
    versions: {
      steadfast: versionOf(join(scope, 'steadfast')),
      troupe: versionOf(join(scope, 'troupe')),
    },
  };
}

function versionOf(packageDir: string): string {
  const pkg = readFileSync(join(packageDir, 'package.json'), 'utf8');
  return (JSON.parse(pkg) as { version: string }).version;
}

/** A promise that never settles: a model call or a tool that's still running when the kill comes. */
function hold<T>(onHeld: () => void): Promise<T> {
  onHeld();
  return new Promise<T>(() => undefined);
}

/** What one run's recorder is given. */
interface Recorder {
  readonly b: Loaded;
  readonly kit: TestKit;
  readonly agents: (models: Partial<Env['models']>, run?: Env['run']) => Agents;
  /**
   * Spawns the root's run, named for the run being recorded: `agents.triage`'s, or for a run that
   * compacts, `agents.investigator`'s.
   */
  readonly spawn: (agents: Agents, limits?: { readonly maxTokens: number }) => ActorRef<RunMsg>;
  /** Runs the system, with no time passing, until `done` holds. For a run held open. */
  readonly until: (done: () => boolean) => Promise<void>;
}

type Env = Parameters<typeof agentsOf>[1];

/** Each run, played until its journal is what the fixture should hold. */
const RECORDERS: Record<string, (r: Recorder) => Promise<void>> = {
  async finished({ b, kit, agents, spawn }) {
    const { callTool, say } = b.testkit;
    spawn(
      agents({
        triage: script(b, [
          callTool('read_log', { service: 'checkout' }, { id: 'call_log' }),
          say('A bad deploy of checkout.'),
        ]),
      }),
    );
    await kit.settle();
  },

  async 'mid-model'({ b, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    spawn(
      agents({
        triage: script(b, [
          callTool('read_log', { service: 'checkout' }, { id: 'call_log' }),
          () => hold(() => (held = true)),
        ]),
      }),
    );
    await until(() => held);
  },

  async 'mid-tool'({ b, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    spawn(
      agents(
        { triage: script(b, [callTool('read_log', { service: 'checkout' }, { id: 'call_log' })]) },
        () => hold(() => (held = true)),
      ),
    );
    await until(() => held);
  },

  async 'mid-tool-not-idempotent'({ b, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    spawn(
      agents(
        {
          triage: script(b, [
            callTool('restart_service', { service: 'checkout' }, { id: 'call_restart' }),
          ]),
        },
        () => hold(() => (held = true)),
      ),
    );
    await until(() => held);
  },

  async tree({ b, kit, agents, spawn }) {
    const { callTool, say } = b.testkit;
    spawn(
      agents({
        triage: script(b, [
          callTool('research', { task: 'Find why checkout fails.' }, { id: 'call_research' }),
          say('The researcher found a bad deploy.'),
        ]),
        researcher: script(b, [
          callTool('read_log', { service: 'checkout' }, { id: 'call_sub_log' }),
          say('A bad deploy of checkout.'),
        ]),
      }),
    );
    await kit.settle();
  },

  async 'tree-mid-sub-run'({ b, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    spawn(
      agents({
        triage: script(b, [
          callTool('research', { task: 'Find why checkout fails.' }, { id: 'call_research' }),
        ]),
        researcher: script(b, [
          callTool('read_log', { service: 'checkout' }, { id: 'call_sub_log' }),
          () => hold(() => (held = true)),
        ]),
      }),
    );
    await until(() => held);
  },

  async 'tree-cancelled'({ b, kit, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    const ref = spawn(
      agents({
        triage: script(b, [
          callTool('research', { task: 'Find why checkout fails.' }, { id: 'call_research' }),
        ]),
        researcher: script(b, [
          callTool(
            'read_log',
            { service: 'checkout' },
            { id: 'call_sub_log', usage: { inputTokens: 40, outputTokens: 10 } },
          ),
          () => hold(() => (held = true)),
        ]),
      }),
    );
    await until(() => held);
    ref.tell({ type: 'cancel', reason: 'The incident was resolved.' });
    await kit.settle();
  },

  async 'approval-pending'({ b, kit, agents, spawn }) {
    const { callTool } = b.testkit;
    spawn(
      agents({
        triage: script(b, [callTool('page_oncall', { team: 'payments' }, { id: 'call_page' })]),
      }),
    );
    // It waits for a decision with no timeout, so nothing more happens.
    await kit.settle();
  },

  async 'approval-decided'({ b, kit, agents, spawn }) {
    const { callTool, say } = b.testkit;
    const ref = spawn(
      agents({
        triage: script(b, [
          callTool('page_oncall', { team: 'payments' }, { id: 'call_page' }),
          say('Payments on-call is paged.'),
        ]),
      }),
    );
    await kit.settle();
    await kit.advance(60_000);
    ref.tell({
      type: 'decide',
      runId: 'approval-decided',
      callId: 'call_page',
      approved: true,
      by: 'incident-lead',
      note: 'Go ahead.',
    });
    await kit.settle();
  },

  async cancelled({ b, kit, agents, spawn }) {
    const { callTool } = b.testkit;
    const ref = spawn(
      agents({
        triage: script(b, [callTool('page_oncall', { team: 'payments' }, { id: 'call_page' })]),
      }),
    );
    await kit.settle();
    ref.tell({ type: 'cancel', reason: 'The incident was resolved.' });
    await kit.settle();
  },

  async budget({ b, kit, agents, spawn }) {
    const { callTool } = b.testkit;
    spawn(
      agents({
        triage: script(b, [
          callTool(
            'read_log',
            { service: 'checkout' },
            { id: 'call_log', usage: { inputTokens: 90, outputTokens: 30 } },
          ),
        ]),
      }),
      { maxTokens: 100 },
    );
    await kit.settle();
  },

  async 'failed-attempts'({ b, kit, agents, spawn }) {
    const { callTool, faultyModel, overloaded, say } = b.testkit;
    const { RetryableToolError } = b.steadfast;
    let tries = 0;
    spawn(
      agents(
        {
          triage: faultyModel(
            script(b, [
              callTool('read_log', { service: 'checkout' }, { id: 'call_log' }),
              say('A bad deploy of checkout.'),
            ]),
            { step: 1, fail: [overloaded()] },
          ),
        },
        () => {
          tries += 1;
          if (tries === 1)
            return Promise.reject(new RetryableToolError('The log service was busy.'));
          return Promise.resolve({ lines: ['502 from upstream'] });
        },
      ),
    );
    // Each retry waits out its backoff on virtual time.
    await kit.advance(60_000);
    await kit.settle();
  },

  async snapshot({ b, agents, spawn, until }) {
    const { callTools } = b.testkit;
    let held = false;
    // Ten steps of ten calls: 111 events, so a snapshot at 100, well inside the default budget.
    const steps: ModelResponse[] = Array.from({ length: 10 }, (_, s) =>
      callTools(
        Array.from({ length: 10 }, (_, c) => ({
          name: 'read_log',
          input: { service: 'checkout', page: s * 10 + c + 1 },
          id: `call_${String(s + 1)}_${String(c + 1)}`,
        })),
      ),
    );
    spawn(agents({ triage: script(b, [...steps, () => hold(() => (held = true))]) }));
    await until(() => held);
  },

  async compacted({ b, kit, agents, spawn }) {
    const { callTool, say } = b.testkit;
    // The scripted model answers in order: the summary is its second answer.
    spawn(
      agents({
        investigator: script(b, [
          callTool(
            'read_log',
            { service: 'checkout' },
            { id: 'call_log', usage: { inputTokens: 900, outputTokens: 150 } },
          ),
          say('Checkout 502s since the 14:02 deploy. read_log showed pool exhaustion.', {
            usage: { inputTokens: 1_100, outputTokens: 40 },
          }),
          say('A bad deploy of checkout.'),
        ]),
      }),
    );
    await kit.settle();
  },

  async 'mid-compaction'({ b, agents, spawn, until }) {
    const { callTool } = b.testkit;
    let held = false;
    spawn(
      agents({
        investigator: script(b, [
          callTool(
            'read_log',
            { service: 'checkout' },
            { id: 'call_log', usage: { inputTokens: 900, outputTokens: 150 } },
          ),
          () => hold(() => (held = true)),
        ]),
      }),
    );
    await until(() => held);
  },
};

type Entry = Parameters<Build['testkit']['scriptedModel']>[0][number];

function script(b: Build, entries: readonly Entry[]): Model {
  return b.testkit.scriptedModel(entries);
}

/** A model for an agent the run never asks. */
function unused(b: Build): Model {
  return b.testkit.scriptedModel([]);
}

async function record(b: Loaded, run: JournalRun): Promise<Fixture> {
  const recorder = RECORDERS[run.name];
  if (recorder === undefined) throw new Error(`record-journals: no recorder for ${run.name}`);
  const kit = b.troupeTestkit.createTestKit();
  const clock = (): number => kit.scheduler.now();
  const memory = b.persistence.inMemoryPersistence({ clock });
  // The order streams were first written in, the root's first, since the store can't list them.
  const ids: string[] = [];
  const journal: Journal = {
    append(id, expectedSeq, events) {
      if (!ids.includes(id)) ids.push(id);
      return memory.journal.append(id, expectedSeq, events);
    },
    read: (id, fromSeq, limit) => memory.journal.read(id, fromSeq, limit),
    readByTag: (tag, afterOffset, limit) => memory.journal.readByTag(tag, afterOffset, limit),
  };
  const persistence: Persistence = { ...memory, journal };
  let made: Agents | undefined;
  const agents = (models: Partial<Env['models']>, run?: Env['run']): Agents => {
    made = agentsOf(b, {
      persistence,
      clock,
      models: {
        triage: models.triage ?? unused(b),
        researcher: models.researcher ?? unused(b),
        investigator: models.investigator ?? unused(b),
      },
      run: run ?? ((tool, input) => Promise.resolve({ tool, input } as JsonValue)),
    });
    return made;
  };
  await recorder({
    b,
    kit,
    agents,
    spawn: (a, limits) => {
      const rootAgent = run.compacts === true ? a.investigator : a.triage;
      if (rootAgent === undefined) throw new Error(`record-journals: no agent for ${run.name}`);
      return kit.system.spawn(
        rootAgent.run(run.name, { input: INPUT, ...(limits === undefined ? {} : { limits }) }),
        run.name,
      );
    },
    async until(done) {
      for (let i = 0; i < 100_000 && !done(); i++) {
        kit.scheduler.runReady();
        await new Promise((r) => setImmediate(r));
      }
      if (!done()) throw new Error(`record-journals: ${run.name} never got where it stops`);
      // Whatever was in flight when it got there, a snapshot's save among them, lands.
      for (let i = 0; i < 100; i++) {
        kit.scheduler.runReady();
        await new Promise((r) => setImmediate(r));
      }
    },
  });
  if (made === undefined) throw new Error(`record-journals: ${run.name} made no agents`);
  const fixture: Fixture = {
    steadfast: b.versions.steadfast,
    troupe: b.versions.troupe,
    run,
    streams: {},
    snapshots: {},
    states: {},
  };
  const streams: Record<string, FixtureEvent[]> = {};
  const snapshots: Record<string, Fixture['snapshots'][string]> = {};
  const states: Record<string, unknown> = {};
  for (const id of ids) {
    const stored = await memory.journal.read(id, 1, 100_000);
    streams[id] = stored.map(({ seq, timestamp, version, tags, event }) => ({
      seq,
      timestamp,
      version,
      tags,
      event,
    }));
    const snapshot = await memory.snapshots.load(id);
    if (snapshot !== undefined) {
      snapshots[id] = { seq: snapshot.seq, version: snapshot.version, state: snapshot.state };
    }
    const { agent, runId } = streamOf(made, id);
    states[id] = (await b.steadfast.readRun(agent, runId)).state;
  }
  const finished = (streams[ids[0] ?? ''] ?? []).some(
    (e) => (e.event as { type?: unknown }).type === 'runFinished',
  );
  if (finished !== run.finished) {
    throw new Error(`record-journals: ${run.name} ${finished ? 'finished' : "didn't finish"}`);
  }
  await kit.shutdown();
  return { ...fixture, streams, snapshots, states };
}

/** Whether `b`'s `agent()` takes `context`, so it can make `investigator`. */
function makesInvestigator(b: Loaded): boolean {
  const persistence = b.persistence.inMemoryPersistence();
  const agents = agentsOf(b, {
    persistence,
    clock: () => 0,
    models: { triage: unused(b), researcher: unused(b) },
    run: () => Promise.resolve(null),
  });
  return agents.investigator !== undefined;
}

/** `snapshot`'s journal with a snapshot from an older version, which would fold it as finished. */
function olderSnapshot(of: Fixture): Fixture {
  const [id, snapshot] = Object.entries(of.snapshots)[0] ?? [];
  if (id === undefined || snapshot === undefined) {
    throw new Error('record-journals: the snapshot run saved no snapshot');
  }
  const state = snapshot.state as Record<string, unknown>;
  const finished = { ...state, phase: 'finished', pending: { kind: 'none' }, outcome: 'completed' };
  return {
    ...of,
    run: OLDER_SNAPSHOT,
    snapshots: { [id]: { seq: snapshot.seq, version: 1, state: finished } },
  };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: { out: { type: 'string' } },
    allowPositionals: true,
  });
  const version = positionals[0];
  const label = version ?? 'unreleased';
  const out = values.out ?? join(root, 'test', 'fixtures', 'journals', label);
  if (version !== undefined && values.out === undefined && existsSync(out)) {
    throw new Error(`record-journals: ${out} exists, and a release's folder is never changed`);
  }
  const b = version === undefined ? await fromDist() : await fromNpm(version);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const write = (fixture: Fixture): void => {
    writeFileSync(join(out, `${fixture.run.name}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  };
  // A build before 1.1.0 can't make the agent that compacts, so it records the runs it can.
  const canCompact = makesInvestigator(b);
  const runs = JOURNAL_RUNS.filter((run) => canCompact || run.compacts !== true);
  for (const run of runs) {
    const fixture = await record(b, run);
    write(fixture);
    if (run.name === 'snapshot') write(olderSnapshot(fixture));
  }
  console.log(
    `record-journals: ${String(runs.length + 1)} runs from Steadfast ${b.versions.steadfast} on Troupe ${b.versions.troupe}, written to ${out}`,
  );
}

await main();
