// Agents: a model, a system prompt, tools and a budget, checked when they're defined. An agent's
// `run` gives the actor definition for one run, which callers spawn like any other actor.

import type { ActorDef, ActorRef } from '@kylewillett/troupe';
import type { Persistence, PersistentState } from '@kylewillett/troupe/persistence';
import type { Model } from './model.js';
import { runActor } from './run/actor.js';
import type { RunLimits, RunMsg, RunProgress, RunReport, RunState } from './run/types.js';
import type { Tool } from './tool.js';

/** Limits on one run. Every value is a positive integer. */
export interface Budget {
  /**
   * Model calls per run. Default 50. A call that fails and is tried again is still one step:
   * `maxAttemptsPerStep` bounds those. The response to the last allowed call ends the run unless
   * it's a final answer: tools it asks for don't run, and the run ends `stepsExceeded`. So a run
   * that answers on its third call, after two of tools, needs a `maxSteps` of 3, and one that asks
   * for tools on its third call ends there with `maxSteps: 3`.
   */
  readonly maxSteps?: number;
  /** Input plus output tokens per run, as the model reports them. No default. */
  readonly maxTokens?: number;
  /** Wall-clock ms from the run's start, on the agent's clock. No default. */
  readonly deadlineMs?: number;
  /** Failed attempts at one model call or one tool call before giving up. Default 5. */
  readonly maxAttemptsPerStep?: number;
  /**
   * Levels of sub-runs that may start under a run of this agent. Default 3. Only a root run's
   * counts, since a sub-run inherits what's left of its parent's.
   */
  readonly maxDepth?: number;
}

/** A budget with its defaults filled in. */
export interface CheckedBudget {
  /** Model calls per run. */
  readonly maxSteps: number;
  /** Input plus output tokens per run. Missing for no limit. */
  readonly maxTokens?: number;
  /** Wall-clock ms from the run's start. Missing for no deadline. */
  readonly deadlineMs?: number;
  /** Failed attempts at one call before giving up. */
  readonly maxAttemptsPerStep: number;
  /** Levels of sub-runs that may start under a root run of this agent. */
  readonly maxDepth: number;
}

/**
 * When a run compacts its transcript (decision 0031). Before each model call, the run reads the
 * last response's journaled usage, its input and output tokens together, which is the size of the
 * transcript that call saw plus what it added. Once that reaches `compactAt`, the run asks the
 * model for a summary of the work so far, in a supervised step of its own, journals it as
 * `transcriptCompacted`, and carries on from one user turn: the run's input, then the summary.
 * Nothing from before it is sent again, no earlier turn and none of its thinking. A run compacts
 * only between steps, never with a tool call or an approval open, and can compact many times.
 *
 * The summarizing call's tokens count toward `maxTokens`. It isn't a step for `maxSteps`, and it
 * has `maxAttemptsPerStep` attempts: a response that calls a tool, stops other than by ending its
 * turn, or is empty is a failed attempt. A compaction that fails every attempt fails the run.
 *
 * **What it costs, and when it pays** (decision 0033). Each compaction is a model call sent the
 * whole transcript, so it costs more than it saves unless many steps follow it. On a recorded long
 * case, an analyst reading fourteen logs, two compactions saved 38% of the tree's tokens. On live
 * runs on Claude Haiku 5.5 whose analysts read only a few logs after compacting, it cost 46% more
 * tokens. So there's no recommended number: set `compactAt` from the model's context window, well
 * below it, rather than low, and measure a change on your own runs. On Claude, the Anthropic
 * adapter's `contextManagement` is the API's own compaction, and an alternative to this.
 *
 * @example
 * ```ts
 * import { agent, type Model, type Tool } from '@kylewillett/steadfast';
 * import type { Persistence } from '@kylewillett/troupe/persistence';
 *
 * declare const model: Model;
 * declare const readLog: Tool;
 * declare const persistence: Persistence;
 *
 * const analyst = agent({
 *   name: 'log-analyst',
 *   model,
 *   system: 'You read service logs and say what they show.',
 *   tools: [readLog],
 *   context: { compactAt: 120_000 }, // for a model with a 200,000-token window
 *   persistence,
 * });
 * ```
 */
export interface ContextOptions {
  /**
   * The tokens, input and output of the last response together, at which the run compacts before
   * its next model call. A positive integer, with no default. It's read from the journaled usage,
   * so a resumed run or a replay compacts at the same step, and nothing is estimated from text.
   *
   * The largest request a run sends is about `compactAt` plus the tool results of one step, and
   * the summarizing call is that request and its prompt, not twice it. So set it below the model's
   * context window by more than one step's results and a summary, but not low: each compaction is
   * a call sent the whole transcript, and pays only when many steps follow it. With a 200,000-token
   * window and a step that reads one page of about 3,000 tokens, that's room for up to about
   * 190,000. Half the window works too, at the cost of compacting twice as often.
   */
  readonly compactAt: number;
  /**
   * The model that writes the summary. Default: the agent's own, whose request is a prefix of the
   * call before it, so a provider's cache reads the transcript. Another model is sent the agent's
   * transcript, its responses' provider content included, so it must be one that reads them: the
   * same provider's adapter, or a scripted model.
   */
  readonly summarizer?: Model;
}

/** What {@link agent} takes. */
export interface AgentOptions {
  /** Part of every run's journal stream id. Matches `^[a-zA-Z0-9_-]{1,64}$`. */
  readonly name: string;
  /** The model every run of this agent calls: an adapter, or a scripted model in tests. */
  readonly model: Model;
  /** The system prompt, sent with every model call. */
  readonly system: string;
  /** Made by `tool()`. Names must be unique. */
  readonly tools?: readonly Tool[];
  /** Limits on each run. Each one has a default, or none, as {@link Budget} says. */
  readonly budget?: Budget;
  /** Troupe persistence: in-memory, SQLite or Postgres. The journal holds every run. */
  readonly persistence: Persistence;
  /** Wall-clock time in ms, for deadlines that survive restarts. Default: the real clock. */
  readonly clock?: () => number;
  /**
   * When a run compacts its transcript, as {@link ContextOptions} says. Without it, a run never
   * compacts.
   */
  readonly context?: ContextOptions;
}

/** What {@link Agent.run} takes. */
export interface RunOptions {
  /**
   * The run's input, used only when the journal has no events for the run. Without it, a new run
   * waits for a `start` message with its input, as a run on a cluster does (decision 0020).
   */
  readonly input?: string;
  /** Told a {@link RunReport} when the run finishes, once per incarnation. */
  readonly reportTo?: ActorRef<RunReport>;
  /**
   * Told what the run is doing as it happens: each event once it's written, model text as it's
   * generated, and where the run resumed. A slow or stopped listener never slows or breaks the run.
   */
  readonly progressTo?: ActorRef<RunProgress>;
  /**
   * Limits on top of the agent's budget, such as a tighter deadline for this run. A sub-run gets
   * its parent's. Used only when the journal has no events for the run, like `input`.
   */
  readonly limits?: RunLimits;
}

/** A checked agent, made by {@link agent}. */
export interface Agent {
  /** The agent's name, as it was given. */
  readonly name: string;
  /** The model its runs call. */
  readonly model: Model;
  /** Its system prompt. */
  readonly system: string;
  /** Its tools, in the order they were given. Empty for none. */
  readonly tools: readonly Tool[];
  /** Its budget, with every default filled in. */
  readonly budget: CheckedBudget;
  /** Where its runs' journals are kept. */
  readonly persistence: Persistence;
  /** Its wall-clock time in ms: the one given, or the real clock. */
  readonly clock: () => number;
  /** When its runs compact their transcripts. Missing when they never do. */
  readonly context?: ContextOptions;
  /** The journal stream a run's events are kept in: `run-<agent name>-<runId>`. */
  readonly persistenceId: (runId: string) => string;
  /**
   * The actor definition for one run. Spawning it starts the run if its journal is empty, and
   * resumes it from the journal if not. Spawn, name, watch and supervise it like any other actor.
   * A property rather than a method, so it can be passed around on its own.
   * @throws TypeError for a bad `runId` or bad options.
   */
  readonly run: (runId: string, options: RunOptions) => ActorDef<RunMsg, PersistentState<RunState>>;
}

const NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const KEYS = new Set([
  'name',
  'model',
  'system',
  'tools',
  'budget',
  'persistence',
  'clock',
  'context',
]);
const CONTEXT_KEYS = new Set(['compactAt', 'summarizer']);
const BUDGET_KEYS = new Set([
  'maxSteps',
  'maxTokens',
  'deadlineMs',
  'maxAttemptsPerStep',
  'maxDepth',
]);
const RUN_KEYS = new Set(['input', 'reportTo', 'progressTo', 'limits']);
const LIMIT_KEYS = new Set(['deadlineAt', 'maxTokens', 'depthLeft']);
/** Troupe's limit on a persistence id. */
const MAX_ID_LENGTH = 255;

/** A bad option's value for an error message: a number or string as itself, anything else by type. */
function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  return value === null ? 'null' : typeof value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function checkKeys(value: Record<string, unknown>, keys: ReadonlySet<string>, where: string): void {
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) throw new TypeError(`${where}: unknown option "${key}"`);
  }
}

/** Every agent `agent()` has made, so `delegate()` can tell one from a look-alike. */
const made = new WeakSet<Agent>();

/** Whether `value` was made by {@link agent}. */
export function isAgent(value: unknown): value is Agent {
  return typeof value === 'object' && value !== null && made.has(value as Agent);
}

// The default wall clock, for a run's start and its deadline: the injected clock's default, and
// the one place src/ reads real time. Tests always pass their own.
// eslint-disable-next-line no-restricted-properties
const wallClock = (): number => Date.now();

/**
 * Defines an agent, checking it now so a bad one fails where it's written.
 * @throws TypeError for a missing or invalid option, unknown keys, or two tools with one name.
 * @throws RangeError for a budget value, or a `context.compactAt`, that isn't a positive integer.
 */
export function agent(options: AgentOptions): Agent {
  // The options' type can't stop untyped callers, or values built at runtime.
  const raw: unknown = options;
  if (!isObject(raw)) throw new TypeError('agent: give an options object');
  const { name } = raw;
  if (typeof name !== 'string' || !NAME.test(name)) {
    throw new TypeError(`agent: name must match ${NAME.source}, got ${describe(name)}`);
  }
  const where = `agent "${name}"`;
  checkKeys(raw, KEYS, where);
  checkModel(raw.model, where);
  if (typeof raw.system !== 'string') throw new TypeError(`${where}: system must be a string`);
  const tools = checkTools(raw.tools ?? [], where);
  // An agent can't hold itself, since its tools are copied when it's made. One with its name is
  // the nearest thing: its sub-runs would read as the same agent in every journal.
  const self = tools.find((t) => t.delegatesTo?.name === name);
  if (self !== undefined) {
    throw new TypeError(`${where}: tool "${self.name}" delegates to an agent of the same name`);
  }
  const budget = checkBudget(raw.budget ?? {}, where);
  checkPersistence(raw.persistence, where);
  if (raw.clock !== undefined && typeof raw.clock !== 'function') {
    throw new TypeError(`${where}: clock must be a function`);
  }
  const context = raw.context === undefined ? undefined : checkContext(raw.context, where);

  const persistenceId = (runId: string): string => `run-${name}-${runId}`;
  const checked: Agent = Object.freeze({
    name,
    model: options.model,
    system: options.system,
    tools,
    budget,
    persistence: options.persistence,
    clock: options.clock ?? wallClock,
    ...(context === undefined ? {} : { context }),
    persistenceId,
    run: (runId: string, runOptions: RunOptions) => {
      checkRun(runId, runOptions, persistenceId, where);
      return runActor(checked, runId, runOptions);
    },
  });
  made.add(checked);
  return checked;
}

function checkModel(model: unknown, where: string): void {
  if (!isObject(model) || typeof model.name !== 'string' || typeof model.call !== 'function') {
    throw new TypeError(`${where}: model must be a Model, with a name and a call method`);
  }
}

function checkContext(value: unknown, where: string): ContextOptions {
  if (!isObject(value)) throw new TypeError(`${where}: context must be an object`);
  checkKeys(value, CONTEXT_KEYS, `${where}: context`);
  const { compactAt, summarizer } = value;
  if (compactAt === undefined) throw new TypeError(`${where}: context needs compactAt`);
  if (!(typeof compactAt === 'number' && Number.isSafeInteger(compactAt) && compactAt > 0)) {
    throw new RangeError(
      `${where}: context.compactAt must be a positive integer, got ${describe(compactAt)}`,
    );
  }
  if (summarizer !== undefined) checkModel(summarizer, `${where}: context.summarizer`);
  return Object.freeze({
    compactAt,
    ...(summarizer === undefined ? {} : { summarizer: summarizer as Model }),
  });
}

function checkPersistence(persistence: unknown, where: string): void {
  if (
    !isObject(persistence) ||
    !isObject(persistence.journal) ||
    typeof persistence.journal.append !== 'function' ||
    typeof persistence.journal.read !== 'function'
  ) {
    throw new TypeError(`${where}: persistence must be a Troupe Persistence, with a journal`);
  }
}

function checkTools(value: unknown, where: string): readonly Tool[] {
  if (!Array.isArray(value)) throw new TypeError(`${where}: tools must be an array`);
  const seen = new Set<string>();
  for (const t of value as unknown[]) {
    // tool() fills in idempotent and timeoutMs, so a definition that skipped it is caught here.
    if (
      !isObject(t) ||
      typeof t.name !== 'string' ||
      typeof t.run !== 'function' ||
      typeof t.idempotent !== 'boolean' ||
      typeof t.timeoutMs !== 'number'
    ) {
      throw new TypeError(`${where}: tools must be made by tool()`);
    }
    if (seen.has(t.name)) throw new TypeError(`${where}: two tools are named "${t.name}"`);
    seen.add(t.name);
  }
  return Object.freeze([...(value as Tool[])]);
}

function checkBudget(value: unknown, where: string): CheckedBudget {
  if (!isObject(value)) throw new TypeError(`${where}: budget must be an object`);
  checkKeys(value, BUDGET_KEYS, `${where}: budget`);
  for (const key of BUDGET_KEYS) {
    const v = value[key];
    if (v !== undefined && !(typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) {
      throw new RangeError(
        `${where}: budget.${key} must be a positive integer, got ${describe(v)}`,
      );
    }
  }
  const b = value as Budget;
  return Object.freeze({
    maxSteps: b.maxSteps ?? 50,
    ...(b.maxTokens === undefined ? {} : { maxTokens: b.maxTokens }),
    ...(b.deadlineMs === undefined ? {} : { deadlineMs: b.deadlineMs }),
    maxAttemptsPerStep: b.maxAttemptsPerStep ?? 5,
    maxDepth: b.maxDepth ?? 3,
  });
}

function checkRun(
  runId: unknown,
  options: unknown,
  persistenceId: (runId: string) => string,
  where: string,
): void {
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError(`${where}: runId must be a non-empty string, got ${describe(runId)}`);
  }
  if (persistenceId(runId).length > MAX_ID_LENGTH) {
    throw new TypeError(
      `${where}: runId is too long: its stream id must be at most ${String(MAX_ID_LENGTH)} characters`,
    );
  }
  if (!isObject(options)) throw new TypeError(`${where}: run options must be an object`);
  checkKeys(options, RUN_KEYS, `${where}: run`);
  if (options.input !== undefined && typeof options.input !== 'string') {
    throw new TypeError(`${where}: input must be a string, got ${describe(options.input)}`);
  }
  for (const key of ['reportTo', 'progressTo'] as const) {
    const ref = options[key];
    if (ref !== undefined && !(isObject(ref) && typeof ref.tell === 'function')) {
      throw new TypeError(`${where}: ${key} must be an actor ref`);
    }
  }
  if (options.limits !== undefined) checkLimits(options.limits, where);
}

/**
 * Checks a run's limits, wherever they come from: `agent.run`, or a `start` from a caller.
 * @throws TypeError for limits that aren't an object, or have unknown keys.
 * @throws RangeError for a value that isn't an integer of at least its least.
 */
export function checkLimits(limits: unknown, where: string): void {
  if (!isObject(limits)) throw new TypeError(`${where}: limits must be an object`);
  checkKeys(limits, LIMIT_KEYS, `${where}: limits`);
  // A deadline can be 0 on a clock that starts there, and no depth left is a real limit.
  const least = { deadlineAt: 0, maxTokens: 1, depthLeft: 0 } as const;
  for (const key of LIMIT_KEYS as ReadonlySet<keyof typeof least>) {
    const v = limits[key];
    if (v !== undefined && !(typeof v === 'number' && Number.isSafeInteger(v) && v >= least[key])) {
      throw new RangeError(
        `${where}: limits.${key} must be an integer of at least ${String(least[key])}, got ${describe(v)}`,
      );
    }
  }
}
