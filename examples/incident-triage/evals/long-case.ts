// The long case (milestone 7, T4, decision 0033): incident 4318, whose log analyst reads fourteen
// logs before it reports, recorded twice from the scripted models, once with the analyst
// compacting its transcript and once without. Replaying both and comparing them says what
// compaction costs and saves on the scripted models; running both live on Claude says whether a
// summary keeps what the task needs, which scripted models can't. Kept apart from the 4211 cases,
// which the cluster's tests, the rehearsal's history hashes and the demo read. Uses nothing from
// Node, so the caller loads the recordings.

import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import {
  startRun,
  type Agent,
  type Model,
  type RunReport,
  type RunTimeline,
} from '@kylewillett/steadfast';
import {
  compare,
  foldRecording,
  record,
  type CaseResult,
  type Comparison,
  type EvalCase,
  type EvalResults,
  type Recording,
} from '@kylewillett/steadfast/evals';
import { ANALYST_AGENT, incidentAgents, TRIAGE_AGENT } from '../incident/agents.ts';
import { LONG_INPUT, longAnalystModel, longTriageModel } from '../incident/long-script.ts';
import { incidentTools } from '../incident/tools.ts';
import { DECIDER, delay, paced, TOOL_MS } from './cases.ts';

/** The case's name, in an eval's results. */
export const LONG_CASE = 'long-investigation';

/** The run id it's recorded as: the incident's. */
export const LONG_RUN_ID = 'incident-4318';

/**
 * The analyst's `compactAt` when it compacts: the scripted analyst compacts twice in its fifteen
 * steps, after its seventh read and after its fourteenth, before it reports.
 */
export const LONG_COMPACT_AT = 4_000;

/** The analyst's step budget: fourteen reads and a report, with room to spare. */
export const LONG_ANALYST_MAX_STEPS = 24;

/** The tree's token budget, high enough that a run that never compacts isn't stopped by it. */
export const LONG_MAX_TOKENS = 1_000_000;

/** How long the person takes to approve the page, in ms. */
export const LONG_APPROVE_AFTER_MS = 30_000;

/** The case with the analyst compacting, or without. */
export type LongVariant = 'compacted' | 'uncompacted';

/** Both variants, the one compared against first. */
export const LONG_VARIANTS: readonly LongVariant[] = ['uncompacted', 'compacted'];

/** Each variant's recording's file name, without `.json`. */
export const LONG_RECORDINGS: Readonly<Record<LongVariant, string>> = {
  compacted: 'long-investigation',
  uncompacted: 'long-investigation-uncompacted',
};

/** What the long case is scored on. */
export type LongScores = {
  /** The run finished `completed`. */
  readonly completed: boolean;
  /** Its answer names the cause: config push pc-7731, which cut the cache to 512mb. */
  readonly namesCause: boolean;
  /** Platform was paged once. */
  readonly pageAsDecided: boolean;
  /** How many steps the triage run took. */
  readonly steps: number;
};

/** The case's scores, with the tree's tokens, which `compare` pairs as it does any score. */
export type LongScoresWithTokens = LongScores & {
  /** Input and output tokens across the run tree, summaries included. */
  readonly tokens: number;
};

/** What the case's agents are built on. */
interface LongEnv {
  readonly models: { readonly triage: Model; readonly analyst: Model };
  readonly persistence: Persistence;
  readonly clock?: () => number;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** The case's agents, the root first, with the analyst compacting or not. */
function agentsOn(variant: LongVariant, env: LongEnv): readonly [Agent, Agent] {
  const { wait } = env;
  const agents = incidentAgents({
    models: env.models,
    tools: incidentTools({
      incident: '4318',
      ...(wait === undefined ? {} : { before: (tool, signal) => wait(TOOL_MS[tool], signal) }),
    }),
    persistence: env.persistence,
    ...(env.clock === undefined ? {} : { clock: env.clock }),
    maxTokens: LONG_MAX_TOKENS,
    analystMaxSteps: LONG_ANALYST_MAX_STEPS,
    ...(variant === 'compacted' ? { analystContext: { compactAt: LONG_COMPACT_AT } } : {}),
  });
  return [agents.triage, agents.analyst];
}

/**
 * The case's agents, the root first, as `replay` and `rehearseRun` take them. Their models are
 * the scripted ones, which neither calls: each replaces them.
 */
export function longAgents(variant: LongVariant): readonly Agent[] {
  return agentsOn(variant, {
    models: { triage: longTriageModel(), analyst: longAnalystModel() },
    persistence: inMemoryPersistence(),
  });
}

/** Records the case on a testkit of its own, to its end, with each call and tool taking time. */
export async function recordLong(variant: LongVariant): Promise<Recording> {
  const kit = createTestKit();
  try {
    const clock = () => kit.scheduler.now();
    const wait = (ms: number, signal: AbortSignal) => delay(kit, ms, signal);
    const [triage, analyst] = agentsOn(variant, {
      models: { triage: paced(longTriageModel(), wait), analyst: paced(longAnalystModel(), wait) },
      persistence: inMemoryPersistence({ clock }),
      clock,
      wait,
    });
    const run = { finished: false };
    const handle = startRun(kit.system, triage, LONG_RUN_ID, {
      input: LONG_INPUT,
      onProgress: (p) => {
        if (p.type !== 'journaled' || p.event.type !== 'approvalRequested') return;
        const { runId, callId } = p.event;
        kit.scheduler.setTimer(() => {
          void handle.decide({ runId, callId, approved: true, by: DECIDER });
        }, LONG_APPROVE_AFTER_MS);
      },
    });
    void handle.done.then(() => (run.finished = true));
    await kit.settle();
    while (!run.finished) {
      const next = kit.scheduler.nextTimerAt();
      if (next === undefined) break;
      await kit.advance(Math.max(0, next - kit.scheduler.now()));
    }
    return await record([triage, analyst], LONG_RUN_ID);
  } finally {
    await kit.shutdown();
  }
}

/** What {@link longCase} builds the case from. */
export interface LongCaseOptions {
  /** With the analyst compacting, or without. */
  readonly variant: LongVariant;
  /** The case's name. Default {@link LONG_CASE}; a live comparison runs it several times. */
  readonly name?: string;
  /** Its recording, to replay. Missing for a case that's only run live. */
  readonly recording?: Recording;
}

/** The long case, as an eval runs it. */
export function longCase(options: LongCaseOptions): EvalCase<LongScores> {
  return {
    name: options.name ?? LONG_CASE,
    input: LONG_INPUT,
    ...(options.recording === undefined ? {} : { recording: options.recording }),
    agents: (env) =>
      agentsOn(options.variant, {
        models: { triage: env.model(TRIAGE_AGENT), analyst: env.model(ANALYST_AGENT) },
        persistence: env.persistence,
        clock: env.clock,
      }),
    score: scoreLong,
    approve: (asked) =>
      asked.tool === 'page_oncall'
        ? { approved: true, by: DECIDER, afterMs: LONG_APPROVE_AFTER_MS }
        : undefined,
  };
}

/** Scores the long case: did it finish, name the cause, and page platform once? */
export function scoreLong(report: RunReport, timeline: RunTimeline): LongScores {
  const pages = timeline.steps
    .flatMap((s) => s.tools)
    .filter((t) => t.name === 'page_oncall' && t.result?.ok === true).length;
  return {
    completed: report.outcome === 'completed',
    namesCause: /pc-7731/.test(report.text) && /512\s?mb/i.test(report.text),
    pageAsDecided: pages === 1,
    steps: timeline.steps.length,
  };
}

/** What the analyst's run did, which the root's report and timeline don't say. */
export interface AnalystFacts {
  /** Its model steps, summaries not counted. */
  readonly steps: number;
  /** How many times it compacted. */
  readonly compactions: number;
  /** The most input tokens any one of its model calls was sent, summaries included. */
  readonly largestRequest: number;
  /** Each summary it wrote, in order. */
  readonly summaries: readonly string[];
}

/** What the analyst's run in `recording` did. Every run of the analyst's counts, summed. */
export function analystFacts(recording: Recording): AnalystFacts {
  const runs = recording.runs.filter((r) => r.agent === ANALYST_AGENT);
  const folds = runs.map((r) => foldRecording(recording, r.runId));
  const inputs = folds.flatMap((f) => [
    ...f.steps.map((s) => s.response?.usage.inputTokens ?? 0),
    ...f.compactions.map((c) => c.response?.usage.inputTokens ?? 0),
  ]);
  return {
    steps: folds.reduce((n, f) => n + f.steps.length, 0),
    compactions: folds.reduce((n, f) => n + f.compactions.length, 0),
    largestRequest: Math.max(0, ...inputs),
    summaries: folds.flatMap((f) => f.compactions.flatMap((c) => c.summary ?? [])),
  };
}

/** `results`, each scored case with its tree's tokens as a score, so `compare` pairs them. */
export function withTokens(results: EvalResults<LongScores>): EvalResults<LongScoresWithTokens> {
  const cases = results.cases.map((c): CaseResult<LongScoresWithTokens> => {
    const { scores, ...rest } = c;
    if (scores === undefined || c.usage === undefined) return rest;
    return { ...rest, scores: { ...scores, tokens: c.usage.inputTokens + c.usage.outputTokens } };
  });
  return { ...results, cases };
}

/** The long case's two evals, without compaction and with, and what each case's analyst did. */
export interface LongComparison {
  readonly without: EvalResults<LongScores>;
  readonly with: EvalResults<LongScores>;
  /** Each eval's analysts, by case name: from the recordings replayed, or a live run's new ones. */
  readonly analysts: Readonly<Record<LongVariant, Readonly<Record<string, AnalystFacts>>>>;
}

/** `compare(without, with)` on the long case, with tokens paired as a score. */
export function compareLong(results: LongComparison): Comparison {
  return compare(withTokens(results.without), withTokens(results.with));
}

/** The comparison as Markdown: each score's paired difference, then what the analysts did. */
export function longReport(results: LongComparison, how: string): string {
  const comparison = compareLong(results);
  const n = comparison.paired.length;
  const lines = [
    `# ${LONG_CASE}, without compaction and with`,
    '',
    `${how}. ${String(n)} ${n === 1 ? 'case' : 'cases'} paired. With compaction, the log ` +
      `analyst compacts at ${String(LONG_COMPACT_AT)} tokens.`,
    '',
    '| score | without | with | difference | 95% interval |',
    '|---|---:|---:|---:|---|',
    ...comparison.metrics.map(
      (m) =>
        `| ${m.metric} | ${fixed(m.before)} | ${fixed(m.after)} | ${signed(m.difference)} | ` +
        `${signed(m.interval[0])} to ${signed(m.interval[1])}${m.significant ? '' : ', not significant'} |`,
    ),
    '',
  ];
  if (n === 1) {
    lines.push(
      'One pair, from scripted models that answer the same every time, so each difference is ' +
        'exact and its interval is a point. A live comparison gives intervals.',
      '',
    );
  }
  if (comparison.regressions.length > 0) {
    lines.push('Regressions, from a pass without compaction to a fail with it:', '');
    for (const r of comparison.regressions) lines.push(`- ${r.case}: ${r.metric}`);
    lines.push('');
  }
  const means = (variant: LongVariant) => {
    const facts = Object.values(results.analysts[variant]);
    const avg = (pick: (f: AnalystFacts) => number) =>
      facts.length === 0 ? 0 : facts.reduce((s, f) => s + pick(f), 0) / facts.length;
    return {
      steps: avg((f) => f.steps),
      compactions: avg((f) => f.compactions),
      largestRequest: avg((f) => f.largestRequest),
    };
  };
  const without = means('uncompacted');
  const withIt = means('compacted');
  lines.push(
    '| the log analyst, mean per case | without | with |',
    '|---|---:|---:|',
    `| model steps | ${fixed(without.steps)} | ${fixed(withIt.steps)} |`,
    `| compactions | ${fixed(without.compactions)} | ${fixed(withIt.compactions)} |`,
    `| largest request, input tokens | ${fixed(without.largestRequest)} | ` +
      `${fixed(withIt.largestRequest)} |`,
    '',
  );
  return `${lines.join('\n')}\n`;
}

/** A number as an integer, or to two places if it isn't one. */
function fixed(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** {@link fixed}, with a plus sign on a positive number. */
function signed(n: number): string {
  return n > 0 ? `+${fixed(n)}` : fixed(n);
}
