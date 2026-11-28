// `--show`: a run and every sub-run under it, step by step, from their journals, with no model
// calls.

import {
  readRun,
  type Agent,
  type TimelineAttempt,
  type TimelineToolCall,
} from '@kylewillett/steadfast';
import { result, short, tokens } from './incident/narrate.ts';

function attempts(list: readonly TimelineAttempt[], indent: string): string[] {
  return list.map((a) => `${indent}#${String(a.seq)} attempt failed: ${a.error.message}`);
}

function approvalLine(call: TimelineToolCall): string | undefined {
  const { approval } = call;
  if (approval === undefined) return undefined;
  const asked = `#${String(approval.requestedSeq)} asked for approval`;
  const { decision } = approval;
  if (decision === undefined) return `${asked}, still waiting`;
  if (decision.timedOut === true)
    return `${asked}; #${String(decision.seq)} nobody decided in time`;
  const verdict = decision.approved ? 'approved' : 'denied';
  return `${asked}; #${String(decision.seq)} ${verdict} by ${decision.by}`;
}

/**
 * A run and every sub-run under it, step by step, from their journals. Each sub-run is read with
 * the agent its delegation tool names, and printed under the call that started it.
 */
export async function printTree(agent: Agent, runId: string, indent = ''): Promise<void> {
  const timeline = await readRun(agent, runId);
  const log = (line: string) => {
    console.log(line === '' ? '' : indent + line);
  };
  const { state, events, steps } = timeline;
  if (events.length === 0) {
    log(`${runId} has no events. Run the example first.`);
    return;
  }
  const first = events[0]?.event;
  log(`${runId}: ${String(events.length)} events`);
  if (first?.type === 'runStarted') {
    log(`#1 started by ${first.agent} on ${first.model}: ${short(JSON.stringify(first.input))}`);
  }
  for (const s of steps) {
    log('');
    log(`step ${String(s.step)}`);
    for (const line of attempts(s.attempts, '  ')) log(line);
    if (s.response !== undefined) {
      const { response } = s;
      log(
        `  #${String(s.responseSeq)} ${response.model} said (${response.stop}, ${tokens(response.usage)}):`,
      );
      if (response.text !== '') log(`    ${short(response.text)}`);
    }
    for (const call of s.tools) {
      log(`  ${call.name} ${short(call.input)}`);
      const approval = approvalLine(call);
      if (approval !== undefined) log(`    ${approval}`);
      for (const line of attempts(call.attempts, '    ')) log(line);
      if (call.subRun !== undefined) {
        const sub = agent.tools.find((t) => t.name === call.name)?.delegatesTo;
        if (sub !== undefined) {
          console.log('');
          await printTree(sub, call.subRun.runId, `${indent}    `);
          console.log('');
        }
      }
      log(
        call.result === undefined
          ? '    no result'
          : `    #${String(call.resultSeq)} ${result(call.result)}`,
      );
    }
  }
  log('');
  if (state.phase === 'finished') {
    log(
      `finished: ${String(state.outcome)} after ${String(state.step)} steps, ${tokens(state.usage)}`,
    );
  } else {
    log(`not finished: waiting on ${state.pending.kind} at step ${String(state.step)}`);
  }
}
