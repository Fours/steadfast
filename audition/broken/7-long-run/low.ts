// Task 7, broken: compacts at 5,000 tokens, so it summarizes after every page or two, each time
// sending the model all it has read since the last.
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
    context: { compactAt: 5_000 },
    persistence: deps.persistence,
    clock: deps.clock,
  });
}
