// The invariants for agent runs (decision 0017): what every rehearsed run tree must keep to, each
// a pure function of the run's history, never of the live system. They read three things: the
// journal as it stood when the run ended, the database's answers, which say when each event was
// written, and the notes the replay model and the tool wrappers made of what happened outside the
// journal. They're built from the recording and the agents, so they know each run's stream, each
// tool's idempotence, each budget and how the recorded tree ended.

import type { JsonValue } from '@kylewillett/troupe';
import type {
  FaultEntry,
  History,
  Invariant,
  JournalEvent,
  NoteEntry,
  Violation,
} from '@kylewillett/troupe/rehearsal';
import type { Agent } from '../agent.js';
import type { ToolResult } from '../model.js';
import { foldRun } from '../read-run.js';
import { deadlineOf, maxTokensOf } from '../run/budget.js';
import { summaryTurn } from '../run/compaction.js';
import { initialState, onEvent } from '../run/state.js';
import type { RunEvent, RunLimits, RunState } from '../run/types.js';
import { sameJson } from './compare.js';
import { foldRecording } from './fold-recording.js';
import { entityInstances, faultNode, faultSpans, largestDrift } from './history.js';
import type { Recording } from './recording.js';

/** What {@link agentRunInvariants} builds the invariants from. */
export interface AgentRunInvariantsOptions {
  /** The recorded tree, whose root's ending the rehearsed root must end with. */
  readonly recording: Recording;
  /** Every agent in the tree, as it's rehearsed: their tools and budgets. */
  readonly agents: readonly Agent[];
  /** When the plan's faults are all over, in ms of simulation time. */
  readonly quietFrom: number;
  /** How long after `quietFrom` every run must have finished, in ms. */
  readonly finishWithinMs: number;
  /**
   * The root runs that must each end as the recording's root did: on a cluster, every copy of the
   * recorded tree (decision 0023). Default the recorded root alone.
   */
  readonly roots?: readonly string[];
}

/**
 * The invariants' names, in the order they're checked. A minor version can add invariants, so a
 * `switch` over one needs a `default` (decision 0028).
 */
export const INVARIANTS = Object.freeze([
  'endsAsRecorded',
  'noRepeatedCalls',
  'atMostOnceEffects',
  'stableIdempotencyKeys',
  'journalFolds',
  'budgetsHold',
  'finishes',
  'approvalsSurvive',
  'compactsCleanly',
] as const);

/** One of {@link INVARIANTS}. A minor version can add names (decision 0028). */
export type AgentRunInvariant = (typeof INVARIANTS)[number];

/** How long past the end of the faults that delayed it a run may finish past its deadline, in ms. */
export const DEADLINE_GRACE_MS = 5_000;

/** One run as the journal holds it: its agent, its id, and its events in order. */
export interface JournaledRun {
  readonly agent: Agent;
  readonly runId: string;
  readonly persistenceId: string;
  readonly events: readonly JournalEvent[];
}

/**
 * The invariants for a rehearsed run tree (decision 0017), each a `check(history)`.
 * @returns them in {@link INVARIANTS}'s order.
 */
export function agentRunInvariants(options: AgentRunInvariantsOptions): Invariant[] {
  const { recording, agents, quietFrom, finishWithinMs } = options;
  const roots = options.roots ?? [recording.root.runId];
  const byName = new Map(agents.map((a) => [a.name, a]));
  const rootAgent = byName.get(recording.root.agent);
  const recordedRoot = foldRecording(recording, recording.root.runId).state;
  const recordedEnding = { outcome: recordedRoot.outcome, text: recordedRoot.text ?? '' };
  const idempotent = (agentName: string, tool: string): boolean =>
    byName.get(agentName)?.tools.find((t) => t.name === tool)?.idempotent ?? true;
  const runsOf = (history: History): JournaledRun[] => journaledRuns(history, agents);

  const endsAsRecorded: Invariant = {
    name: 'endsAsRecorded',
    check(history) {
      if (rootAgent === undefined) return [];
      const runs = runsOf(history);
      return roots.flatMap((rootId): Violation[] => {
        const root = runs.find((r) => r.agent === rootAgent && r.runId === rootId);
        const finished = root === undefined ? undefined : finishOf(root);
        // A root that never finished is `finishes`'s to report.
        if (root === undefined || finished === undefined) return [];
        if (finished.outcome === recordedEnding.outcome && finished.text === recordedEnding.text) {
          return [];
        }
        const time =
          writtenAt(history).get(key(root.persistenceId, finished.seq)) ?? endOf(history);
        const message =
          `${roots.length === 1 ? 'the root' : `root ${rootId}`} ended ${finished.outcome} ("${clip(finished.text)}"), and its recording ` +
          `ended ${String(recordedEnding.outcome)}`;
        const tree = runs.filter((r) => r.runId === rootId || r.runId.startsWith(`${rootId}/`));
        const expected = expectedEnding(tree, idempotent);
        return [
          {
            invariant: 'endsAsRecorded',
            message,
            time,
            ...(expected === undefined ? {} : { expected }),
          },
        ];
      });
    },
  };

  const noRepeatedCalls: Invariant = {
    name: 'noRepeatedCalls',
    check(history) {
      const written = writtenAt(history);
      const responses = new Map<string, number>();
      for (const run of runsOf(history)) {
        for (const e of run.events) {
          const event = e.event as RunEvent;
          if (event.type !== 'modelResponded') continue;
          const at = written.get(key(run.persistenceId, e.seq));
          if (at !== undefined) responses.set(`${run.runId} ${String(event.step)}`, at);
        }
      }
      const stale = staleCaller(history);
      return notes(history, 'modelCall').flatMap((n): Violation[] => {
        const { runId, step, compacting } = n.data as {
          runId: string;
          step: number;
          compacting?: true;
        };
        // A summary is `compactsCleanly`'s, and comes before its step's response.
        if (compacting === true) return [];
        const at = responses.get(`${runId} ${String(step)}`);
        if (at === undefined || at > n.time) return [];
        const expected = stale(n, runId);
        return [
          {
            invariant: 'noRepeatedCalls',
            message: `run ${runId} called the model for step ${String(step)} at ${ms(n.time)}, after its response was written at ${ms(at)}`,
            time: n.time,
            nodes: [n.node],
            ...(expected === undefined ? {} : { expected }),
          },
        ];
      });
    },
  };

  const atMostOnceEffects: Invariant = {
    name: 'atMostOnceEffects',
    check(history) {
      const agentOf = agentsByRun(runsOf(history));
      const seen = new Map<string, NoteEntry>();
      return notes(history, 'toolEffect').flatMap((n): Violation[] => {
        const { runId, callId, tool } = n.data as { runId: string; callId: string; tool: string };
        if (idempotent(agentOf.get(runId) ?? '', tool)) return [];
        const call = `${runId} ${callId}`;
        const first = seen.get(call);
        if (first === undefined) {
          seen.set(call, n);
          return [];
        }
        return [
          {
            invariant: 'atMostOnceEffects',
            message: `${tool}, which isn't idempotent, ran again for call ${callId} of run ${runId} at ${ms(n.time)}, having run at ${ms(first.time)}`,
            time: n.time,
            nodes: [n.node],
          },
        ];
      });
    },
  };

  const stableIdempotencyKeys: Invariant = {
    name: 'stableIdempotencyKeys',
    check(history) {
      const keys = new Map<string, string>();
      return notes(history, 'toolCall').flatMap((n): Violation[] => {
        const data = n.data as { runId: string; callId: string; tool: string; key: string };
        const call = `${data.runId} ${data.callId}`;
        const first = keys.get(call);
        if (first === undefined) {
          keys.set(call, data.key);
          return [];
        }
        if (first === data.key) return [];
        return [
          {
            invariant: 'stableIdempotencyKeys',
            message: `${data.tool}'s call ${data.callId} of run ${data.runId} had the key "${first}", then "${data.key}"`,
            time: n.time,
            nodes: [n.node],
          },
        ];
      });
    },
  };

  const journalFolds: Invariant = {
    name: 'journalFolds',
    check(history) {
      const time = endOf(history);
      return runsOf(history).flatMap((run): Violation[] => {
        const fail = (message: string): Violation[] => [
          { invariant: 'journalFolds', message: `${run.persistenceId}: ${message}`, time },
        ];
        for (const [i, e] of run.events.entries()) {
          if (e.seq !== i + 1) {
            return fail(`skips from event ${String(i)} to ${String(e.seq)}`);
          }
          // The fold would start the run over, and a run starts once (decision 0020).
          if (i > 0 && (e.event as RunEvent).type === 'runStarted') {
            return fail(`starts again at event ${String(e.seq)}`);
          }
        }
        // A run is started by its first event, or, if it was cancelled before anyone started
        // it, ended by its only one (decision 0020).
        const first = run.events[0]?.event as RunEvent | undefined;
        const unstarted =
          run.events.length === 1 && first?.type === 'runFinished' && first.outcome === 'cancelled';
        if (first?.type !== 'runStarted' && !unstarted) {
          return fail("doesn't start with runStarted");
        }
        try {
          foldRun(
            run.agent,
            run.runId,
            run.events.map((e) => e.event as RunEvent),
          );
        } catch (error) {
          return fail(`doesn't fold: ${error instanceof Error ? error.message : String(error)}`);
        }
        return [];
      });
    },
  };

  const budgetsHold: Invariant = {
    name: 'budgetsHold',
    check(history) {
      const written = writtenAt(history);
      const faults = faultWindows(history);
      return runsOf(history).flatMap((run) => budgetViolations(run, written, faults, history));
    },
  };

  const finishes: Invariant = {
    name: 'finishes',
    check(history) {
      const bound = quietFrom + finishWithinMs;
      const run = history[0];
      // A run cut short before the bound can't be judged on it.
      if (run?.kind === 'run' && run.untilMs !== undefined && run.untilMs < bound) return [];
      const written = writtenAt(history);
      return runsOf(history).flatMap((r): Violation[] => {
        const finished = finishOf(r);
        const at =
          finished === undefined ? undefined : written.get(key(r.persistenceId, finished.seq));
        if (at !== undefined && at <= bound) return [];
        return [
          {
            invariant: 'finishes',
            message:
              at === undefined
                ? `run ${r.runId} never finished, ${ms(finishWithinMs)} after the faults ended at ${ms(quietFrom)}`
                : `run ${r.runId} finished at ${ms(at)}, more than ${ms(finishWithinMs)} after the faults ended at ${ms(quietFrom)}`,
            time: at ?? bound,
          },
        ];
      });
    },
  };

  const approvalsSurvive: Invariant = {
    name: 'approvalsSurvive',
    check(history) {
      const written = writtenAt(history);
      return runsOf(history).flatMap((run) => approvalViolations(run, written, history));
    },
  };

  const compactsCleanly: Invariant = {
    name: 'compactsCleanly',
    check(history) {
      const written = writtenAt(history);
      const runs = runsOf(history);
      return [
        ...runs.flatMap((run) => compactionViolations(run, written, history)),
        ...summaryCallViolations(runs, written, history),
      ];
    },
  };

  return [
    endsAsRecorded,
    noRepeatedCalls,
    atMostOnceEffects,
    stableIdempotencyKeys,
    journalFolds,
    budgetsHold,
    finishes,
    approvalsSurvive,
    compactsCleanly,
  ];
}

/**
 * Whether each of `run`'s compactions came between steps and folded as it says (decisions 0031
 * and 0034): with the run waiting on the model for the step after its last, no tool round open and
 * no paused response to resume, replacing every turn there was, and leaving the run's input and
 * the summary as the transcript's one turn.
 */
function compactionViolations(
  run: JournaledRun,
  written: ReadonlyMap<string, number>,
  history: History,
): Violation[] {
  const out: Violation[] = [];
  let state = initialState;
  for (const e of run.events) {
    const event = e.event as RunEvent;
    let next: RunState;
    try {
      next = onEvent(state, event);
    } catch {
      // A journal the fold refuses is `journalFolds`'s to report.
      return out;
    }
    if (event.type === 'transcriptCompacted') {
      const problem = compactionProblem(state, next, event);
      if (problem !== undefined) {
        out.push({
          invariant: 'compactsCleanly',
          message: `run ${run.runId} ${problem}`,
          time: written.get(key(run.persistenceId, e.seq)) ?? endOf(history),
        });
      }
    }
    state = next;
  }
  return out;
}

/** What's wrong with a compaction that folded `before` into `after`, if anything is. */
export function compactionProblem(
  before: RunState,
  after: RunState,
  event: Extract<RunEvent, { readonly type: 'transcriptCompacted' }>,
): string | undefined {
  const at = `compacted before step ${String(event.step)}`;
  const open = openWork(before);
  if (open !== undefined) return `${at} ${open}`;
  if (event.step !== before.step + 1) {
    return `${at}, when its next step was ${String(before.step + 1)}`;
  }
  if (event.replaced !== before.transcript.length) {
    return `${at}, replacing ${String(event.replaced)} turns of ${String(before.transcript.length)}`;
  }
  const [first] = after.transcript;
  if (after.transcript.length !== 1 || !sameJson(first, summaryTurn(after.input, event.summary))) {
    return `${at}, and its transcript doesn't start again from the summary`;
  }
  return undefined;
}

/**
 * What a run was in the middle of, if it wasn't waiting on the model with nothing to resume: the
 * only time it may compact.
 */
function openWork(state: RunState): string | undefined {
  if (state.phase !== 'running') return 'after it had finished';
  if (state.pending.kind === 'tools') return 'with a tool round open';
  // Waiting on the model, a run's last turn is a response only when the response paused: one that
  // called tools has their results after it, and any other ended the run.
  if (state.transcript.at(-1)?.role === 'assistant') return 'with a paused response to resume';
  return undefined;
}

/**
 * Whether a summary was asked for while the run's tool round was open, as the journal stood when
 * the call began, or asked for again once it was written. A call from a node that woke from a
 * pause after its run had moved is expected, as `noRepeatedCalls` says.
 */
function summaryCallViolations(
  runs: readonly JournaledRun[],
  written: ReadonlyMap<string, number>,
  history: History,
): Violation[] {
  const byId = new Map(runs.map((r) => [r.runId, r]));
  const stale = staleCaller(history);
  return notes(history, 'modelCall').flatMap((n): Violation[] => {
    const { runId, step, compacting } = n.data as {
      runId: string;
      step: number;
      compacting?: true;
    };
    const run = byId.get(runId);
    if (compacting !== true || run === undefined) return [];
    const problem = summaryCallProblem(run, step, n.time, written);
    if (problem === undefined) return [];
    const expected = stale(n, runId);
    return [
      {
        invariant: 'compactsCleanly',
        message: `run ${runId} asked for the summary before step ${String(step)} at ${ms(n.time)}, ${problem}`,
        time: n.time,
        nodes: [n.node],
        ...(expected === undefined ? {} : { expected }),
      },
    ];
  });
}

/** What was wrong with asking for `run`'s summary before `step` at `time`, if anything was. */
function summaryCallProblem(
  run: JournaledRun,
  step: number,
  time: number,
  written: ReadonlyMap<string, number>,
): string | undefined {
  let state = initialState;
  for (const e of run.events) {
    const at = written.get(key(run.persistenceId, e.seq));
    if (at === undefined || at > time) break;
    const event = e.event as RunEvent;
    if (event.type === 'transcriptCompacted' && event.step === step) {
      return `after it was written at ${ms(at)}`;
    }
    try {
      state = onEvent(state, event);
    } catch {
      return undefined;
    }
  }
  // A finished run has nothing pending, so tools pending means it was running.
  return state.pending.kind === 'tools' ? 'with a tool round open' : undefined;
}

/**
 * Why an ending that isn't the recorded one is expected, if it is (decision 0017): a call to a
 * tool that isn't idempotent was cut off, so the model was told it may or may not have run and
 * the recording no longer follows (decision 0003), or a step's attempts ran out under the plan's
 * faults, which ends it as its budget says.
 */
function expectedEnding(
  runs: readonly JournaledRun[],
  idempotent: (agent: string, tool: string) => boolean,
): string | undefined {
  for (const run of runs) {
    const names = new Map<string, string>();
    for (const e of run.events) {
      const event = e.event as RunEvent;
      if (event.type === 'modelResponded') {
        for (const call of event.response.toolCalls) names.set(call.id, call.name);
      }
      if (event.type === 'toolFinished') {
        const tool = names.get(event.callId) ?? '';
        const result: ToolResult = event.result;
        if (!result.ok && result.interrupted === true && !idempotent(run.agent.name, tool)) {
          return `${tool} was cut off in run ${run.runId}, and isn't safe to run again (0003)`;
        }
        if (!result.ok && result.error.startsWith('The tool call failed ')) {
          return `${tool}'s attempts ran out in run ${run.runId}, under the plan's faults`;
        }
      }
      if (event.type === 'runFinished') {
        const ranOut = callRanOut(event.text);
        if (ranOut !== undefined) {
          return `${ranOut} attempts ran out in run ${run.runId}, under the plan's faults`;
        }
      }
    }
  }
  return undefined;
}

/** Whose attempts ran out, if a run that ended with `text` ended when a call's did. */
function callRanOut(text: string): string | undefined {
  if (text.startsWith('The model call failed ') && / times\. /.test(text)) return "a model call's";
  // The summary's, before a step (decision 0031).
  if (/^The compaction before step \d+ failed \d+ times\. /.test(text)) return "a summary's";
  return undefined;
}

/** Each budget a run must keep to: its steps, its tree's tokens give or take a step, and its deadline. */
function budgetViolations(
  run: JournaledRun,
  written: ReadonlyMap<string, number>,
  faults: readonly (readonly [number, number])[],
  history: History,
): Violation[] {
  const events = run.events.map((e) => e.event as RunEvent);
  const started = events[0];
  if (started?.type !== 'runStarted') return [];
  const limits = started.limits ?? {};
  const out = stepsViolations(run, written, history);
  const tokens = tokensViolations(run, events, limits, history);
  // A journal the fold refuses has no usage to judge, and no deadline worth judging either.
  if (tokens === undefined) return out;
  return [...out, ...tokens, ...deadlineViolations(run, started, limits, written, faults, history)];
}

/** A violation of `budgetsHold` by `run`. */
function budgetViolation(run: JournaledRun, message: string, time: number): Violation {
  return { invariant: 'budgetsHold', message: `run ${run.runId} ${message}`, time };
}

/** Whether `run` took more steps than its budget allows. */
function stepsViolations(
  run: JournaledRun,
  written: ReadonlyMap<string, number>,
  history: History,
): Violation[] {
  const { budget } = run.agent;
  const responses = run.events.filter((e) => (e.event as RunEvent).type === 'modelResponded');
  if (responses.length > budget.maxSteps) {
    const extra = responses[budget.maxSteps];
    return [
      budgetViolation(
        run,
        `took ${String(responses.length)} steps, past its budget of ${String(budget.maxSteps)}`,
        (extra === undefined ? undefined : written.get(key(run.persistenceId, extra.seq))) ??
          endOf(history),
      ),
    ];
  }
  return [];
}

/**
 * Whether `run`'s tree used more than a step past its token budget, or `undefined` if the fold
 * refuses its journal.
 */
function tokensViolations(
  run: JournaledRun,
  events: readonly RunEvent[],
  limits: RunLimits,
  history: History,
): Violation[] | undefined {
  const maxTokens = maxTokensOf(run.agent.budget, limits);
  if (maxTokens === undefined) return [];
  let state;
  try {
    state = foldRun(run.agent, run.runId, events).state;
  } catch {
    return undefined;
  }
  let largest = 0;
  for (const event of events) {
    // A summary's tokens count as a step's do (decision 0031), so it may be the one past the budget.
    if (event.type !== 'modelResponded' && event.type !== 'transcriptCompacted') continue;
    largest = Math.max(
      largest,
      event.response.usage.inputTokens + event.response.usage.outputTokens,
    );
  }
  const used = state.treeUsage.inputTokens + state.treeUsage.outputTokens;
  if (used > maxTokens + largest) {
    return [
      budgetViolation(
        run,
        `used ${String(used)} tokens, more than a step past its budget of ${String(maxTokens)}`,
        endOf(history),
      ),
    ];
  }
  return [];
}

/** Whether `run` finished, or was still running, past its deadline and the faults then. */
function deadlineViolations(
  run: JournaledRun,
  started: Extract<RunEvent, { type: 'runStarted' }>,
  limits: RunLimits,
  written: ReadonlyMap<string, number>,
  faults: readonly (readonly [number, number])[],
  history: History,
): Violation[] {
  const deadline = deadlineOf(run.agent.budget, limits, started.startedAt);
  const begun = written.get(key(run.persistenceId, 1));
  if (deadline === undefined || begun === undefined) return [];
  // Measured on each node's clock from a time in the journal, so after a failover a deadline
  // shifts by how far the two clocks drifted apart: the bound milestone 5 documents.
  const drift = Math.ceil(((deadline - started.startedAt) * 2 * largestDrift(history)) / 1_000_000);
  const due = begun + (deadline - started.startedAt);
  // A fault under way at the deadline holds the run up, so it's judged from when they're over.
  const clear = clearFrom(faults, due);
  const finished = finishOf(run);
  const at = finished === undefined ? undefined : written.get(key(run.persistenceId, finished.seq));
  const bound = clear + DEADLINE_GRACE_MS + drift;
  if ((at ?? endOf(history)) > bound) {
    return [
      budgetViolation(
        run,
        at === undefined
          ? `was still running at ${ms(endOf(history))}, past its deadline at ${ms(due)}`
          : `finished at ${ms(at)}, past its deadline at ${ms(due)}${clear > due ? `, and the faults then over at ${ms(clear)}` : ''}`,
        at ?? endOf(history),
      ),
    ];
  }
  return [];
}

/** Every call a run asked approval for is asked once, decided at most once, and runs only once decided. */
function approvalViolations(
  run: JournaledRun,
  written: ReadonlyMap<string, number>,
  history: History,
): Violation[] {
  const asked = new Map<string, number>();
  const decided = new Map<string, number>();
  const out: Violation[] = [];
  const fail = (message: string, seq: number): void => {
    out.push({
      invariant: 'approvalsSurvive',
      message: `run ${run.runId} ${message}`,
      time: written.get(key(run.persistenceId, seq)) ?? endOf(history),
    });
  };
  for (const e of run.events) {
    const event = e.event as RunEvent;
    if (event.type === 'approvalRequested') {
      if (asked.has(event.callId)) {
        fail(
          `asked for approval of call ${event.callId} again${decided.has(event.callId) ? ', after it was decided' : ''}`,
          e.seq,
        );
      }
      asked.set(event.callId, e.seq);
    } else if (event.type === 'approvalDecided') {
      if (decided.has(event.callId)) fail(`decided call ${event.callId} twice`, e.seq);
      decided.set(event.callId, e.seq);
    } else if (event.type === 'toolFinished') {
      if (asked.has(event.callId) && !decided.has(event.callId)) {
        fail(
          `finished call ${event.callId}, which was waiting for approval, with no decision`,
          e.seq,
        );
      }
    }
  }
  return out;
}

/** The runs in the journal at the run's end, each matched to its agent by its stream id. */
export function journaledRuns(history: History, agents: readonly Agent[]): JournaledRun[] {
  const last = history.at(-1);
  if (last?.kind !== 'journal') return [];
  const streams = new Map<string, JournalEvent[]>();
  for (const e of last.events) {
    const list = streams.get(e.persistenceId) ?? [];
    list.push(e);
    streams.set(e.persistenceId, list);
  }
  // The longest name first, so an agent named `a-b` isn't taken for `a`.
  const named = [...agents].sort((a, b) => b.name.length - a.name.length);
  return [...streams].flatMap(([persistenceId, events]): JournaledRun[] => {
    const agent = named.find((a) => persistenceId.startsWith(a.persistenceId('')));
    if (agent === undefined) return [];
    const runId = persistenceId.slice(agent.persistenceId('').length);
    return [{ agent, runId, persistenceId, events: [...events].sort((a, b) => a.seq - b.seq) }];
  });
}

/**
 * Why a call is expected though it repeats one, if it is: it came from a node that had been paused
 * past its lease, after its run had moved to another node, which the lease can't prevent and the
 * journal's sequence check fences (Troupe's 0029). Undefined for any other call.
 */
function staleCaller(history: History): (n: NoteEntry, runId: string) => string | undefined {
  const pauses = faultSpans(history).filter((f) => 'pause' in f.fault);
  if (pauses.length === 0) return () => undefined;
  const instances = entityInstances(history);
  return (n, runId) => {
    const rootId = runId.split('/')[0] ?? runId;
    const woke = pauses.some((p) => faultNode(p.fault) === n.node && p.to <= n.time);
    const moved = instances.some(
      (i) => i.id === rootId && !(i.node === n.node && i.inc === n.inc) && i.from < n.time,
    );
    return woke && moved
      ? `${n.node} woke from a pause after run ${rootId} had moved, and called the model before the journal fenced it (Troupe's 0029)`
      : undefined;
  };
}

/** Each run's agent's name, by run id. */
function agentsByRun(runs: readonly JournaledRun[]): ReadonlyMap<string, string> {
  return new Map(runs.map((r) => [r.runId, r.agent.name]));
}

/** A run's `runFinished`, with its seq. */
export function finishOf(
  run: JournaledRun,
): { readonly seq: number; readonly outcome: string; readonly text: string } | undefined {
  for (const e of run.events) {
    const event = e.event as RunEvent;
    if (event.type === 'runFinished')
      return { seq: e.seq, outcome: event.outcome, text: event.text };
  }
  return undefined;
}

/**
 * When each stored event was written, in ms of simulation time, by stream and seq: the time of
 * the append that applied it. One applied while its reply was lost still counts, since it's in the
 * journal from then on.
 */
export function writtenAt(history: History): ReadonlyMap<string, number> {
  const at = new Map<string, number>();
  for (const e of history) {
    if (e.kind !== 'db' || e.op !== 'journal.append' || !e.applied) continue;
    const where = e.target.lastIndexOf('@');
    const plus = e.target.lastIndexOf('+');
    if (where < 0 || plus < where) continue;
    const stream = e.target.slice(0, where);
    const after = Number(e.target.slice(where + 1, plus));
    const count = Number(e.target.slice(plus + 1));
    for (let i = 1; i <= count; i++) {
      const k = key(stream, after + i);
      if (!at.has(k)) at.set(k, e.time);
    }
  }
  return at;
}

/** Every fault's span in the run, from its beginning to its end, or the run's end if it never ended. */
function faultWindows(history: History): (readonly [number, number])[] {
  const begun = new Map<number, number>();
  const spans: (readonly [number, number])[] = [];
  for (const e of history) {
    if (e.kind !== 'fault') continue;
    const fault: FaultEntry = e;
    if (fault.phase === 'begin') begun.set(fault.index, fault.time);
    else {
      spans.push([begun.get(fault.index) ?? fault.time, fault.time]);
      begun.delete(fault.index);
    }
  }
  const end = endOf(history);
  for (const from of begun.values()) spans.push([from, end]);
  return spans;
}

/** The first time from `t` on when no fault is under way. */
function clearFrom(spans: readonly (readonly [number, number])[], t: number): number {
  let clear = t;
  for (let moved = true; moved;) {
    moved = false;
    for (const [from, to] of spans) {
      if (from <= clear && clear < to) {
        clear = to;
        moved = true;
      }
    }
  }
  return clear;
}

export function notes(history: History, name: string): NoteEntry[] {
  return history.filter(
    (e): e is NoteEntry => e.kind === 'note' && e.name === name && isObject(e.data),
  );
}

function isObject(value: JsonValue | undefined): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function endOf(history: History): number {
  return history.at(-1)?.time ?? 0;
}

export function key(stream: string, seq: number): string {
  return `${stream}#${String(seq)}`;
}

export function ms(n: number): string {
  return `${String(n)} ms`;
}

function clip(text: string): string {
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}
