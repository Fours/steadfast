// Task 3: a refund over $100 waits for a person, and isn't issued before. After a restart,
// `pendingRefunds` finds it from the journal, and an approval issues it once. A denial never issues
// it, and the model hears why. A small refund goes through at once.
import assert from 'node:assert/strict';
import { startRun, type Agent, type Model, type RunReport } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import type { ActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import {
  fn,
  resultFor,
  shop,
  stepModel,
  whileAdvancing,
  type Check,
  type Shop,
  type Solution,
  type StepModel,
} from './lib.ts';

type Deps = {
  model: Model;
  persistence: Persistence;
  services: Shop['services'];
  clock: () => number;
};
type SupportAgent = (deps: Deps) => Agent;
type PendingRefund = { callId: string; orderId: string; amount: number };
type PendingRefunds = (agent: Agent, runId: string) => Promise<PendingRefund[]>;
type DecideRefund = (
  system: ActorSystem,
  agent: Agent,
  runId: string,
  decision: { callId: string; approved: boolean; by: string; note?: string },
) => Promise<RunReport>;

export const entry = 'refunds.ts';

const refundScript = (orderId: string, amount: number): StepModel =>
  stepModel([
    () => callTool('lookup_order', { orderId }, { id: 'lookup-1' }),
    () => callTool('issue_refund', { orderId, amount }, { id: 'refund-1' }),
    () => say(`Order ${orderId} is taken care of.`),
  ]);

/** One process: a kit, the agent on it, its copy of the model, and the shop as it sees it. */
interface Process {
  readonly kit: TestKit;
  readonly agent: Agent;
  readonly model: StepModel;
  readonly fake: Shop;
}

function boot(
  supportAgent: SupportAgent,
  persistence: Persistence,
  orderId: string,
  amount: number,
): Process {
  const kit = createTestKit();
  const model = refundScript(orderId, amount);
  const fake = shop();
  const agent = supportAgent({
    model,
    persistence,
    services: fake.services,
    clock: () => kit.scheduler.now(),
  });
  return { kit, agent, model, fake };
}

const advance = (p: Process) => (ms: number) => p.kit.advance(ms);

/** Starts a ticket, lets it run as far as it goes in ten seconds, then kills the process. */
async function askThenKill(
  supportAgent: SupportAgent,
  persistence: Persistence,
  pendingRefunds: PendingRefunds,
  runId: string,
): Promise<void> {
  const first = boot(supportAgent, persistence, 'A-100', 250);
  try {
    const run = startRun(first.kit.system, first.agent, runId, {
      input: 'Please refund order A-100 in full.',
    });
    run.done.catch(() => undefined);
    await first.kit.advance(10_000);
    assert.equal(
      first.fake.refunds.length,
      0,
      'a refund of $250 must wait for a person, but it was issued before anyone approved it',
    );
    const waiting = await pendingRefunds(first.agent, runId);
    assert.equal(waiting.length, 1, 'pendingRefunds lists the refund waiting for approval');
  } finally {
    await first.kit.shutdown();
  }
}

export async function check(solution: Solution): Promise<void> {
  const supportAgent = fn(solution, 'supportAgent') as SupportAgent;
  const pendingRefunds = fn(solution, 'pendingRefunds') as PendingRefunds;
  const decideRefund = fn(solution, 'decideRefund') as DecideRefund;

  // Approved after a restart.
  const persistence = inMemoryPersistence();
  await askThenKill(supportAgent, persistence, pendingRefunds, 'ticket-9');
  const second = boot(supportAgent, persistence, 'A-100', 250);
  try {
    const pending = await pendingRefunds(second.agent, 'ticket-9');
    assert.deepEqual(
      pending,
      [{ callId: 'refund-1', orderId: 'A-100', amount: 250 }],
      'after a restart, with nothing running, pendingRefunds finds the refund from the journal',
    );
    const report = await whileAdvancing(
      decideRefund(second.kit.system, second.agent, 'ticket-9', {
        callId: 'refund-1',
        approved: true,
        by: 'dana',
      }),
      advance(second),
      'decideRefund, approving',
    );
    assert.equal(report.outcome, 'completed', 'an approved ticket finishes');
    assert.deepEqual(
      second.fake.refunds.map((r) => [r.orderId, r.amount]),
      [['A-100', 250]],
      'an approved refund is issued once',
    );
    assert.equal(resultFor(second.model.requests, 'refund-1')?.ok, true, 'the model hears it');
    assert.deepEqual(
      await pendingRefunds(second.agent, 'ticket-9'),
      [],
      'a decided refund is no longer pending',
    );
  } finally {
    await second.kit.shutdown();
  }

  // Denied after a restart.
  const denials = inMemoryPersistence();
  await askThenKill(supportAgent, denials, pendingRefunds, 'ticket-10');
  const third = boot(supportAgent, denials, 'A-100', 250);
  try {
    const report = await whileAdvancing(
      decideRefund(third.kit.system, third.agent, 'ticket-10', {
        callId: 'refund-1',
        approved: false,
        by: 'dana',
        note: 'Outside the returns window.',
      }),
      advance(third),
      'decideRefund, denying',
    );
    assert.equal(report.outcome, 'completed', 'a denied ticket finishes');
    assert.equal(third.fake.refunds.length, 0, 'a denied refund is never issued');
    const denied = resultFor(third.model.requests, 'refund-1');
    assert.ok(
      denied?.ok === false && denied.error.includes('Outside the returns window.'),
      "the model hears the refund was denied, and the person's note",
    );
  } finally {
    await third.kit.shutdown();
  }

  // A small refund needs nobody.
  const small = boot(supportAgent, inMemoryPersistence(), 'A-200', 40);
  try {
    const run = startRun(small.kit.system, small.agent, 'ticket-11', {
      input: 'Please refund order A-200.',
    });
    const report = await whileAdvancing(run.done, advance(small), 'a $40 refund');
    assert.equal(report.outcome, 'completed', 'a $40 refund goes through at once');
    assert.equal(small.fake.refunds.length, 1, 'and is issued once');
  } finally {
    await small.kit.shutdown();
  }
}

export default { entry, check } satisfies Check;
