// Opening a recording: the same timeline `readRun` gives, from the recording alone, folded through
// stand-in agents built from its specs. The stand-ins are real agents, so the fold derives every
// request and sub-run exactly as it would from the live ones, but their models, tools and journals
// refuse to be used: a recording is for reading.

import { agent, type Agent, type ContextOptions } from '../agent.js';
import { delegate } from '../delegate.js';
import type { Model } from '../model.js';
import { foldRun, type RunTimeline } from '../read-run.js';
import { tool, type Tool } from '../tool.js';
import {
  FORMAT,
  type AgentSpec,
  type RecordedContext,
  type RecordedRun,
  type Recording,
} from './recording.js';

/** Stand-ins by name, once per recording, since a recording is never changed once it's made. */
const standIns = new WeakMap<Recording, ReadonlyMap<string, Agent>>();

/**
 * Folds run `runId` of `recording` as `readRun` reads it from a journal: its state, its
 * events and its steps, up to `upTo` events or all of them. Pure, and needs no model, journal or
 * actor system, so a run view can show a recorded run with no live system at all: pass it, wrapped
 * in a promise, as the store's `read`, with {@link recordedAgents} as its agents.
 * @throws TypeError for a recording in a format this Steadfast doesn't read, a malformed one, a run
 *   it doesn't hold, or a bad `upTo`.
 * @throws RangeError when `upTo` is past the run's last event.
 */
export function foldRecording(recording: Recording, runId: string, upTo?: number): RunTimeline {
  const agents = agentsFor(recording, 'foldRecording');
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError('foldRecording: runId must be a non-empty string');
  }
  if (upTo !== undefined && !(Number.isSafeInteger(upTo) && upTo >= 0)) {
    throw new TypeError('foldRecording: upTo must be a non-negative integer');
  }
  const run = recording.runs.find((r) => r.runId === runId);
  if (run === undefined) throw new TypeError(`foldRecording: the recording has no run ${runId}`);
  const standIn = agents.get(run.agent);
  if (standIn === undefined) {
    throw new TypeError(`foldRecording: run ${runId} is of agent "${run.agent}", which it lacks`);
  }
  if (upTo !== undefined && upTo > run.events.length) {
    throw new RangeError(
      `foldRecording: run ${runId} ends at event ${String(run.events.length)}, before ${String(upTo)}`,
    );
  }
  const events = run.events.slice(0, upTo);
  events.forEach((e, i) => {
    if (e.seq !== i + 1) {
      throw new TypeError(
        `foldRecording: run ${runId} skips from event ${String(i)} to ${String(e.seq)}`,
      );
    }
  });
  return {
    ...foldRun(
      standIn,
      runId,
      events.map((e) => e.event),
    ),
    events,
  };
}

/**
 * Agents built from a recording's specs, in its order: the same names, models' names, system
 * prompts, tools and budgets, so folding a run through one gives what folding it through the live
 * agent did. Calling one's model or tools fails, and so does writing to its journal, which is
 * always empty.
 * @throws TypeError for a recording in a format this Steadfast doesn't read, or a malformed one.
 */
export function recordedAgents(recording: Recording): readonly Agent[] {
  const agents = agentsFor(recording, 'recordedAgents');
  return recording.agents.map((spec) => agents.get(spec.name) as Agent);
}

function agentsFor(recording: Recording, where: string): ReadonlyMap<string, Agent> {
  let agents = standIns.get(recording);
  if (agents === undefined) {
    checkRecording(recording, where);
    agents = buildAgents(recording.agents, where);
    standIns.set(recording, agents);
  }
  return agents;
}

function checkRecording(recording: unknown, where: string): asserts recording is Recording {
  if (typeof recording !== 'object' || recording === null) {
    throw new TypeError(`${where}: a recording must be an object`);
  }
  const { format, root, agents, runs } = recording as Record<string, unknown>;
  if (format !== FORMAT) {
    throw new TypeError(
      `${where}: this Steadfast reads recordings of format ${String(FORMAT)}, not ${format === undefined ? 'undefined' : JSON.stringify(format)}`,
    );
  }
  if (typeof root !== 'object' || root === null) throw new TypeError(`${where}: root is missing`);
  if (!Array.isArray(agents)) throw new TypeError(`${where}: agents must be an array`);
  if (!Array.isArray(runs)) throw new TypeError(`${where}: runs must be an array`);
  for (const run of runs as unknown[]) {
    const r = run as Partial<RecordedRun> | null;
    if (
      typeof r !== 'object' ||
      r === null ||
      typeof r.agent !== 'string' ||
      typeof r.runId !== 'string' ||
      !Array.isArray(r.events)
    ) {
      throw new TypeError(`${where}: each run needs an agent, a runId and its events`);
    }
  }
}

/** The stand-ins, built leaves first, since a delegation needs its agent made. */
function buildAgents(specs: readonly AgentSpec[], where: string): ReadonlyMap<string, Agent> {
  const byName = new Map(specs.map((s) => [s.name, s]));
  const built = new Map<string, Agent>();
  const building = new Set<string>();
  const build = (spec: AgentSpec): Agent => {
    const done = built.get(spec.name);
    if (done !== undefined) return done;
    // A live agent can't delegate in a cycle, since its tools are fixed when it's made.
    if (building.has(spec.name)) {
      throw new TypeError(`${where}: agent "${spec.name}" delegates to itself, through its tools`);
    }
    building.add(spec.name);
    const tools = spec.tools.map((t): Tool => {
      if (t.delegatesTo === undefined) {
        return tool({
          name: t.name,
          description: t.description,
          input: t.input,
          idempotent: t.idempotent,
          timeoutMs: t.timeoutMs,
          // A function's answers are journaled, so the stand-in only needs to say it may ask.
          needsApproval: t.needsApproval !== false,
          ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
          run: () => Promise.reject(new Error(`${t.name} is from a recording, and can't run`)),
        });
      }
      const target = byName.get(t.delegatesTo);
      if (target === undefined) {
        throw new TypeError(`${where}: ${t.name} delegates to "${t.delegatesTo}", which it lacks`);
      }
      return delegate(build(target), {
        name: t.name,
        description: t.description,
        needsApproval: t.needsApproval !== false,
        ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
      });
    });
    const made = agent({
      name: spec.name,
      model: refusingModel(spec.model),
      system: spec.system,
      tools,
      budget: spec.budget,
      ...(spec.context === undefined ? {} : { context: contextFor(spec.context) }),
      persistence: { journal: emptyJournal },
      clock: () => 0,
    });
    building.delete(spec.name);
    built.set(spec.name, made);
    return made;
  };
  for (const spec of specs) build(spec);
  return built;
}

/** A recorded `context`, with a stand-in summarizer of the recorded name. */
export function contextFor(
  context: RecordedContext,
  summarizer: (name: string) => Model = refusingModel,
): ContextOptions {
  return {
    compactAt: context.compactAt,
    ...(context.summarizer === undefined ? {} : { summarizer: summarizer(context.summarizer) }),
  };
}

function refusingModel(name: string): Model {
  return {
    name,
    call: () => Promise.reject(new Error(`${name} is from a recording, and can't be called`)),
  };
}

/** A journal that holds nothing and takes nothing. Never appended to: the stand-ins never run. */
const emptyJournal = {
  append: () => Promise.reject(new Error("a recording's agents can't run")),
  read: () => Promise.resolve([]),
  readByTag: () => Promise.resolve([]),
};
