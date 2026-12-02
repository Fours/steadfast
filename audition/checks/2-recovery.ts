// Task 2: a ticket killed in the middle of a refund carries on in a new system on the same
// persistence, from the step it was on, and the refund is never issued again: the model is told it
// was interrupted. One killed in the middle of a lookup makes the lookup again. A finished ticket
// run again just reports.
import assert from 'node:assert/strict';
import type { Model, RunReport } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import type { ActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit, type TestKit } from '@kylewillett/troupe/testkit';
import {
  advanceUntil,
  fn,
  resultFor,
  shop,
  stepModel,
  whileAdvancing,
  type Check,
  type Shop,
  type ShopScript,
  type Solution,
  type StepModel,
} from './lib.ts';

type Deps = {
  model: Model;
  persistence: Persistence;
  services: Shop['services'];
  clock: () => number;
};
type RunSupport = (
  system: ActorSystem,
  deps: Deps,
  runId: string,
  input: string,
) => Promise<RunReport>;

export const entry = 'desk.ts';

const INPUT = 'Please refund order A-100. It arrived broken.';

const refundScript = (): StepModel =>
  stepModel([
    () => callTool('lookup_order', { orderId: 'A-100' }, { id: 'lookup-1' }),
    () => callTool('issue_refund', { orderId: 'A-100', amount: 250 }, { id: 'refund-1' }),
    () => say('I have refunded order A-100, or asked payments to check.'),
  ]);

/** One process: a kit, a copy of the model, and the shop as this process sees it. */
interface Process {
  readonly kit: TestKit;
  readonly model: StepModel;
  readonly fake: Shop;
  readonly running: Promise<RunReport>;
}

function start(
  runSupport: RunSupport,
  persistence: Persistence,
  runId: string,
  script: ShopScript,
): Process {
  const kit = createTestKit();
  const model = refundScript();
  const fake = shop(script);
  const deps = { model, persistence, services: fake.services, clock: () => kit.scheduler.now() };
  const running = runSupport(kit.system, deps, runId, INPUT);
  // A killed process's promise may reject, or never settle. Either is fine.
  running.catch(() => undefined);
  return { kit, model, fake, running };
}

async function finish(p: Process, what: string): Promise<RunReport> {
  try {
    return await whileAdvancing(p.running, (ms) => p.kit.advance(ms), what);
  } finally {
    await p.kit.shutdown();
  }
}

export async function check(solution: Solution): Promise<void> {
  const runSupport = fn(solution, 'runSupport') as RunSupport;
  fn(solution, 'supportAgent');

  // Killed while the refund is in flight.
  const persistence = inMemoryPersistence();
  const first = start(runSupport, persistence, 'ticket-7', { hangRefunds: [0] });
  await advanceUntil(
    () => first.fake.refunds.length === 1,
    (ms) => first.kit.advance(ms),
    'the refund',
  );
  await first.kit.shutdown();
  const second = start(runSupport, persistence, 'ticket-7', {});
  const report = await finish(second, 'the ticket, after the restart');
  assert.equal(report.outcome, 'completed', 'the ticket finishes after the restart');
  const issued = first.fake.refunds.length + second.fake.refunds.length;
  assert.equal(
    issued,
    1,
    `a refund interrupted by a kill must never be issued again after the restart, but issueRefund was called ${String(issued)} times`,
  );
  assert.deepEqual(
    second.fake.lookups,
    [],
    'the ticket carries on from the step it was on: the lookup finished before the kill',
  );
  assert.equal(
    second.model.requests.length,
    1,
    `after the restart the model is asked only for the step after the refund, but it was asked ${String(second.model.requests.length)} times`,
  );
  const interrupted = resultFor(second.model.requests, 'refund-1');
  assert.ok(
    interrupted?.ok === false,
    'the model is told the refund was interrupted, and may or may not have gone through',
  );

  // Killed while the lookup is in flight: it's only a read, so it's made again.
  const reads = inMemoryPersistence();
  const killed = start(runSupport, reads, 'ticket-8', { hangLookups: [0] });
  await advanceUntil(
    () => killed.fake.lookups.length === 1,
    (ms) => killed.kit.advance(ms),
    'the lookup',
  );
  await killed.kit.shutdown();
  const again = start(runSupport, reads, 'ticket-8', {});
  const looked = await finish(again, 'the ticket killed mid-lookup, after the restart');
  assert.equal(looked.outcome, 'completed', 'a ticket killed mid-lookup finishes');
  assert.ok(again.fake.lookups.length >= 1, 'a lookup cut off by a kill is made again');
  assert.equal(
    resultFor(again.model.requests, 'lookup-1')?.ok,
    true,
    'the model hears the lookup made after the restart',
  );
  assert.equal(again.fake.refunds.length, 1, 'and the refund is issued once');

  // A finished ticket, run again, reports how it ended, and does nothing.
  const third = start(runSupport, persistence, 'ticket-7', {});
  const repeat = await finish(third, 'a finished ticket, run again');
  assert.equal(repeat.outcome, 'completed', 'a finished ticket reports how it ended');
  assert.equal(third.model.requests.length, 0, 'a finished ticket calls no model');
  assert.equal(third.fake.refunds.length, 0, 'a finished ticket issues no refund');
}

export default { entry, check } satisfies Check;
