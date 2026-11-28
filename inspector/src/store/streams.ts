// A run's stream id is `run-<agent>-<runId>`, which can't be split on `-` once agents' names
// contain one, as milestone 2's T4 found. So a stream id is matched against the agents the store
// was given, through each agent's own `persistenceId`.

import type { Agent } from '@kylewillett/steadfast';

/** A run, named by its agent and its id. */
export interface RunRef {
  readonly agent: Agent;
  readonly runId: string;
}

/**
 * The run whose stream is `streamId`, or `undefined` when no agent's could be. When more than one
 * agent's could, as `run-log-analyst-x` could be `log`'s run `analyst-x` or `log-analyst`'s run
 * `x`, a run that `known` says exists wins, and otherwise the agent with the longest name.
 */
export function matchStream(
  agents: readonly Agent[],
  streamId: string,
  known: (ref: RunRef) => boolean = () => false,
): RunRef | undefined {
  const candidates: RunRef[] = [];
  for (const agent of [...agents].sort((a, b) => b.name.length - a.name.length)) {
    // The prefix is whatever the agent puts before a run id, read from the agent itself.
    const prefix = agent.persistenceId('');
    if (!streamId.startsWith(prefix)) continue;
    const runId = streamId.slice(prefix.length);
    if (runId !== '' && agent.persistenceId(runId) === streamId) candidates.push({ agent, runId });
  }
  return candidates.find(known) ?? candidates[0];
}
