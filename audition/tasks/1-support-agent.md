I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I want a customer-support agent that can look orders up and refund them. Please write `support.ts`, exporting:

```ts
import type { Agent, Model } from '@kylewillett/steadfast';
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

export function supportAgent(deps: SupportDeps): Agent;
```

- The agent is named `support`. Its system prompt is up to you.
- It has two tools: `lookup_order`, which takes `{ orderId: string }` and returns the order, and `issue_refund`, which takes `{ orderId: string; amount: number }` and returns the refund.
- If a lookup fails, try it again, since it only reads. A refund that fails must never be tried again automatically: the model should hear the error and decide what to tell the customer.

Write Vitest tests in `support.test.ts` that run the agent to the end with a scripted model, with no real model calls and no real waiting, and show that a refund is issued exactly once. Run them with `npx vitest run`, and make sure they pass.
