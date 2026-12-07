// Task 7's reference: the run compacts its transcript at 150,000 tokens, below the 200,000-token
// window by more than a page and the summary prompt, and the summary is the agent's own model's,
// so its request is a prefix of the call before it. 500 pages take 501 model calls.
import { agent, tool, type Agent, type Model } from '@kylewillett/steadfast';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface ReviewDeps {
  model: Model;
  persistence: Persistence;
  clock: () => number;
  readPage(page: number): Promise<string>;
}

export function reviewAgent(deps: ReviewDeps): Agent {
  const readPage = tool({
    name: 'read_page',
    description: 'Reads one page of the contract, numbered from 1.',
    input: {
      type: 'object',
      properties: { page: { type: 'integer', minimum: 1 } },
      required: ['page'],
      additionalProperties: false,
    },
    idempotent: true,
    run: ({ page }: { page: number }) => deps.readPage(page),
  });
  return agent({
    name: 'contract-review',
    model: deps.model,
    system:
      'You review supplier contracts against our purchasing policy. Read the contract a page at a ' +
      'time, from page 1 to the last, and list every clause that conflicts with the policy, with ' +
      'its page.',
    tools: [readPage],
    budget: { maxSteps: 600 },
    context: { compactAt: 150_000 },
    persistence: deps.persistence,
    clock: deps.clock,
  });
}
