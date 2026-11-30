// Incident 4211 rehearsed for the evals page (milestone 4, T6): seed after seed, a planted bug
// hunted and shrunk, and the recording replayed against a changed tool. It's the real code, on
// Rehearsal's simulated node (decision 0017), with no React and no clock of its own, so the page's
// worker drives it and the tests run it as it is.
// Only the worker loads it, so the package and Rehearsal stay out of the page's own chunk.
import { rehearse, StallError, type Scenario, type Violation } from '@kylewillett/troupe/rehearsal';
import type { Agent } from '@kylewillett/steadfast';
import { INVARIANTS, replay, type Recording } from '@kylewillett/steadfast/evals';
import { rehearseRunWith } from '../../../../src/evals/rehearse-run.ts';
import { caseAgents } from '../../../../examples/incident-triage/evals/cases.ts';
import { incidentAgents } from '../../../../examples/incident-triage/incident/agents.ts';
import { scriptedModels } from '../../../../examples/incident-triage/incident/script.ts';
import { incidentTools } from '../../../../examples/incident-triage/incident/tools.ts';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { planWords, type FaultWords } from './faults.ts';
import { invariantFor, type PagePlant } from './plants.ts';
import { seedRun, type SeedRun } from './seed-run.ts';

/** One seed's run, as the strip shows it. */
export interface SeedResult {
  readonly seed: number;
  readonly plant?: PagePlant;
  /** The faults the seed drew. */
  readonly faults: readonly FaultWords[];
  /** How long the run lasted, in ms of simulated time. */
  readonly untilMs: number;
  /** The first invariant it broke, if any, and how. */
  readonly broke?: { readonly invariant: string; readonly message: string };
}

/** A failing seed, shrunk. */
export interface Found {
  readonly seed: number;
  readonly plant?: PagePlant;
  readonly invariant: string;
  readonly message: string;
  /** The seed's own faults. */
  readonly drawn: readonly FaultWords[];
  /** The fewest of them that still break it. */
  readonly shrunk: readonly FaultWords[];
  /** How many runs shrinking took. */
  readonly runs: number;
  /** The line that replays the shrunk run exactly. */
  readonly replay: string;
}

/** A seed's run, for the run view: opened where it broke, or at its end if it held. */
export interface Opened {
  readonly seed: number;
  readonly plant?: PagePlant;
  readonly broke?: { readonly invariant: string; readonly message: string };
  readonly run: SeedRun;
}

/** Where replaying against `query_metrics` rounding its values leaves the recording. */
export interface ToolChange {
  readonly kind: 'matched' | 'diverged';
  /** The run that left it, and the step. */
  readonly runId?: string;
  readonly step?: number;
  /** Why, in a sentence. */
  readonly message: string;
  /** For a tool's changed result: what the recording has, and what the tool returns now. */
  readonly recorded?: string;
  readonly now?: string;
}

/**
 * The violation the page shows. A planted bug breaks more than its own invariant, such as how the
 * run ends, so its own comes first, since it's the one the page is hunting.
 */
function preferred(
  violations: readonly Violation[],
  plant: PagePlant | undefined,
): Violation | undefined {
  const own = plant === undefined ? undefined : invariantFor(plant);
  return violations.find((v) => v.invariant === own) ?? violations[0];
}

/** Incident 4211's rehearsal, clean or with a bug planted, each made once. */
export class Rehearser {
  readonly #recording: Recording;
  readonly #agents: readonly Agent[] = caseAgents();
  readonly #scenarios = new Map<PagePlant | 'clean', Scenario>();

  constructor(recording: Recording) {
    this.#recording = recording;
  }

  #scenario(plant: PagePlant | undefined): Scenario {
    const key = plant ?? 'clean';
    let s = this.#scenarios.get(key);
    if (s === undefined) {
      const options = { recording: this.#recording, agents: caseAgents() };
      s = rehearseRunWith(options, plant === undefined ? {} : { plant });
      this.#scenarios.set(key, s);
    }
    return s;
  }

  /** Runs one seed, and says what it broke, if anything. A stalled run breaks `stalled`. */
  async check(seed: number, plant?: PagePlant): Promise<SeedResult> {
    const base = plant === undefined ? { seed } : { seed, plant };
    try {
      const run = await this.#scenario(plant).run({ seed });
      const v = preferred(run.violations, plant);
      return {
        ...base,
        faults: planWords(run.plan),
        untilMs: run.untilMs,
        ...(v === undefined ? {} : { broke: { invariant: v.invariant, message: v.message } }),
      };
    } catch (error) {
      if (!(error instanceof StallError)) throw error;
      return {
        ...base,
        faults: [],
        untilMs: 0,
        broke: { invariant: 'stalled', message: error.message },
      };
    }
  }

  /**
   * Shrinks a failing seed to the fewest faults that still break it, as Rehearsal does, with a bug
   * planted for the invariant it must break. Undefined if the seed holds.
   */
  async hunt(seed: number, plant?: PagePlant): Promise<Found | undefined> {
    const s = this.#scenario(plant);
    // With a bug planted, shrink for its own invariant only, as T4's hunts do.
    const own = plant === undefined ? undefined : invariantFor(plant);
    const ignore = own === undefined ? [] : INVARIANTS.filter((i) => i !== own);
    const report = await rehearse(s, { seeds: { from: seed, count: 1 }, ignore });
    const failure = report.failures[0];
    if (failure === undefined) return undefined;
    return {
      seed,
      ...(plant === undefined ? {} : { plant }),
      invariant: failure.invariant,
      message: failure.shrunk.violation.message,
      drawn: planWords(failure.plan),
      shrunk: planWords(failure.shrunk.plan),
      runs: failure.shrunk.runs,
      replay: failure.replay,
    };
  }

  /** Runs one seed again, and opens its run where it broke, or at its end if it held. */
  async open(seed: number, plant?: PagePlant): Promise<Opened> {
    const run = await this.#scenario(plant).run({ seed });
    const v = preferred(run.violations, plant);
    return {
      seed,
      ...(plant === undefined ? {} : { plant }),
      ...(v === undefined ? {} : { broke: { invariant: v.invariant, message: v.message } }),
      run: seedRun(run.history, this.#recording, this.#agents, v),
    };
  }

  /** Replays the recording, with no model, against `query_metrics` rounding its values. */
  async changeTool(): Promise<ToolChange> {
    const agents = incidentAgents({
      models: scriptedModels({ triage: 0, analyst: 0 }),
      tools: incidentTools({ roundMetrics: true }),
      persistence: inMemoryPersistence(),
    });
    const result = await replay(this.#recording, [agents.triage, agents.analyst]);
    if (result.kind === 'matched') {
      return { kind: 'matched', message: 'The run replayed to the end of its recording.' };
    }
    const { reason } = result;
    return {
      kind: 'diverged',
      runId: result.runId,
      step: result.step,
      message: reason.message,
      ...(reason.kind === 'toolResult'
        ? { recorded: JSON.stringify(reason.recorded), now: JSON.stringify(reason.now) }
        : {}),
    };
  }
}
