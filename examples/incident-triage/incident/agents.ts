// The incident's two agents: the triage agent, and the log analyst it hands log reading to. The
// example and the demo build the same tree, each on its own models, storage and clock.

import type { Persistence } from '@kylewillett/troupe/persistence';
import {
  agent,
  delegate,
  type Agent,
  type ContextOptions,
  type Model,
} from '@kylewillett/steadfast';
import type { Tools } from './tools.ts';

/** What the person reporting the incident says: every incident's input. */
export const INPUT = 'Checkout is returning 502s. Find the cause, and page the team that owns it.';

/** The triage agent's system prompt. */
export const TRIAGE_SYSTEM =
  'You triage production incidents. Ask the log analyst to read logs for you, check metrics ' +
  "yourself, page the owning team's on-call once you're sure, then say what to do next. Never " +
  'page a team twice for one incident: if a page may not have gone out, say so instead of paging ' +
  'again. If a person denies a page, say so, and suggest another way to reach the team.';

/** The log analyst's system prompt. */
export const ANALYST_SYSTEM =
  'You read service logs and say what they show. Quote the lines that matter.';

/** The triage agent's name, which its runs' stream ids carry. */
export const TRIAGE_AGENT = 'triage';
/** The log analyst's name. */
export const ANALYST_AGENT = 'log-analyst';

/** The run's deadline: fifteen minutes, so a page nobody answers in ten still gets reported. */
export const DEADLINE_MS = 15 * 60_000;

/** The triage agent's token budget, for its whole tree. */
export const MAX_TOKENS = 200_000;

/** The log analyst's step budget. */
export const ANALYST_MAX_STEPS = 10;

/** What {@link incidentAgents} builds the tree from. */
export interface IncidentAgentsOptions {
  readonly models: { readonly triage: Model; readonly analyst: Model };
  readonly tools: Tools;
  readonly persistence: Persistence;
  /** The agents' wall clock. Default: the real one. */
  readonly clock?: () => number;
  /** The triage agent's deadline, in ms. Default {@link DEADLINE_MS}. */
  readonly deadlineMs?: number;
  /** The triage agent's token budget, its whole tree's. Default {@link MAX_TOKENS}. */
  readonly maxTokens?: number;
  /** The log analyst's step budget. Default {@link ANALYST_MAX_STEPS}. */
  readonly analystMaxSteps?: number;
  /** When the log analyst compacts its transcript. Default: it never does. */
  readonly analystContext?: ContextOptions;
}

/** The two agents of the incident's tree. */
export interface IncidentAgents {
  readonly triage: Agent;
  readonly analyst: Agent;
}

/** The incident's tree: the triage agent, which delegates log reading to the log analyst. */
export function incidentAgents(options: IncidentAgentsOptions): IncidentAgents {
  const { models, tools, persistence } = options;
  const clock = options.clock === undefined ? {} : { clock: options.clock };
  const analyst = agent({
    name: ANALYST_AGENT,
    model: models.analyst,
    system: ANALYST_SYSTEM,
    tools: [tools.readLog],
    budget: { maxSteps: options.analystMaxSteps ?? ANALYST_MAX_STEPS },
    ...(options.analystContext === undefined ? {} : { context: options.analystContext }),
    persistence,
    ...clock,
  });
  const triage = agent({
    name: TRIAGE_AGENT,
    model: models.triage,
    system: TRIAGE_SYSTEM,
    tools: [
      tools.queryMetrics,
      tools.pageOncall,
      delegate(analyst, {
        name: 'ask_log_analyst',
        description:
          'Give the log analyst a task, such as "find errors in checkout since 14:00". It reads ' +
          'service logs and says what they show.',
      }),
    ],
    budget: {
      maxSteps: 20,
      maxTokens: options.maxTokens ?? MAX_TOKENS,
      deadlineMs: options.deadlineMs ?? DEADLINE_MS,
    },
    persistence,
    ...clock,
  });
  return { triage, analyst };
}
