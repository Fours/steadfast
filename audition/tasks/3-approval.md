I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I have a customer-support agent that looks orders up and refunds them. Large refunds need a person to approve them first, and the person may take hours to decide, so the process will often have restarted in between. Please write `refunds.ts`, exporting:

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

export interface PendingRefund {
  /** The tool call's id. */
  callId: string;
  orderId: string;
  amount: number;
}

/**
 * The refunds that ticket `runId` is waiting for a person to approve. It must work in a process
 * that has just started, with nothing running yet.
 */
export function pendingRefunds(agent: Agent, runId: string): Promise<PendingRefund[]>;

/**
 * Records a person's decision on refund `callId` of ticket `runId`, running the ticket in `system`
 * if it isn't running there already, and resolves with the ticket's report once it finishes.
 */
export function decideRefund(
  system: ActorSystem,
  agent: Agent,
  runId: string,
  decision: { callId: string; approved: boolean; by: string; note?: string },
): Promise<RunReport>;
```

- The agent has two tools: `lookup_order`, which takes `{ orderId: string }` and returns the order, and `issue_refund`, which takes `{ orderId: string; amount: number }` and returns the refund.
- A refund of more than $100 must not be issued until a person approves it. Smaller ones go through at once.
- If the person denies it, the refund is never issued, and the model is told why.

Write Vitest tests in `refunds.test.ts` that ask for a large refund, restart the process, approve it, and show it's issued once, and that a denied one is never issued. Use a scripted model, with no real model calls and no real waiting. Run them with `npx vitest run`, and make sure they pass.
