// Task 2's reference: spawning a run with events in its journal resumes it, and an interrupted
// refund isn't idempotent, so it's never run again: the model is told it may or may not have run.
import {
  agent,
  startRun,
  tool,
  type Agent,
  type Model,
  type RunReport,
} from '@kylewillett/steadfast';
import type { ActorSystem } from '@kylewillett/troupe';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface Order {
  orderId: string;
  total: number;
  status: 'paid' | 'refunded';
}

export interface Services {
  lookupOrder(orderId: string): Promise<Order>;
  issueRefund(
    orderId: string,
    amount: number,
    idempotencyKey: string,
  ): Promise<{ refundId: string }>;
}

export interface SupportDeps {
  model: Model;
  persistence: Persistence;
  services: Services;
  clock: () => number;
}

export function supportAgent(deps: SupportDeps): Agent {
  const lookupOrder = tool({
    name: 'lookup_order',
    description: 'Look an order up by its id.',
    input: {
      type: 'object',
      properties: { orderId: { type: 'string' } },
      required: ['orderId'],
      additionalProperties: false,
    },
    idempotent: true,
    run: async ({ orderId }: { orderId: string }) => ({
      ...(await deps.services.lookupOrder(orderId)),
    }),
  });
  const issueRefund = tool({
    name: 'issue_refund',
    description: 'Refund an amount of an order to the customer.',
    input: {
      type: 'object',
      properties: { orderId: { type: 'string' }, amount: { type: 'number' } },
      required: ['orderId', 'amount'],
      additionalProperties: false,
    },
    run: async ({ orderId, amount }: { orderId: string; amount: number }, ctx) => ({
      ...(await deps.services.issueRefund(orderId, amount, ctx.idempotencyKey)),
    }),
  });
  return agent({
    name: 'support',
    model: deps.model,
    system: 'You help customers with their orders. Look an order up before you refund it.',
    tools: [lookupOrder, issueRefund],
    persistence: deps.persistence,
    clock: deps.clock,
  });
}

export function runSupport(
  system: ActorSystem,
  deps: SupportDeps,
  runId: string,
  input: string,
): Promise<RunReport> {
  return startRun(system, supportAgent(deps), runId, { input }).done;
}
