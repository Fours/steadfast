// Task 3's reference: a refund over $100 needs approval, so its request is journaled and waits
// across restarts. What's pending is read from the journal, and a decision is a message to the
// run, spawned again with the input its journal holds.
import {
  agent,
  readRun,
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
  const issueRefund = tool<{ orderId: string; amount: number }, { refundId: string }>({
    name: 'issue_refund',
    description: 'Refund an amount of an order to the customer.',
    input: {
      type: 'object',
      properties: { orderId: { type: 'string' }, amount: { type: 'number' } },
      required: ['orderId', 'amount'],
      additionalProperties: false,
    },
    needsApproval: ({ amount }) => amount > 100,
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

export interface PendingRefund {
  callId: string;
  orderId: string;
  amount: number;
}

export async function pendingRefunds(agent: Agent, runId: string): Promise<PendingRefund[]> {
  const { state, steps } = await readRun(agent, runId);
  if (state.phase === 'finished') return [];
  return steps.flatMap((step) =>
    step.tools
      .filter((t) => t.name === 'issue_refund' && state.approvals[t.callId]?.status === 'waiting')
      .map((t) => {
        const input = t.input as { orderId: string; amount: number };
        return { callId: t.callId, orderId: input.orderId, amount: input.amount };
      }),
  );
}

export async function decideRefund(
  system: ActorSystem,
  agent: Agent,
  runId: string,
  decision: { callId: string; approved: boolean; by: string; note?: string },
): Promise<RunReport> {
  const { state } = await readRun(agent, runId);
  const run = startRun(system, agent, runId, { input: state.input });
  const reply = await run.decide({ runId, ...decision });
  if (!reply.ok) throw new Error(`refund ${decision.callId} isn't waiting: ${reply.reason}`);
  return run.done;
}
