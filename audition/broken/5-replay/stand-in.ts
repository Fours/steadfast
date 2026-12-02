// Task 5, broken the way round one's haiku-1 was: the replay's stand-in model is the testkit's,
// named `scripted`, not the recorded model's name. It matches only recordings made on a model of
// that name, and leaves any other at its first step for the model, not for the system prompt.
import { replay, type AgentEnv, type Recording } from '@kylewillett/steadfast/evals';
import { scriptedModel } from '@kylewillett/steadfast/testkit';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { triageAgent, type PromptCheck } from '../../reference/5-replay/evals.ts';

export { SYSTEM_PROMPT, triageAgent, recordIncident } from '../../reference/5-replay/evals.ts';

export async function checkSystemPrompt(
  recording: Recording,
  system: string,
): Promise<PromptCheck> {
  const env: AgentEnv = {
    model: () => scriptedModel([]),
    persistence: inMemoryPersistence(),
    clock: () => 0,
  };
  const result = await replay(recording, [triageAgent(env, system)]);
  return result.kind === 'matched'
    ? { matched: true }
    : { matched: false, step: result.step, why: result.reason.message };
}
