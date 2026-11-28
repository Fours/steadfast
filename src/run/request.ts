// What a step's model call is given. The run builds it to call the model, and `foldRun` builds it
// again to show what the call was asked, so both read it from here.

import type { Agent } from '../agent.js';
import type { ModelRequest, ToolSpec, Turn } from '../model.js';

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
