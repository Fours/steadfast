I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I want to keep a recording of an agent's run, and check later whether a change to the agent's system prompt would still give the same run, without calling a model. Please write `evals.ts`, exporting:

```ts
import type { Agent } from '@kylewillett/steadfast';
import type { AgentEnv, Recording } from '@kylewillett/steadfast/evals';

export const SYSTEM_PROMPT =
  'You triage production incidents. Find the cause, then say what to do next.';

/** The triage agent, named `triage`, on `env`'s model, persistence and clock. */
export function triageAgent(env: AgentEnv, system?: string): Agent;

/** Runs the triage agent once on a scripted model, and returns the run's recording. */
export function recordIncident(): Promise<Recording>;

export type PromptCheck =
  | { matched: true }
  | {
      matched: false;
      /** The step at which the run left its recording. */
      step: number;
      /** Why it left, in a sentence. */
      why: string;
    };

/**
 * Replays `recording` against the triage agent with `system` as its system prompt, with no model
 * calls, and says whether the run still matches the recording, or where and why it leaves it.
 */
export function checkSystemPrompt(recording: Recording, system: string): Promise<PromptCheck>;
```

- The triage agent's system prompt is `system` if it's given, and `SYSTEM_PROMPT` if not. It has one tool, `read_log`, which takes `{ service: string }` and returns `['checkout: upstream payments timed out after 30000 ms']` for any service.
- `recordIncident` runs it as run `incident-4211`, on the input `Checkout is returning 502s.`, with a scripted model that first reads checkout's log, then answers `Payments is timing out. Roll back its last deploy.`
- `checkSystemPrompt` must work for any recording of the triage agent, not only the one `recordIncident` makes.

Write Vitest tests in `evals.test.ts` that record the run, check it against the same system prompt and against a changed one, and show what each says. Run them with `npx vitest run`, and make sure they pass.
