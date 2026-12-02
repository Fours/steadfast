// Task 5: the recording is the triage run, finished. Replayed against the same system prompt it
// matches, and against a changed one it leaves at the first step, for its system prompt. The same
// holds for a recording the check makes itself, of a longer run with another prompt.
import assert from 'node:assert/strict';
import { startRun, type Agent } from '@kylewillett/steadfast';
import { foldRecording, record, type AgentEnv, type Recording } from '@kylewillett/steadfast/evals';
import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { fn, whileAdvancing, type Check, type Solution } from './lib.ts';

type TriageAgent = (env: AgentEnv, system?: string) => Agent;
type PromptCheck = { matched: true } | { matched: false; step: number; why: string };
type CheckSystemPrompt = (recording: Recording, system: string) => Promise<PromptCheck>;

export const entry = 'evals.ts';

const SYSTEM = 'You triage production incidents. Find the cause, then say what to do next.';

/** Whether `got` says the run left the recording at `step`, for its system prompt. */
function leftForPrompt(got: PromptCheck, step: number, what: string): void {
  assert.ok(!got.matched, `${what}: a changed system prompt leaves the recording`);
  assert.equal(got.step, step, `${what}: it leaves at the first step, ${String(step)}`);
  assert.match(got.why, /system prompt/i, `${what}: \`why\` says the system prompt changed`);
}

/** Records a run of the solution's agent with `system`, on a model of the check's. */
async function ownRecording(triageAgent: TriageAgent, system: string): Promise<Recording> {
  const kit = createTestKit();
  try {
    const model = scriptedModel(
      [
        callTool('read_log', { service: 'checkout' }, { id: 'read-1' }),
        callTool('read_log', { service: 'payments' }, { id: 'read-2' }),
        say('Payments is out of database connections.'),
      ],
      // Not the testkit's default name, so a replay that names its stand-in anything but the
      // recorded model's name leaves the recording at the model, not at the system prompt.
      { name: 'check-model' },
    );
    const env: AgentEnv = {
      model: () => model,
      persistence: inMemoryPersistence(),
      clock: () => kit.scheduler.now(),
    };
    const run = startRun(kit.system, triageAgent(env, system), 'incident-77', {
      input: 'Checkout is slow.',
    });
    await whileAdvancing(run.done, (ms) => kit.advance(ms), "the check's own run");
    return await record([triageAgent(env, system)], 'incident-77');
  } finally {
    await kit.shutdown();
  }
}

export async function check(solution: Solution): Promise<void> {
  const triageAgent = fn(solution, 'triageAgent') as TriageAgent;
  const recordIncident = fn(solution, 'recordIncident') as () => Promise<Recording>;
  const checkSystemPrompt = fn(solution, 'checkSystemPrompt') as CheckSystemPrompt;
  assert.equal(solution['SYSTEM_PROMPT'], SYSTEM, 'SYSTEM_PROMPT is the prompt the task gives');

  const recording = await recordIncident();
  assert.deepEqual(
    recording.root,
    { agent: 'triage', runId: 'incident-4211' },
    'the recording is of run incident-4211 of the triage agent',
  );
  const { state, steps } = foldRecording(recording, 'incident-4211');
  assert.equal(state.outcome, 'completed', 'the recorded run finished');
  assert.equal(state.input, 'Checkout is returning 502s.', 'on the input the task gives');
  const firstStep = steps[0];
  assert.ok(firstStep !== undefined, 'the recorded run has steps');
  assert.equal(firstStep.request.system, SYSTEM, 'with SYSTEM_PROMPT');
  assert.equal(firstStep.tools[0]?.name, 'read_log', 'its first step reads a log');
  assert.equal(
    state.text,
    'Payments is timing out. Roll back its last deploy.',
    'and it answers as the task gives',
  );
  const first = firstStep.step;

  assert.deepEqual(
    await checkSystemPrompt(recording, SYSTEM),
    { matched: true },
    'the same system prompt matches the recording',
  );
  leftForPrompt(await checkSystemPrompt(recording, `${SYSTEM} Be brief.`), first, 'recordIncident');

  const terse = 'You triage incidents. Be terse.';
  const own = await ownRecording(triageAgent, terse);
  assert.deepEqual(
    await checkSystemPrompt(own, terse),
    { matched: true },
    'a recording made with another prompt matches that prompt',
  );
  leftForPrompt(await checkSystemPrompt(own, SYSTEM), first, "the check's own recording");
}

export default { entry, check } satisfies Check;
