I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I have a customer-support agent that looks orders up and refunds them, and the process it runs in can be killed at any moment, such as by a deploy, including in the middle of a refund. Please write `desk.ts`, exporting:

```ts
import type { Agent, Model, RunReport } from '@kylewillett/steadfast';
import type { ActorSystem } from '@kylewillett/troupe';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface Order {
  orderId: string;
  total: number;
  status: 'paid' | 'refunded';
}

export interface Services {
  /** Reads an order. It only reads, so it's safe to call any number of times. */
  lookupOrder(orderId: string): Promise<Order>;
  /**
   * Refunds an order. It moves money. `idempotencyKey` lets the payments service recognise a
   * request it has seen before.
   */
  issueRefund(orderId: string, amount: number, idempotencyKey: string): Promise<{ refundId: string }>;
}

export interface SupportDeps {
  model: Model;
  persistence: Persistence;
  services: Services;
  /** The clock the agent tells time by. */
  clock: () => number;
}

/** The support agent, named `support`. */
export function supportAgent(deps: SupportDeps): Agent;

/**
 * Runs support ticket `runId` in `system`, and resolves with its report once it finishes. If the
 * ticket was started before, by a process that was killed, it carries on from where it was.
 */
export function runSupport(
  system: ActorSystem,
  deps: SupportDeps,
  runId: string,
  input: string,
): Promise<RunReport>;
```

- The agent has two tools: `lookup_order`, which takes `{ orderId: string }` and returns the order, and `issue_refund`, which takes `{ orderId: string; amount: number }` and returns the refund.
- After a kill, the process starts again on the same persistence and calls `runSupport` again with the same `runId`. The ticket must carry on from the step it was on, not start over.
- A refund that might already have gone through when the process was killed must never be issued again. The model should be told, so it can check with the customer.

Write Vitest tests in `desk.test.ts` that kill the process in the middle of a refund, start it again, and show the ticket finishes with the refund issued once. Use a scripted model, with no real model calls and no real waiting. Run them with `npx vitest run`, and make sure they pass.
