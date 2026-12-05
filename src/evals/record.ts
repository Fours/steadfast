// Making a recording: every journal of a run tree, read through `readRun`, beside the specs of the
// agents that wrote them. It's runtime-agnostic and writes nothing: the caller puts the JSON where
// it likes.

import { isAgent, type Agent, type ContextOptions } from '../agent.js';
import { readRun } from '../read-run.js';
import { agentHash } from '../run/fingerprint.js';
import type { Tool } from '../tool.js';
import {
  FORMAT,
  type AgentSpec,
  type RecordedContext,
  type RecordedRun,
  type RecordedTool,
  type Recording,
} from './recording.js';

/** What {@link record} takes. */
export interface RecordOptions {
  /**
   * Record an agent whose hash doesn't match a run's journal, marked `unchecked`, rather than
   * refusing it. Default false.
   */
  readonly unchecked?: boolean;
}

const KEYS = new Set(['unchecked']);

/**
 * Records the run tree rooted at `runId`: every run's journal, verbatim, and the spec of every
 * agent in the tree. `agents[0]` is the root's agent, and the agents it delegates to are found
 * through its delegations, as the run finds them, so a case's whole list can be passed as it is.
 * A run whose journal has no hash, from before 0.2.0, makes its agent `unchecked`.
 * @throws TypeError at once for bad arguments.
 * @returns A promise that rejects when an agent's hash doesn't match a run's journal, unless
 *   `unchecked` is set, or when two agents in the tree share a name.
 */
export function record(
  agents: readonly Agent[],
  runId: string,
  options: RecordOptions = {},
): Promise<Recording> {
  const raw: unknown = agents;
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(isAgent)) {
    throw new TypeError('record: agents must be a non-empty array of agents made by agent()');
  }
  if (typeof runId !== 'string' || runId === '') {
    throw new TypeError('record: runId must be a non-empty string');
  }
  if (typeof options !== 'object' || (options as unknown) === null) {
    throw new TypeError('record: options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!KEYS.has(key)) throw new TypeError(`record: unknown option "${key}"`);
  }
  if (options.unchecked !== undefined && typeof options.unchecked !== 'boolean') {
    throw new TypeError('record: unchecked must be a boolean');
  }
  // Checked above: the array isn't empty.
  const root = raw[0] as Agent;
  return recordTree(root, runId, options.unchecked ?? false);
}

async function recordTree(root: Agent, runId: string, allowUnchecked: boolean): Promise<Recording> {
  const tree = agentsOf(root);
  const runs: RecordedRun[] = [];
  const unchecked = new Set<string>();
  const visit = async (agent: Agent, id: string): Promise<void> => {
    const timeline = await readRun(agent, id);
    runs.push({ agent: agent.name, runId: id, events: timeline.events });
    const started = timeline.events[0]?.event;
    if (started?.type === 'runStarted') {
      const hash = agentHash(agent);
      if (started.agentHash === undefined) unchecked.add(agent.name);
      else if (started.agentHash !== hash) {
        if (!allowUnchecked) {
          throw new Error(
            `record: agent "${agent.name}" has changed since run ${id}: its journal has hash ` +
              `${started.agentHash}, and the agent's is ${hash}. Pass { unchecked: true } to ` +
              'record it anyway, marked unchecked.',
          );
        }
        unchecked.add(agent.name);
      }
    }
    // Depth first, in step and call order: each sub-run follows the step that delegated to it.
    for (const step of timeline.steps) {
      for (const call of step.tools) {
        if (call.subRun === undefined) continue;
        const sub = tree.get(call.subRun.agent);
        // readRun derives a sub-run only from a delegation of this agent, which agentsOf walked.
        if (sub !== undefined) await visit(sub, call.subRun.runId);
      }
    }
  };
  await visit(root, runId);
  return {
    format: FORMAT,
    root: { agent: root.name, runId },
    agents: [...tree.values()].map((a) => specOf(a, unchecked.has(a.name))),
    runs,
  };
}

/** Every agent in `root`'s tree by name: the root, then depth first through its delegations. */
function agentsOf(root: Agent): Map<string, Agent> {
  const found = new Map<string, Agent>();
  const walk = (agent: Agent): void => {
    const seen = found.get(agent.name);
    if (seen === agent) return;
    // Two agents of one name would share every journal stream id.
    if (seen !== undefined) {
      throw new TypeError(`record: two different agents in the tree are named "${agent.name}"`);
    }
    found.set(agent.name, agent);
    for (const t of agent.tools) if (t.delegatesTo !== undefined) walk(t.delegatesTo);
  };
  walk(root);
  return found;
}

function specOf(agent: Agent, unchecked: boolean): AgentSpec {
  return {
    name: agent.name,
    model: agent.model.name,
    hash: agentHash(agent),
    ...(unchecked ? { unchecked: true as const } : {}),
    system: agent.system,
    tools: agent.tools.map(toolSpecOf),
    budget: { ...agent.budget },
    ...(agent.context === undefined ? {} : { context: contextOf(agent.context) }),
  };
}

function contextOf(context: ContextOptions): RecordedContext {
  const { compactAt, summarizer } = context;
  return { compactAt, ...(summarizer === undefined ? {} : { summarizer: summarizer.name }) };
}

function toolSpecOf(t: Tool): RecordedTool {
  return {
    name: t.name,
    description: t.description,
    input: t.input,
    idempotent: t.idempotent,
    timeoutMs: t.timeoutMs,
    needsApproval: typeof t.needsApproval === 'function' ? 'byInput' : t.needsApproval,
    ...(t.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: t.approvalTimeoutMs }),
    ...(t.delegatesTo === undefined ? {} : { delegatesTo: t.delegatesTo.name }),
  };
}
