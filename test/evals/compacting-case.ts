// A run tree that compacts (milestone 7, T2): a root and the sub-agent it delegates to, each with a
// small `compactAt`, so the root compacts twice, once after a delegation and once after an
// approval, and the sub-run once. Recorded on Troupe's testkit with each call and tool taking
// virtual time, so a rehearsal has summaries to land its faults and kills in. T4's long case is
// the example's, and this one is the evals' own, for replay and the rehearsal (decision 0034).

import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { record, type Recording } from '../../src/evals/index.ts';
import {
  agent,
  delegate,
  startRun,
  tool,
  type Agent,
  type ContextOptions,
  type JsonValue,
  type Model,
  type ModelResponse,
  type Usage,
} from '../../src/index.ts';
import {
  badRequest,
  callTool,
  callTools,
  say,
  scriptedModel,
  type ScriptedModel,
} from '../../src/testkit/index.ts';

export const COMPACTING_RUN_ID = 'incident-5120';
export const COMPACTING_INPUT = 'Payments are timing out for one region.';
/** Who decides the page, and after how long. */
export const COMPACTING_DECIDER = 'oncall-lead';
const DECIDE_AFTER_MS = 20_000;

/** The root's and the sub-agent's `compactAt`. */
export const LEAD_COMPACT_AT = 2_000;
export const DIGGER_COMPACT_AT = 1_500;

/** A usage of `tokens` in all: input, with a tenth of it as output. */
function used(tokens: number): { readonly usage: Usage } {
  const outputTokens = Math.floor(tokens / 10);
  return { usage: { inputTokens: tokens - outputTokens, outputTokens } };
}

/** The root's steps, in order. Each response's usage says whether the run compacts after it. */
function leadSteps(): readonly ModelResponse[] {
  return [
    callTools(
      [
        { id: 'log_1', name: 'read_log', input: { service: 'payments' } },
        { id: 'log_2', name: 'read_log', input: { service: 'gateway' } },
      ],
      used(2_400),
    ),
    callTool('dig', { task: 'Why does eu-west time out?' }, { id: 'dig_1', ...used(2_600) }),
    callTool('restart_service', { service: 'payments-eu' }, { id: 'restart_1', ...used(900) }),
    callTool('page_oncall', { team: 'payments' }, { id: 'page_1', ...used(2_100) }),
    say(
      'eu-west timed out on a stale DNS entry. Payments restarted, and payments paged.',
      used(400),
    ),
  ];
}

/** The sub-agent's steps: it compacts after its first. */
function diggerSteps(): readonly ModelResponse[] {
  return [
    callTool('read_log', { service: 'dns' }, { id: 'dns_1', ...used(1_800) }),
    callTool('read_log', { service: 'dns-eu' }, { id: 'dns_2', ...used(700) }),
    say('A stale DNS entry for eu-west, from the 09:14 change.', used(500)),
  ];
}

/** How the root's first summary goes, when it doesn't simply answer. */
export type FirstSummary = 'callsTool' | 'refused';

/**
 * A scripted model that answers a summary's call with the next summary, and every other call with
 * the next step, telling them apart by `compacting` (decision 0034). `first` makes the first
 * summarizing call call a tool, a failed attempt, or fail outright.
 */
function caseModel(
  name: string,
  steps: readonly ModelResponse[],
  label: string,
  first?: FirstSummary,
): Model {
  let step = 0;
  let summary = 0;
  return {
    name,
    call: (_request, { compacting }) => {
      if (compacting === true) {
        summary += 1;
        if (summary === 1 && first === 'refused') return Promise.reject(badRequest('No summaries'));
        if (summary === 1 && first === 'callsTool') {
          return Promise.resolve(callTool('read_log', {}, { id: 'stray_1', ...used(200) }));
        }
        return Promise.resolve(say(`${label} summary ${String(summary)}.`, used(300)));
      }
      const next = steps[step];
      step += 1;
      return next === undefined
        ? Promise.reject(new Error(`${name} has no step ${String(step)}`))
        : Promise.resolve(next);
    },
  };
}

/** What the agents are built on. */
interface CaseEnv {
  readonly persistence: Persistence;
  readonly clock?: () => number;
  readonly models: { readonly lead: Model; readonly digger: Model };
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Each agent's `context`, in place of the case's. `null` for none. */
  readonly context?: CaseContext;
}

/** The agents' `context`, each in place of the case's, or `null` for none. */
export interface CaseContext {
  readonly lead?: ContextOptions | null;
  readonly digger?: ContextOptions | null;
}

/** `given`, or the case's `context` when it's missing, as an agent's option. */
function contextOption(
  given: ContextOptions | null | undefined,
  compactAt: number,
): { readonly context?: ContextOptions } {
  if (given === null) return {};
  return { context: given ?? { compactAt } };
}

/** The case's agents, the root first. */
function caseAgentsOf(env: CaseEnv): readonly [Agent, Agent] {
  const { persistence, clock, wait } = env;
  const define = (name: string, idempotent: boolean, needsApproval = false, ms = 300) =>
    tool({
      name,
      description: `${name} for the incident.`,
      input: { type: 'object' },
      idempotent,
      needsApproval,
      run: async (input: JsonValue, { signal }) => {
        await wait?.(ms, signal);
        return { done: name, input };
      },
    });
  const readLog = define('read_log', true);
  const digger = agent({
    name: 'digger',
    model: env.models.digger,
    system: 'You dig through logs for the cause.',
    tools: [readLog],
    ...contextOption(env.context?.digger, DIGGER_COMPACT_AT),
    persistence,
    ...(clock === undefined ? {} : { clock }),
  });
  const lead = agent({
    name: 'lead',
    model: env.models.lead,
    system: 'You lead the response to an incident.',
    tools: [
      readLog,
      define('restart_service', false, false, 800),
      define('page_oncall', false, true, 1_200),
      delegate(digger, { name: 'dig', description: 'Asks a digger to find the cause.' }),
    ],
    ...contextOption(env.context?.lead, LEAD_COMPACT_AT),
    persistence,
    ...(clock === undefined ? {} : { clock }),
  });
  return [lead, digger];
}

/** The case's agents as they are now, the root first, and their models, which nothing calls. */
export interface CompactingAgents {
  readonly agents: readonly [Agent, Agent];
  readonly models: readonly ScriptedModel[];
}

/**
 * The case's agents as they are now, the root first, for `replay` and `rehearseRun`, which replace
 * their models: scripted ones with the recorded names and no script. `context` changes either
 * agent's.
 */
export function compactingAgents(context?: CaseContext): CompactingAgents {
  const lead = scriptedModel([], { name: 'scripted-lead' });
  const digger = scriptedModel([], { name: 'scripted-digger' });
  const agents = caseAgentsOf({
    persistence: inMemoryPersistence(),
    models: { lead, digger },
    ...(context === undefined ? {} : { context }),
  });
  return { agents, models: [lead, digger] };
}

/** How long a call takes to answer, in ms: a fixed start, then a little per token it writes. */
function modelMs(response: ModelResponse): number {
  return 400 + 2 * response.usage.outputTokens;
}

/** What the case can be recorded with: how its first summary goes, and the agents' `context`. */
export interface RecordCompactingOptions {
  readonly firstSummary?: FirstSummary;
  readonly context?: CaseContext;
}

/** Records the case on a testkit of its own, to its end. */
export async function recordCompactingCase(
  options: RecordCompactingOptions = {},
): Promise<Recording> {
  const kit = createTestKit();
  try {
    const clock = () => kit.scheduler.now();
    const wait = (ms: number, signal: AbortSignal) => delay(kit, ms, signal);
    const paced = (model: Model): Model => ({
      name: model.name,
      call: async (request, options) => {
        const response = await model.call(request, options);
        await wait(modelMs(response), options.signal);
        return response;
      },
    });
    const [lead, digger] = caseAgentsOf({
      persistence: inMemoryPersistence({ clock }),
      clock,
      wait,
      models: {
        lead: paced(caseModel('scripted-lead', leadSteps(), 'lead', options.firstSummary)),
        digger: paced(caseModel('scripted-digger', diggerSteps(), 'digger')),
      },
      ...(options.context === undefined ? {} : { context: options.context }),
    });
    const run = { finished: false };
    const handle = startRun(kit.system, lead, COMPACTING_RUN_ID, {
      input: COMPACTING_INPUT,
      onProgress: (p) => {
        if (p.type !== 'journaled' || p.event.type !== 'approvalRequested') return;
        const { runId, callId } = p.event;
        kit.scheduler.setTimer(() => {
          void handle.decide({ runId, callId, approved: true, by: COMPACTING_DECIDER });
        }, DECIDE_AFTER_MS);
      },
    });
    void handle.done.then(() => (run.finished = true));
    await kit.settle();
    while (!run.finished) {
      const next = kit.scheduler.nextTimerAt();
      if (next === undefined) break;
      await kit.advance(Math.max(0, next - kit.scheduler.now()));
    }
    return await record([lead, digger], COMPACTING_RUN_ID);
  } finally {
    await kit.shutdown();
  }
}

/** Waits `ms` of the kit's virtual time, or rejects once `signal` aborts. */
function delay(kit: TestKit, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = kit.scheduler.setTimer(() => {
      signal.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    const aborted = () => {
      cancel();
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

/** The recording, made once per test file: it's the same every time it's made. */
let made: Promise<Recording> | undefined;
export function compactingCase(): Promise<Recording> {
  made ??= recordCompactingCase();
  return made;
}
