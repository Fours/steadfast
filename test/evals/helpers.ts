// Shared setup for the recordings' tests: incident 4211 on the testkit, a two-level tree with an
// approval and a rate-limited model call, run to its end on in-memory persistence.

import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import type { TestKit } from '@kylewillett/troupe/testkit';
import {
  incidentAgents,
  INPUT,
  type IncidentAgents,
} from '../../examples/incident-triage/incident/agents.ts';
import { scriptedModels } from '../../examples/incident-triage/incident/script.ts';
import { incidentTools } from '../../examples/incident-triage/incident/tools.ts';
import { startRun, type RunReport } from '../../src/index.ts';

export const RUN_ID = 'incident-4211';
/** The log analyst's run: step 2's first call, as the run derives it. */
export const ANALYST_RUN = `${RUN_ID}/2.0`;
/** How long the page waits for its approval, in virtual ms. */
export const APPROVAL_WAIT_MS = 90_000;

export interface Incident extends IncidentAgents {
  readonly persistence: Persistence;
  readonly report: RunReport | undefined;
}

/** The incident's tree on `kit`, with its page approved by `tester` after a wait. */
export async function incident(kit: TestKit, approved = true): Promise<Incident> {
  const clock = () => kit.scheduler.now();
  const persistence = inMemoryPersistence({ clock });
  const agents = incidentAgents({
    models: scriptedModels({ triage: 0, analyst: 0 }),
    tools: incidentTools({ onPage: () => undefined }),
    persistence,
    clock,
  });
  const handle = startRun(kit.system, agents.triage, RUN_ID, {
    input: INPUT,
    onProgress: (p) => {
      if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
        const { runId, callId } = p.event;
        kit.scheduler.setTimer(() => {
          void handle.decide({ runId, callId, approved, by: 'tester', note: 'Looks right.' });
        }, APPROVAL_WAIT_MS);
      }
    },
  });
  let report: RunReport | undefined;
  void handle.done.then((r) => (report = r));
  await kit.settle();
  // Past the rate limit's retry-after and the approval's wait.
  await kit.advance(APPROVAL_WAIT_MS + 10_000);
  return { ...agents, persistence, report };
}
