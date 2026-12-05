// The runs whose journals are fixtures (decision 0027), and the agents they run on, shared by
// scripts/record-journals.ts, which records them from a build of Steadfast, and
// test/journals.test.ts, which folds and resumes them on the current one. Both pass in the build's
// modules, so the same definitions run on `dist/`, on a version installed from npm, and on `src/`.
//
// A run's id is its name, so its streams are `run-triage-<name>` and, for a tree,
// `run-researcher-<name>-...`. Agents' names and tools are part of what a fixture is read with:
// changing them makes every recorded folder unreadable, so add new ones instead.

import type { Persistence } from '@kylewillett/troupe/persistence';
import type * as Steadfast from '../src/index.ts';
import type { Agent, JsonValue, Model } from '../src/index.ts';
import type * as Testkit from '../src/testkit/index.ts';

/** A build of Steadfast: its main entry and its testkit, from wherever they were loaded. */
export interface Build {
  readonly steadfast: typeof Steadfast;
  readonly testkit: typeof Testkit;
}

/** One run the script records. Its id, and its fixture's file name, is `name`. */
export interface JournalRun {
  readonly name: string;
  /** What the journal holds, for a reader of the fixtures. */
  readonly about: string;
  /** Whether the journal ends with `runFinished`. One that doesn't stopped as a kill leaves it. */
  readonly finished: boolean;
  /**
   * Set for a run of `investigator`, which compacts (decision 0031). A build whose `agent()`
   * refuses `context`, before 1.1.0, can't record it.
   */
  readonly compacts?: true;
}

/** Every run "Journals across versions" lists, in the order the script records them. */
export const JOURNAL_RUNS: readonly JournalRun[] = [
  { name: 'finished', about: 'A tool call, then an answer.', finished: true },
  {
    name: 'mid-model',
    about: 'Stopped while the model was asked for step 2, after a tool call.',
    finished: false,
  },
  {
    name: 'mid-tool',
    about: 'Stopped while an idempotent tool ran.',
    finished: false,
  },
  {
    name: 'mid-tool-not-idempotent',
    about: "Stopped while a tool that isn't idempotent ran.",
    finished: false,
  },
  {
    name: 'tree',
    about: 'A delegation to a sub-agent, which called a tool and answered.',
    finished: true,
  },
  {
    name: 'tree-mid-sub-run',
    about: "Stopped while the sub-run's model was asked for its step 2.",
    finished: false,
  },
  {
    name: 'tree-cancelled',
    about:
      "Cancelled while the sub-run's model was asked for its step 2, so the root's end comes before the sub-run's report.",
    finished: true,
  },
  {
    name: 'approval-pending',
    about: 'Stopped while a call waited for a person to approve it.',
    finished: false,
  },
  {
    name: 'approval-decided',
    about: 'A call approved by a person, run, then an answer.',
    finished: true,
  },
  {
    name: 'cancelled',
    about: 'Cancelled while a call waited for approval.',
    finished: true,
  },
  {
    name: 'budget',
    about: 'Started with a token limit, which the first response went past.',
    finished: true,
  },
  {
    name: 'failed-attempts',
    about: 'A failed model attempt and a failed tool attempt, each retried, then an answer.',
    finished: true,
  },
  {
    name: 'snapshot',
    about:
      "Ten steps of ten tool calls, a snapshot at event 100, and stopped at the model's step 11.",
    finished: false,
  },
  {
    name: 'compacted',
    about:
      'A tool call whose response reached compactAt, the transcript compacted to a summary, then an answer.',
    finished: true,
    compacts: true,
  },
  {
    name: 'mid-compaction',
    about: 'Stopped while the summary was asked for, after a tool call that reached compactAt.',
    finished: false,
    compacts: true,
  },
];

/**
 * A hand-made fixture beside the recorded ones: `snapshot`'s journal, with its snapshot replaced by
 * one from an older version, whose state would fold the run wrong if it were used.
 */
export const OLDER_SNAPSHOT: JournalRun = {
  name: 'snapshot-older',
  about: "snapshot's journal, with a snapshot of version 1 whose state says the run finished.",
  finished: false,
};

/** The input every run starts with. */
export const INPUT = 'Checkout is returning 502s.';

/** What the agents run on. */
export interface Env {
  readonly persistence: Persistence;
  readonly clock: () => number;
  readonly models: {
    readonly triage: Model;
    readonly researcher: Model;
    /** Missing for a build that can't make `investigator`, or a run that never asks it. */
    readonly investigator?: Model;
  };
  /** What each tool does when it runs. */
  readonly run: (tool: string, input: JsonValue) => Promise<JsonValue>;
}

/**
 * The agents: `triage`, the root, `researcher`, which `triage` delegates to, and `investigator`,
 * the root of the runs that compact.
 */
export interface Agents {
  readonly triage: Agent;
  readonly researcher: Agent;
  /** Missing on a build whose `agent()` refuses `context`, before 1.1.0. */
  readonly investigator?: Agent;
}

/** The tokens at which `investigator` compacts. */
export const COMPACT_AT = 1_000;

/**
 * The agents every run is on. `triage` has an idempotent tool, `read_log`, one that isn't,
 * `restart_service`, one that needs approval, `page_oncall`, and a delegation, `research`.
 */
export function agentsOf({ steadfast }: Build, env: Env): Agents {
  const { agent, delegate, tool } = steadfast;
  const { persistence, clock } = env;
  const define = (
    name: string,
    description: string,
    options: { readonly idempotent: boolean; readonly needsApproval?: boolean },
  ) =>
    tool({
      name,
      description,
      input: { type: 'object' },
      ...options,
      run: (input) => env.run(name, input),
    });
  const readLog = define('read_log', "Reads a service's log.", { idempotent: true });
  const researcher = agent({
    name: 'researcher',
    model: env.models.researcher,
    system: 'You find the cause of an incident in the logs.',
    tools: [readLog],
    persistence,
    clock,
  });
  const triage = agent({
    name: 'triage',
    model: env.models.triage,
    system: 'You triage production incidents.',
    tools: [
      readLog,
      define('restart_service', 'Restarts a service.', { idempotent: false }),
      define('page_oncall', 'Pages the on-call engineer.', {
        idempotent: false,
        needsApproval: true,
      }),
      delegate(researcher, {
        name: 'research',
        description: 'Asks a researcher to find the cause.',
      }),
    ],
    persistence,
    clock,
  });
  return { triage, researcher, ...investigatorOf(agent, env, readLog) };
}

/**
 * `investigator`, with `read_log` and a `context`, unless the build's `agent()` refuses `context`
 * as an unknown option, as every build before 1.1.0 does. Agents are added here, never changed.
 */
function investigatorOf(
  agent: Build['steadfast']['agent'],
  env: Env,
  readLog: Agent['tools'][number],
): { readonly investigator?: Agent } {
  try {
    const investigator = agent({
      name: 'investigator',
      model: env.models.investigator ?? env.models.triage,
      system: 'You investigate an incident until you find its cause.',
      tools: [readLog],
      persistence: env.persistence,
      clock: env.clock,
      context: { compactAt: COMPACT_AT },
    });
    return { investigator };
  } catch (error) {
    if (error instanceof TypeError && error.message.includes('unknown option "context"')) return {};
    throw error;
  }
}

/** One stored event, as a fixture keeps it: what Troupe's journal stored, less where it put it. */
export interface FixtureEvent {
  readonly seq: number;
  readonly timestamp: number;
  readonly version: number;
  readonly tags: readonly string[];
  readonly event: unknown;
}

/** One run's fixture: its streams, any snapshots, and what its version's `readRun` printed. */
export interface Fixture {
  /** The Steadfast that recorded it, as its `VERSION` says. */
  readonly steadfast: string;
  /** The Troupe it ran on, as its package.json says. */
  readonly troupe: string;
  readonly run: JournalRun;
  /** Each stream's events, by persistence id, the root's first. */
  readonly streams: Readonly<Record<string, readonly FixtureEvent[]>>;
  /** Each stream's snapshot, by persistence id, where one was saved. */
  readonly snapshots: Readonly<
    Record<string, { readonly seq: number; readonly version: number; readonly state: unknown }>
  >;
  /** Each stream's state, as `readRun` folded it on the version that recorded it. */
  readonly states: Readonly<Record<string, unknown>>;
}

/** The agent and run id a run's stream belongs to, from its persistence id. */
export function streamOf(agents: Agents, persistenceId: string): { agent: Agent; runId: string } {
  const all = [agents.triage, agents.researcher, agents.investigator];
  for (const agent of all.filter((a): a is Agent => a !== undefined)) {
    const prefix = `run-${agent.name}-`;
    if (persistenceId.startsWith(prefix)) {
      return { agent, runId: persistenceId.slice(prefix.length) };
    }
  }
  throw new Error(`no agent's stream is ${persistenceId}`);
}
