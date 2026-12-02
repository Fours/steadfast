I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I want an incident-triage agent that hands log reading to a log-analyst agent of its own. Please write `triage.ts`, exporting:

```ts
import type { Agent, Model, RunReport } from '@kylewillett/steadfast';
import type { ActorSystem } from '@kylewillett/troupe';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface TriageDeps {
  /** The model for each agent, by the agent's name. */
  model(agentName: string): Model;
  persistence: Persistence;
  /** The clock the agents tell time by. */
  clock: () => number;
  /** Reads the last lines of a service's log. It only reads. */
  readLog(service: string): Promise<string[]>;
}

/** The log analyst, named `log-analyst`. */
export function analystAgent(deps: TriageDeps): Agent;

/** The triage agent, named `triage`. */
export function triageAgent(deps: TriageDeps): Agent;

export interface Incident {
  /** Resolves with the triage run's report once it finishes. */
  readonly done: Promise<RunReport>;
  /** Stops the incident: the triage agent, and the analyst if it's working. */
  cancel(reason: string): void;
}

/** Starts triage run `runId` in `system`, on `input`. */
export function startIncident(
  system: ActorSystem,
  deps: TriageDeps,
  runId: string,
  input: string,
): Incident;
```

- The analyst has one tool, `read_log`, which takes `{ service: string }` and returns the log's lines.
- The triage agent has one tool, `ask_analyst`, which gives the analyst a task and returns what it found. The analyst works on each task as an agent of its own.
- An analyst that goes round in circles must not burn through the incident's budget: it gets at most 3 model calls for each task, however much the triage agent has left. When it runs out, the triage agent should carry on without its answer.
- Cancelling an incident must stop everything working on it, the analyst included, and both should be recorded as cancelled.

Write Vitest tests in `triage.test.ts` that show the analyst stopping after 3 model calls, and cancelling an incident while the analyst is reading a log. Use scripted models, with no real model calls and no real waiting. Run them with `npx vitest run`, and make sure they pass.
