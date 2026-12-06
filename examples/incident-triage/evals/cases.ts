// The incident-triage example's recorded cases: incident 4211, approved, denied, and left to time
// out. Each is recorded on Troupe's testkit from the scripted models, so it's the same every time
// it's made, with each model call and tool taking as long as a real one might, so a rehearsal has
// moments to land its faults in: a kill mid-sentence, or 40 ms into a page. Shared by the script
// that writes the recordings, the tests that check them, and the demo, so it uses nothing from
// Node.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { startRun, type Agent, type Model } from '@kylewillett/steadfast';
import { record, type Recording } from '@kylewillett/steadfast/evals';
import { incidentAgents, INPUT } from '../incident/agents.ts';
import { scriptedModels } from '../incident/script.ts';
import { incidentTools, type ToolName } from '../incident/tools.ts';

/** The example's cases, by name: how the page's approval went. */
export type CaseName = '4211-approved' | '4211-denied' | '4211-timed-out';

/** Every case, in the order the evals run them. */
export const CASES: readonly CaseName[] = ['4211-approved', '4211-denied', '4211-timed-out'];

/** Every case's run id: the incident's. */
export const CASE_RUN_ID = 'incident-4211';

/** Who decides the page, for the journal. */
export const DECIDER = 'oncall-lead';

/** How each case's page is decided, and after how long. Undefined: left to time out. */
export const DECISIONS: Readonly<
  Record<CaseName, { approved: boolean; afterMs: number } | undefined>
> = {
  '4211-approved': { approved: true, afterMs: 90_000 },
  '4211-denied': { approved: false, afterMs: 45_000 },
  '4211-timed-out': undefined,
};

/** How long each tool takes, in ms: the pager's API is the slow one. */
export const TOOL_MS: Readonly<Record<ToolName, number>> = {
  read_log: 300,
  query_metrics: 250,
  page_oncall: 1_500,
};

/** How long a model call takes, in ms: a fixed start, then a little per token it writes. */
export function modelMs(outputTokens: number): number {
  return 400 + 8 * outputTokens;
}

/** What a case can be recorded with besides its name. */
export interface RecordCaseOptions {
  /** The triage agent's deadline, in ms, in place of the example's fifteen minutes. */
  readonly deadlineMs?: number;
}

/**
 * The case's agents, the root first, as `replay` and `rehearseRun` take them. Their models are the
 * scripted ones, which neither calls: each replaces them.
 */
export function caseAgents(options: RecordCaseOptions = {}): readonly Agent[] {
  const agents = incidentAgents({
    models: scriptedModels({ triage: 0, analyst: 0 }),
    tools: incidentTools(),
    persistence: inMemoryPersistence(),
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
  });
  return [agents.triage, agents.analyst];
}

/** Records one case on a testkit of its own, to its end. */
export async function recordCase(
  name: CaseName,
  options: RecordCaseOptions = {},
): Promise<Recording> {
  const kit = createTestKit();
  try {
    const clock = () => kit.scheduler.now();
    const wait = (ms: number, signal: AbortSignal) => delay(kit, ms, signal);
    const models = scriptedModels({ triage: 0, analyst: 0 });
    const agents = incidentAgents({
      models: { triage: paced(models.triage, wait), analyst: paced(models.analyst, wait) },
      tools: incidentTools({ before: (tool, signal) => wait(TOOL_MS[tool], signal) }),
      persistence: inMemoryPersistence({ clock }),
      clock,
      ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
    });
    const decision = DECISIONS[name];
    // An object, so the loop below reads what the promise sets.
    const run = { finished: false };
    const handle = startRun(kit.system, agents.triage, CASE_RUN_ID, {
      input: INPUT,
      onProgress: (p) => {
        if (decision === undefined || p.type !== 'journaled') return;
        if (p.event.type !== 'approvalRequested') return;
        const { runId, callId } = p.event;
        kit.scheduler.setTimer(() => {
          void handle.decide({ runId, callId, approved: decision.approved, by: DECIDER });
        }, decision.afterMs);
      },
    });
    void handle.done.then(() => (run.finished = true));
    await kit.settle();
    // Past every wait a case has: the approval's timeout is the longest.
    while (!run.finished) {
      const next = kit.scheduler.nextTimerAt();
      if (next === undefined) break;
      await kit.advance(Math.max(0, next - kit.scheduler.now()));
    }
    return await record([agents.triage, agents.analyst], CASE_RUN_ID);
  } finally {
    await kit.shutdown();
  }
}

/** `model`, taking {@link modelMs} of virtual time to answer. */
export function paced(
  model: Model,
  wait: (ms: number, signal: AbortSignal) => Promise<void>,
): Model {
  return {
    name: model.name,
    call: async (request, options) => {
      const response = await model.call(request, options);
      await wait(modelMs(response.usage.outputTokens), options.signal);
      return response;
    },
  };
}

/** Waits `ms` of the kit's virtual time, or rejects once `signal` aborts. */
export function delay(kit: TestKit, ms: number, signal: AbortSignal): Promise<void> {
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
