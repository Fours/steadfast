// Task 5's reference: a recording is the run's journals and its agent, and replay answers each
// model call from it while the request matches. A changed system prompt is a request the model
// was never asked, so the replay leaves the recording there and says why.
import { agent, startRun, tool, type Agent } from '@kylewillett/steadfast';
import { record, replay, type AgentEnv, type Recording } from '@kylewillett/steadfast/evals';
import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';
import { createActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';

export const SYSTEM_PROMPT =
  'You triage production incidents. Find the cause, then say what to do next.';

export function triageAgent(env: AgentEnv, system: string = SYSTEM_PROMPT): Agent {
  const readLog = tool({
    name: 'read_log',
    description: "Read the last lines of a service's log.",
    input: {
      type: 'object',
      properties: { service: { type: 'string' } },
      required: ['service'],
      additionalProperties: false,
    },
    idempotent: true,
    run: () => Promise.resolve(['checkout: upstream payments timed out after 30000 ms']),
  });
  return agent({
    name: 'triage',
    model: env.model('triage'),
    system,
    tools: [readLog],
    persistence: env.persistence,
    clock: env.clock,
  });
}

export async function recordIncident(): Promise<Recording> {
  const model = scriptedModel([
    callTool('read_log', { service: 'checkout' }),
    say('Payments is timing out. Roll back its last deploy.'),
  ]);
  const system = createActorSystem();
  let now = 0;
  const env: AgentEnv = {
    model: () => model,
    persistence: inMemoryPersistence(),
    clock: () => now++,
  };
  try {
    await startRun(system, triageAgent(env), 'incident-4211', {
      input: 'Checkout is returning 502s.',
    }).done;
    return await record([triageAgent(env)], 'incident-4211');
  } finally {
    await system.terminate();
  }
}

export type PromptCheck = { matched: true } | { matched: false; step: number; why: string };

export async function checkSystemPrompt(
  recording: Recording,
  system: string,
): Promise<PromptCheck> {
  // replay() answers from the recording, on its own persistence and clock, so the env's are
  // placeholders. Its model's name must be the recorded one, or the replay leaves at once: another
  // model would answer.
  const recorded = recording.agents.find((a) => a.name === recording.root.agent);
  if (recorded === undefined) throw new TypeError('the recording has no root agent');
  const env: AgentEnv = {
    model: () => ({ name: recorded.model, call: () => Promise.reject(new Error('replayed')) }),
    persistence: inMemoryPersistence(),
    clock: () => 0,
  };
  const result = await replay(recording, [triageAgent(env, system)]);
  return result.kind === 'matched'
    ? { matched: true }
    : { matched: false, step: result.step, why: result.reason.message };
}
