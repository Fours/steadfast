// Task 4's reference: the analyst is a delegate, so each task is a sub-run with a journal of its
// own and the analyst's own budget of 3 steps. A cancel of the root cascades to the sub-run.
import {
  agent,
  delegate,
  startRun,
  tool,
  type Agent,
  type Model,
  type RunReport,
} from '@kylewillett/steadfast';
import type { ActorSystem } from '@kylewillett/troupe';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface TriageDeps {
  model(agentName: string): Model;
  persistence: Persistence;
  clock: () => number;
  readLog(service: string): Promise<string[]>;
}

export function analystAgent(deps: TriageDeps): Agent {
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
    run: ({ service }: { service: string }) => deps.readLog(service),
  });
  return agent({
    name: 'log-analyst',
    model: deps.model('log-analyst'),
    system: 'You read service logs and say what they show. Quote the lines that matter.',
    tools: [readLog],
    budget: { maxSteps: 3 },
    persistence: deps.persistence,
    clock: deps.clock,
  });
}

export function triageAgent(deps: TriageDeps): Agent {
  return agent({
    name: 'triage',
    model: deps.model('triage'),
    system: 'You triage production incidents. Ask the log analyst to read logs for you.',
    tools: [
      delegate(analystAgent(deps), {
        name: 'ask_analyst',
        description: 'Give the log analyst a task, such as "find errors in checkout".',
      }),
    ],
    persistence: deps.persistence,
    clock: deps.clock,
  });
}

export interface Incident {
  readonly done: Promise<RunReport>;
  cancel(reason: string): void;
}

export function startIncident(
  system: ActorSystem,
  deps: TriageDeps,
  runId: string,
  input: string,
): Incident {
  const run = startRun(system, triageAgent(deps), runId, { input });
  return {
    done: run.done,
    cancel: (reason) => {
      run.cancel(reason);
    },
  };
}
