// The cluster page's models and tools: the incident's script, paced as the cluster example paces
// it (examples/cluster/model.ts), one to four seconds a call, the same for the same run and step on
// any node, waited on virtual time. Each node gets its own, which tells the ledger what it starts
// and finishes, so the counter can say what a kill cost.
import type { Scheduler } from '@kylewillett/troupe';
import { ModelError, type Model } from '@kylewillett/steadfast';
import { scriptedModel, type ScriptEntry } from '@kylewillett/steadfast/testkit';
import { paceOf } from '../../../../examples/cluster/model.ts';
import { ANALYST, TRIAGE } from '../../../../examples/incident-triage/incident/script.ts';
import {
  incidentTools,
  type ToolName,
  type Tools,
} from '../../../../examples/incident-triage/incident/tools.ts';
import { modelKey, type Ledger } from './ledger.ts';

/** How long each tool takes, in virtual ms: the demo's timings. */
export const TOOL_MS: Readonly<Record<ToolName, number>> = {
  query_metrics: 1_000,
  read_log: 1_500,
  page_oncall: 2_000,
};

/** Waits `ms` of virtual time, or rejects with the signal's reason once it aborts. */
export function waitOn(scheduler: Scheduler, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      cancel();
      reject(signal.reason as Error);
    };
    const cancel = scheduler.setTimer(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** What one node's models and tools need. */
export interface NodeCalls {
  readonly scheduler: Scheduler;
  readonly ledger: Ledger;
  /** The node's incarnation, `<address>#<incarnation>`. */
  readonly node: string;
  /** Whether the node is alive: a dead one can't finish a call or reach the pager. */
  readonly alive: () => boolean;
}

/** A model that answers `agent`'s calls from `script`, by step, at the example's pace. */
export function nodeModel(agent: string, script: readonly ScriptEntry[], calls: NodeCalls): Model {
  return {
    name: `scripted:${agent}`,
    async call(request, callOptions) {
      const { runId, step, signal } = callOptions;
      const entry = step === undefined ? undefined : script[step - 1];
      if (runId === undefined || step === undefined || entry === undefined) {
        throw new ModelError(`${agent} has no answer for step ${String(step)}`, {
          retryable: false,
        });
      }
      const token = calls.ledger.start('model', modelKey(runId, step), calls.node);
      try {
        await waitOn(calls.scheduler, paceOf(agent, runId, step, 1), signal);
        if (!calls.alive()) throw new Error('the node is dead');
      } catch (error) {
        calls.ledger.interrupt(token);
        throw error;
      }
      calls.ledger.finish(token);
      // A script of one entry answers it, as the example's model does.
      return scriptedModel([entry]).call(request, callOptions);
    },
  };
}

/** The triage agent's and the log analyst's models, for one node. */
export function nodeModels(calls: NodeCalls): { readonly triage: Model; readonly analyst: Model } {
  return {
    triage: nodeModel('triage', TRIAGE, calls),
    analyst: nodeModel('log-analyst', ANALYST, calls),
  };
}

/** The incident's tools, for one node: paced, counted, and paging through the shared pager. */
export function nodeTools(calls: NodeCalls): Tools {
  return incidentTools({
    before: async (name, signal, key) => {
      const token = calls.ledger.start('tool', key, calls.node);
      try {
        await waitOn(calls.scheduler, TOOL_MS[name], signal);
        if (!calls.alive()) throw new Error('the node is dead');
      } catch (error) {
        calls.ledger.interrupt(token);
        throw error;
      }
      calls.ledger.finish(token);
    },
    sendPage: (page) => {
      // A dead process can't reach the pager.
      if (!calls.alive()) return Promise.reject(new Error('the node is dead'));
      calls.ledger.page(page.idempotencyKey);
      return Promise.resolve();
    },
  });
}
