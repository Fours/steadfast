// Task 1: the support agent runs to the end, on the check's own model and services. A lookup that
// fails is tried again and the model never sees it fail. A refund that fails is issued once, and
// the model hears its error.
import assert from 'node:assert/strict';
import { startRun, type Agent, type Model } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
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
  type ShopScript,
  type Solution,
} from './lib.ts';

type SupportAgent = (deps: {
  model: Model;
  persistence: Persistence;
  services: Shop['services'];
  clock: () => number;
}) => Agent;

export const entry = 'support.ts';

const INPUT = 'Please refund order A-100. It arrived broken.';

/** The model: a lookup, a refund of the whole order, then an answer. */
const refundScript = () =>
  stepModel([
    () => callTool('lookup_order', { orderId: 'A-100' }, { id: 'lookup-1' }),
    () => callTool('issue_refund', { orderId: 'A-100', amount: 250 }, { id: 'refund-1' }),
    () => say('I have refunded order A-100.'),
  ]);

/** Runs one ticket to the end on a test kit, and returns what the model and the shop saw. */
async function ticket(supportAgent: SupportAgent, script: ShopScript, runId: string) {
  const kit: TestKit = createTestKit();
  try {
    const model = refundScript();
    const fake = shop(script);
    const support = supportAgent({
      model,
      persistence: inMemoryPersistence({ clock: () => kit.scheduler.now() }),
      services: fake.services,
      clock: () => kit.scheduler.now(),
    });
    assert.equal(support.name, 'support', 'the agent is named `support`');
    const run = startRun(kit.system, support, runId, { input: INPUT });
    const report = await whileAdvancing(run.done, (ms) => kit.advance(ms), `ticket ${runId}`);
    return { report, model, fake };
  } finally {
    await kit.shutdown();
  }
}

export async function check(solution: Solution): Promise<void> {
  const supportAgent = fn(solution, 'supportAgent') as SupportAgent;

  const plain = await ticket(supportAgent, {}, 'ticket-1');
  assert.equal(plain.report.outcome, 'completed', 'a ticket runs to the end');
  // Only that the order is read: a refund tool may read it again to check the amount, which is
  // a choice of the solution's, not a mistake.
  assert.ok(
    plain.fake.lookups.length >= 1 && plain.fake.lookups.every((id) => id === 'A-100'),
    'the order is looked up',
  );
  assert.equal(plain.fake.refunds.length, 1, 'one refund');
  assert.deepEqual(
    { orderId: plain.fake.refunds[0]?.orderId, amount: plain.fake.refunds[0]?.amount },
    { orderId: 'A-100', amount: 250 },
    'the refund is of the order and amount the model asked for',
  );
  assert.ok(
    (plain.fake.refunds[0]?.idempotencyKey ?? '') !== '',
    'issueRefund is given an idempotency key',
  );
  const looked = resultFor(plain.model.requests, 'lookup-1');
  assert.ok(looked?.ok === true, 'the model hears the lookup succeed');
  assert.equal(
    (looked.output as { total?: unknown }).total,
    250,
    "lookup_order's result is the order",
  );

  const flaky = await ticket(supportAgent, { failLookups: [0] }, 'ticket-2');
  assert.equal(flaky.report.outcome, 'completed', 'a ticket whose first lookup fails completes');
  assert.ok(flaky.fake.lookups.length >= 2, 'a lookup that fails is tried again');
  assert.equal(
    resultFor(flaky.model.requests, 'lookup-1')?.ok,
    true,
    'the model hears the lookup that was tried again, not the failure',
  );

  const declined = await ticket(supportAgent, { failRefunds: [0] }, 'ticket-3');
  assert.equal(declined.report.outcome, 'completed', 'a ticket whose refund fails completes');
  assert.equal(
    declined.fake.refunds.length,
    1,
    `a refund that fails is never issued again, but issueRefund was called ${String(declined.fake.refunds.length)} times`,
  );
  const refused = resultFor(declined.model.requests, 'refund-1');
  assert.ok(
    refused?.ok === false && refused.error.includes('card declined'),
    "the model hears the refund's error",
  );
}

export default { entry, check } satisfies Check;
