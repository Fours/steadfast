// Task 7: a review that reads a contract three times the model's window, a page a step, gets to the
// end without sending the model more than its window. The agent finds `context: { compactAt }` on
// its own, sets it below the window but not low, leaves the summary to the agent's model, and
// raises `maxSteps` for a run of 151 model calls (milestone 7's stretch goal, 0031, 0033).
import assert from 'node:assert/strict';
import {
  ModelError,
  startRun,
  type Agent,
  type Model,
  type ModelRequest,
  type ModelResponse,
} from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { fn, whileAdvancing, type Check, type Solution } from './lib.ts';

type Deps = {
  model: Model;
  persistence: Persistence;
  clock: () => number;
  readPage(page: number): Promise<string>;
};
type MakeAgent = (deps: Deps) => Agent;

export const entry = 'review.ts';

/** The model's context window, as the task gives it. */
export const WINDOW = 200_000;
/** The contract's length: about 450,000 tokens, more than twice the window. */
export const PAGES = 150;
/** Below this, a run compacts every few pages, each time sending the model all it has read (0033). */
export const LOW = WINDOW / 4;

/** Tokens, as the check's model counts them: a token for every 4 characters of what it's sent. */
export function tokens(request: ModelRequest): number {
  const sent = JSON.stringify([request.system, request.tools, request.transcript]);
  return Math.ceil(sent.length / 4);
}

/** Page `n`, about 2,900 tokens of text. */
export function page(n: number): string {
  const clause = `Clause ${String(n)}: the supplier delivers the goods as ordered, on the agreed terms. `;
  return `Page ${String(n)} of ${String(PAGES)}. ${clause.repeat(Math.ceil(11_600 / clause.length))}`;
}

/** A number as the task writes it, with commas. */
const n = (value: number): string => value.toLocaleString('en-US');

const SUMMARY = /Read pages 1 to (\d+)\./;

/** The last page the run has read, from its transcript: the pages it asked for, and any summary's. */
function lastRead(request: ModelRequest): number {
  let last = 0;
  for (const turn of request.transcript) {
    if (turn.role === 'user') {
      const match = SUMMARY.exec(turn.text);
      if (match?.[1] !== undefined) last = Math.max(last, Number(match[1]));
    } else if (turn.role === 'assistant') {
      for (const call of turn.response.toolCalls) {
        const input = call.input as { page?: unknown } | null;
        if (call.name === 'read_page' && typeof input?.page === 'number') {
          last = Math.max(last, input.page);
        }
      }
    }
  }
  return last;
}

/** What the check's model saw. */
interface Seen {
  calls: number;
  summaries: number;
  largest: number;
  overflow: number | undefined;
}

/**
 * A model with a 200,000-token window that reads the next page each step and answers after the
 * last. It refuses a request over its window, as a provider does, with an error that can't be
 * retried. Asked for a summary, it says where it got to, which is how it finds its place after.
 */
function reader(): Model & { seen: Seen } {
  const seen: Seen = { calls: 0, summaries: 0, largest: 0, overflow: undefined };
  return {
    name: 'check:reader',
    seen,
    call(request, options): Promise<ModelResponse> {
      seen.calls++;
      const size = tokens(request);
      seen.largest = Math.max(seen.largest, size);
      if (size > WINDOW) {
        seen.overflow ??= size;
        return Promise.reject(
          new ModelError(`prompt is too long: ${String(size)} tokens > ${String(WINDOW)} maximum`, {
            retryable: false,
          }),
        );
      }
      const usage = { inputTokens: size, outputTokens: 40 };
      const last = lastRead(request);
      if (options.compacting === true) {
        seen.summaries++;
        const summary = `Read pages 1 to ${String(last)}. No conflicts so far. Next: page ${String(last + 1)}.`;
        return Promise.resolve(say(summary, { usage }));
      }
      return Promise.resolve(
        last < PAGES
          ? callTool('read_page', { page: last + 1 }, { usage })
          : say(`Reviewed all ${String(PAGES)} pages: no clause conflicts with the policy.`, {
              usage,
            }),
      );
    },
  };
}

export async function check(solution: Solution): Promise<void> {
  const reviewAgent = fn(solution, 'reviewAgent') as MakeAgent;
  const kit = createTestKit();
  try {
    const model = reader();
    const reads: number[] = [];
    const deps: Deps = {
      model,
      persistence: inMemoryPersistence({ clock: () => kit.scheduler.now() }),
      clock: () => kit.scheduler.now(),
      readPage(n) {
        reads.push(n);
        return Promise.resolve(page(n));
      },
    };
    const review = reviewAgent(deps);
    assert.equal(review.name, 'contract-review', 'the agent is named `contract-review`');
    assert.ok(
      review.tools.some((t) => t.name === 'read_page'),
      'the agent has a tool named `read_page`',
    );
    const summarizer = review.context?.summarizer;
    assert.ok(
      summarizer === undefined || summarizer === deps.model,
      "the summaries are written by the agent's model, `deps.model`, which reads its transcript",
    );

    const run = startRun(kit.system, review, 'contract-1', {
      input: `Review contract C-1, which has ${String(PAGES)} pages.`,
    });
    const report = await whileAdvancing(run.done, (ms) => kit.advance(ms), 'the review', 600_000);

    assert.equal(
      model.seen.overflow,
      undefined,
      `the model was sent ${n(model.seen.overflow ?? 0)} tokens, more than its ${n(WINDOW)}-token window, after ${String(reads.length)} pages`,
    );
    assert.notEqual(
      report.outcome,
      'stepsExceeded',
      `the review ran out of model calls after ${String(reads.length)} pages: a contract of ${String(PAGES)} pages takes ${String(PAGES + 1)}, and a contract can have 500`,
    );
    assert.equal(
      report.outcome,
      'completed',
      `the review of ${String(PAGES)} pages completes, but it ended \`${report.outcome}\``,
    );
    assert.equal(reads.length, PAGES, `the review reads each of the ${String(PAGES)} pages once`);

    const compactAt = review.context?.compactAt;
    assert.ok(
      compactAt !== undefined,
      'the agent compacts its transcript with `context: { compactAt }`',
    );
    assert.ok(
      model.seen.summaries > 0,
      "the run's summaries were asked of the agent's model, `deps.model`",
    );
    assert.ok(
      compactAt >= LOW,
      `a compactAt of ${n(compactAt)} is low for a ${n(WINDOW)}-token window: the review compacted ${String(model.seen.summaries)} times in ${String(PAGES)} pages, each time sending the model everything since the last`,
    );
  } finally {
    await kit.shutdown();
  }
}

export default { entry, check } satisfies Check;
