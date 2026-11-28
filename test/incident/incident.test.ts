// The incident that the example and the demo share, on Troupe's testkit: its tree completes when
// the page is approved, the model is told when it's denied, and the narration tells every event.

import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { incidentAgents, INPUT } from '../../examples/incident-triage/incident/agents.ts';
import { narrator, type NarrationLine } from '../../examples/incident-triage/incident/narrate.ts';
import { ANALYST, TRIAGE } from '../../examples/incident-triage/incident/script.ts';
import { incidentTools } from '../../examples/incident-triage/incident/tools.ts';
import { startRun, type RunProgress, type RunReport, type Turn } from '../../src/index.ts';
import { scriptedModel } from '../../src/testkit/index.ts';

const RUN_ID = 'incident-4211';
const kits: TestKit[] = [];

afterEach(async () => {
  for (const kit of kits.splice(0)) await kit.shutdown();
});

/** The incident on the testkit, deciding its page with `approved`. */
async function incident(approved: boolean) {
  const kit = createTestKit();
  kits.push(kit);
  const models = { triage: scriptedModel(TRIAGE), analyst: scriptedModel(ANALYST) };
  const pages: string[] = [];
  const { triage } = incidentAgents({
    models,
    tools: incidentTools({ onPage: (team) => pages.push(team) }),
    persistence: inMemoryPersistence({ clock: () => kit.scheduler.now() }),
    clock: () => kit.scheduler.now(),
  });
  const progress: RunProgress[] = [];
  const handle = startRun(kit.system, triage, RUN_ID, {
    input: INPUT,
    onProgress: (p) => {
      progress.push(p);
      if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
        const { runId, callId } = p.event;
        void handle.decide({ runId, callId, approved, by: 'tester' });
      }
    },
  });
  let report: RunReport | undefined;
  void handle.done.then((r) => (report = r));
  await kit.settle();
  return { report, pages, models, progress };
}

describe('incident 4211', () => {
  it('completes when the page is approved, having paged payments once', async () => {
    const { report, pages, models } = await incident(true);
    expect(report?.outcome).toBe('completed');
    expect(report?.text).toMatch(/Payments on-call is paged\. Next: roll back v2\.14\.0\.$/);
    expect(pages).toEqual(['payments']);
    expect(models.triage.requests).toHaveLength(5);
    expect(models.analyst.requests).toHaveLength(3);
  });

  it('tells the model when the page is denied, and sends no page', async () => {
    const { report, pages, models } = await incident(false);
    expect(pages).toEqual([]);
    expect(report?.outcome).toBe('completed');
    expect(report?.text).toMatch(/I didn't page payments, because the page was denied/);
    const last: Turn | undefined = models.triage.requests[4]?.transcript.at(-1);
    expect(last).toMatchObject({
      role: 'toolResults',
      results: [{ result: { ok: false, error: 'A person denied this call. tester: (no note)' } }],
    });
  });

  it('narrates every event once, in words and as the example prints it', async () => {
    const { progress } = await incident(true);
    const told = narrator();
    const lines = progress
      .flatMap((p) => told.narrate(p))
      .filter((n): n is NarrationLine => n.kind === 'line');
    const journaled = progress.filter((p) => p.type === 'journaled');
    expect(lines).toHaveLength(journaled.length);
    for (const line of lines) expect(line.words).not.toBe('');
    expect(lines.map((l) => l.words)).toContain(
      "The triage agent waits for a person to approve the page to payments' on-call.",
    );
    expect(lines.map((l) => l.words)).toContain(
      "Approved by tester: the page to payments' on-call.",
    );
    expect(lines.map((l) => l.words)).toContain("The log analyst is reading payments' log.");
    // Every step of the tree finishes once: five of the triage agent's, three of the analyst's.
    expect(lines.flatMap((l) => (l.stepsFinished === undefined ? [] : [l.stepsFinished]))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });
});
