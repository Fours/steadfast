// Task 4: the analyst is a sub-run with a budget of its own. One that never answers stops after 3
// model calls, and the triage run carries on. Cancelling an incident while the analyst reads a log
// finishes both runs `cancelled`, in their journals.
import assert from 'node:assert/strict';
import {
  readRun,
  type Agent,
  type Model,
  type ModelRequest,
  type RunReport,
} from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import type { ActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { advanceUntil, fn, stepModel, whileAdvancing, type Check, type Solution } from './lib.ts';

type Deps = {
  model(agentName: string): Model;
  persistence: Persistence;
  clock: () => number;
  readLog(service: string): Promise<string[]>;
};
type MakeAgent = (deps: Deps) => Agent;
type Incident = { readonly done: Promise<RunReport>; cancel(reason: string): void };
type StartIncident = (system: ActorSystem, deps: Deps, runId: string, input: string) => Incident;

export const entry = 'triage.ts';

const INPUT = 'Checkout is returning 502s.';

/** The triage model: one task for the analyst, then an answer. */
const triageModel = () =>
  stepModel(
    [
      () => callTool('ask_analyst', { task: 'Find errors in checkout.' }, { id: 'ask-1' }),
      () => say('Roll back the last checkout deploy.'),
    ],
    'triage-model',
  );

/** The analyst's model: reads checkout's log at every step, and answers after `readsFirst`. */
function analystModel(readsFirst: number): Model & { calls: number } {
  const model = {
    name: 'analyst-model',
    calls: 0,
    call(request: ModelRequest) {
      model.calls++;
      const step = request.transcript.filter((t) => t.role === 'assistant').length;
      return Promise.resolve(
        step < readsFirst
          ? callTool('read_log', { service: 'checkout' }, { id: `read-${String(step + 1)}` })
          : say('checkout: upstream payments timed out.'),
      );
    },
  };
  return model;
}

/** The sub-run the triage run delegated to, from its journal. */
async function subRunOf(triage: Agent, runId: string): Promise<string> {
  const { steps } = await readRun(triage, runId);
  const sub = steps.flatMap((s) => s.tools).find((t) => t.subRun !== undefined)?.subRun;
  assert.ok(sub !== undefined, 'ask_analyst starts the analyst as a sub-run of the triage run');
  return sub.runId;
}

export async function check(solution: Solution): Promise<void> {
  const analystAgent = fn(solution, 'analystAgent') as MakeAgent;
  const triageAgent = fn(solution, 'triageAgent') as MakeAgent;
  const startIncident = fn(solution, 'startIncident') as StartIncident;

  const deps = (
    kit: ReturnType<typeof createTestKit>,
    analyst: Model,
    readLog: Deps['readLog'],
  ): Deps => {
    const triage = triageModel();
    return {
      model(name) {
        if (name === 'triage') return triage;
        if (name === 'log-analyst') return analyst;
        assert.fail(`deps.model was asked for an agent named ${name}`);
      },
      persistence: inMemoryPersistence(),
      clock: () => kit.scheduler.now(),
      readLog,
    };
  };

  // An analyst that never answers.
  const kit = createTestKit();
  try {
    const looping = analystModel(Number.POSITIVE_INFINITY);
    const d = deps(kit, looping, (service) => Promise.resolve([`${service}: GET /pay 502`]));
    assert.equal(analystAgent(d).name, 'log-analyst', 'the analyst is named `log-analyst`');
    assert.equal(triageAgent(d).name, 'triage', 'the triage agent is named `triage`');
    const incident = startIncident(kit.system, d, 'incident-1', INPUT);
    const report = await whileAdvancing(incident.done, (ms) => kit.advance(ms), 'the incident');
    assert.equal(
      looping.calls,
      3,
      `the analyst stops after 3 model calls on its task, but it made ${String(looping.calls)}`,
    );
    assert.equal(report.outcome, 'completed', 'the triage run carries on without its answer');
    const sub = await subRunOf(triageAgent(d), 'incident-1');
    const analyst = await readRun(analystAgent(d), sub);
    assert.equal(
      analyst.state.outcome,
      'stepsExceeded',
      "the analyst's run ends on its own budget",
    );
  } finally {
    await kit.shutdown();
  }

  // Cancelled while the analyst reads a log.
  const other = createTestKit();
  try {
    const reads: string[] = [];
    const d = deps(other, analystModel(1), (service) => {
      reads.push(service);
      return new Promise<never>(() => undefined);
    });
    const incident = startIncident(other.system, d, 'incident-2', INPUT);
    incident.done.catch(() => undefined);
    await advanceUntil(
      () => reads.length === 1,
      (ms) => other.advance(ms),
      "the analyst's read",
    );
    incident.cancel('Resolved upstream.');
    const report = await whileAdvancing(
      incident.done,
      (ms) => other.advance(ms),
      'the cancelled incident',
    );
    assert.equal(report.outcome, 'cancelled', 'a cancelled incident ends `cancelled`');
    const sub = await subRunOf(triageAgent(d), 'incident-2');
    const analyst = await readRun(analystAgent(d), sub);
    assert.equal(
      analyst.state.outcome,
      'cancelled',
      "cancelling the incident cancels the analyst's run too, in its journal",
    );
    assert.equal(reads.length, 1, 'nothing reads the log again after the cancel');
  } finally {
    await other.shutdown();
  }
}

export default { entry, check } satisfies Check;
