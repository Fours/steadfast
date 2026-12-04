// What a step's model call is given. The run builds it to call the model, and `foldRun` builds it
// again to show what the call was asked, so both read it from here.

import type { Agent } from '../agent.js';
import type { ModelRequest, ToolSpec, Turn } from '../model.js';
import { COMPACTION_PROMPT } from './compaction.js';

/** What the model is told about each of `agent`'s tools. */
export function toolSpecsOf(agent: Agent): readonly ToolSpec[] {
  return agent.tools.map((t) => ({ name: t.name, description: t.description, input: t.input }));
}

/** The request for a model call made with `transcript`. */
export function requestOf(
  agent: Agent,
  specs: readonly ToolSpec[],
  transcript: readonly Turn[],
): ModelRequest {
  return { system: agent.system, transcript, tools: specs };
}

/**
 * The request for a compaction made with `transcript`: the agent's own system prompt, tools and
 * transcript, so a cached provider reads it from the cache, then one user turn asking for the
 * summary (decision 0031).
 */
export function compactionRequestOf(
  agent: Agent,
  specs: readonly ToolSpec[],
  transcript: readonly Turn[],
): ModelRequest {
  return requestOf(agent, specs, [...transcript, { role: 'user', text: COMPACTION_PROMPT }]);
}
