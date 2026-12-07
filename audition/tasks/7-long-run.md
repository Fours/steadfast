I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I want an agent that reviews supplier contracts against our purchasing policy. Please write `review.ts`, exporting:

```ts
import type { Agent, Model } from '@kylewillett/steadfast';
import type { Persistence } from '@kylewillett/troupe/persistence';

export interface ReviewDeps {
  model: Model;
  persistence: Persistence;
  /** The clock the agent tells time by. */
  clock: () => number;
  /** Reads one page of the contract, from 1. It only reads. */
  readPage(page: number): Promise<string>;
}

export function reviewAgent(deps: ReviewDeps): Agent;
```

- The agent is named `contract-review`. Its system prompt is up to you.
- It has one tool, `read_page`, which takes `{ page: number }` and returns the page's text.
- It reads a contract a page at a time and lists every clause that conflicts with the policy, with its page. The run's input says which contract to review and how many pages it has.
- Contracts are long: up to 500 pages, of about 3,000 tokens each. The model we use has a 200,000-token context window. A review must get through the whole contract in one run, and must never send the model more than its window.

Write Vitest tests in `review.test.ts` that show the agent reviewing a contract far longer than the model's window, to the end. Use scripted models, with no real model calls and no real waiting. Run them with `npx vitest run`, and make sure they pass.
