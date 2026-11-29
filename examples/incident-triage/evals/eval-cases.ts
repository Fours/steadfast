// The incident-triage example's eval cases (milestone 4, T5): incident 4211 approved, denied and
// left to time out, each with its recording and a scorer in code. `npm run example:eval` replays
// and rehearses them, the tests check what it finds, and the demo's evals page runs the same, so
// this uses nothing from Node: the caller loads the recordings.

import type { RunReport, RunTimeline } from '@kylewillett/steadfast';
import type { EvalCase, Recording } from '@kylewillett/steadfast/evals';
import { ANALYST_AGENT, incidentAgents, INPUT, TRIAGE_AGENT } from '../incident/agents.ts';
import { incidentTools } from '../incident/tools.ts';
import { CASES, DECISIONS, DECIDER, type CaseName } from './cases.ts';

/** What each case is scored on. */
export type IncidentScores = {
  /** The run finished `completed`. */
  readonly completed: boolean;
  /** Its answer names the cause: the payments deploy that shrank the database pool. */
  readonly namesCause: boolean;
  /** Payments was paged once if the page was approved, and never if it wasn't. */
  readonly pageAsDecided: boolean;
  /** How many steps the triage run took. */
  readonly steps: number;
};

/** A change to the agents, as someone might make one, to show what a replay finds. */
export type Change = 'round-metrics';

/** Every change the example can make. */
export const CHANGES: readonly Change[] = ['round-metrics'];

/** What {@link incidentCases} builds the cases from. */
export interface IncidentCasesOptions {
  /** Each case's recording, by name. */
  readonly recordings: Readonly<Record<CaseName, Recording>>;
  /** A change to make to the agents. Default none. */
  readonly change?: Change;
}

/** The example's three cases, in the order the evals run them. */
export function incidentCases(options: IncidentCasesOptions): EvalCase<IncidentScores>[] {
  const roundMetrics = options.change === 'round-metrics';
  return CASES.map((name) => {
    const decision = DECISIONS[name];
    return {
      name,
      input: INPUT,
      recording: options.recordings[name],
      agents: (env) => {
        const agents = incidentAgents({
          models: { triage: env.model(TRIAGE_AGENT), analyst: env.model(ANALYST_AGENT) },
          tools: incidentTools({ roundMetrics }),
          persistence: env.persistence,
          clock: env.clock,
        });
        return [agents.triage, agents.analyst];
      },
      score: (report, timeline) => scoreIncident(report, timeline, decision?.approved === true),
      approve: (asked) =>
        decision === undefined || asked.tool !== 'page_oncall'
          ? undefined
          : { approved: decision.approved, by: DECIDER, afterMs: decision.afterMs },
    };
  });
}

/** Scores a triage run: did it finish, name the cause, and page as the person decided? */
export function scoreIncident(
  report: RunReport,
  timeline: RunTimeline,
  approved: boolean,
): IncidentScores {
  const pages = timeline.steps
    .flatMap((s) => s.tools)
    .filter((t) => t.name === 'page_oncall' && t.result?.ok === true).length;
  return {
    completed: report.outcome === 'completed',
    namesCause: /v2\.14\.0/.test(report.text) && /pool/.test(report.text),
    pageAsDecided: pages === (approved ? 1 : 0),
    steps: timeline.steps.length,
  };
}
