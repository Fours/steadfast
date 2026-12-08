<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Fours/steadfast/main/brand/steadfast-logo-dark.svg" />
  <img src="https://raw.githubusercontent.com/Fours/steadfast/main/brand/steadfast-logo.svg" alt="Steadfast" width="260" height="52" />
</picture>

# Steadfast

Durable AI agents for TypeScript, built on [Troupe](https://github.com/Fours/troupe) actors. An agent's run is an event-sourced actor, and every model call and tool call is a supervised child of it. A crash, a deploy or a rate limit loses nothing: the run recovers from its journal and carries on from the step it was on. Every model response is in the journal, so any run can be read back exactly, with no model calls.

Watch it in the [demo](https://steadfast.kylewillett.com/): an agent triages an outage in your browser, and you can rate-limit it, take its tools down or kill the process. Then read [How Steadfast works](https://steadfast.kylewillett.com/how-it-works/), the design behind it.

> **Coding agents:** read [`llms.txt`](llms.txt) first, at the package's root (`node_modules/@kylewillett/steadfast/llms.txt`). It has Steadfast's model, the entry points, how to test a durable run, and the pitfalls, in one read. This README has the rest.

> **Status:** 1.1.0 is on npm. It has durable runs, recovery, budgets and a testkit; sub-agents, approvals, cancellation across a tree and progress; adapters for Claude and OpenAI; the run view and the demo site; evals on replay; many runs across nodes, on Troupe's cluster sharding; and long runs that compact their transcript. [0028](docs/decisions/0028-what-1-0-promises.md) says what a 1.x minor version won't break: the names each entry point exports, the journal, and the closed `Outcome`. See the [roadmap](docs/roadmap.md), the [changelog](CHANGELOG.md) and the [decision records](docs/decisions/).

## Try it

```bash
npm install
npm run example -- --reset
```

[`examples/incident-triage`](examples/incident-triage) is an agent investigating a fake checkout outage. It checks metrics itself, and hands log reading to a `log-analyst` sub-agent, whose steps the log shows indented under the step that delegated to them. `page_oncall` isn't safe to repeat, and needs a person's approval, so the terminal asks `Approve page_oncall to payments? [y/n]`. The example runs on scripted models, so it needs no API key. The log is built from the run's progress: every event as it's journaled, in every run of the tree, and the model's text as it's written. That includes step 3's model call, which gets a 429 and restarts with backoff.

Then crash it, and run the same command again:

```bash
npm run example -- --reset --crash-while-waiting   # exits with 137 while the approval waits
npm run example                              # the same request, still waiting, with no new model call
npm run example -- --reset --crash-after 3   # exits with 137 inside the log analyst
npm run example                              # the analyst resumes from its journal, at its step 3
npm run example -- --reset --crash-during page_oncall
npm run example                              # the model is told the page may not have gone out
npm run example -- --reset --cancel-after 2  # cancels the run while the analyst is working
npm run example -- --show incident-4211      # the tree, from its journals, with no model calls
```

`--approve yes|no` answers the approval without asking. `--model anthropic` runs it on Claude, with `ANTHROPIC_API_KEY` set, and `--model openai` on OpenAI, with `OPENAI_API_KEY` and `OPENAI_MODEL`.

## Install

```bash
npm install @kylewillett/steadfast @kylewillett/troupe
```

Troupe is a peer dependency, so your app and Steadfast share one copy. Add `@anthropic-ai/sdk` for the Claude adapter, or `openai` for the OpenAI one. Steadfast has no other dependencies, and its core runs on any JavaScript runtime. It needs Node 22.18 or later on Node.

## Quick start

This runs as it is, with no API key: the agent's model is scripted, so it reads checkout's log, then answers.

```ts
import { createActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { agent, startRun, tool } from '@kylewillett/steadfast';
import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';

const readLog = tool({
  name: 'read_log',
  description: 'Read the last lines of a service log.',
  input: {
    type: 'object',
    properties: { service: { type: 'string' }, lines: { type: 'integer' } },
    required: ['service', 'lines'],
    additionalProperties: false,
  },
  idempotent: true,
  run: async ({ service, lines }: { service: string; lines: number }) =>
    [`${service}: upstream payments timed out after 30000 ms`].slice(0, lines),
});

const triage = agent({
  name: 'triage',
  model: scriptedModel([
    callTool('read_log', { service: 'checkout', lines: 20 }),
    say('Payments is timing out. Roll back its last deploy.'),
  ]),
  system: 'You triage production incidents. Find the cause, then say what to do next.',
  tools: [readLog],
  budget: { maxSteps: 30, maxTokens: 200_000, deadlineMs: 15 * 60_000 },
  persistence: inMemoryPersistence(),
});

const system = createActorSystem();
const run = startRun(system, triage, 'incident-4211', { input: 'Checkout is returning 502s.' });
const report = await run.done;
console.log(report.outcome, report.text); // completed Payments is timing out. Roll back its last deploy.
await system.terminate();
```

On Claude, with a real log and the journal on disk, the tool and the agent become:

```ts
import { sqlitePersistence } from '@kylewillett/troupe/persistence/sqlite';
import { agent, tool } from '@kylewillett/steadfast';
import { anthropicModel } from '@kylewillett/steadfast/anthropic';
import Anthropic from '@anthropic-ai/sdk';

const readLog = tool({
  name: 'read_log',
  description: 'Read the last lines of a service log.',
  input: {
    type: 'object',
    properties: { service: { type: 'string' }, lines: { type: 'integer' } },
    required: ['service', 'lines'],
    additionalProperties: false,
  },
  idempotent: true,
  run: ({ service, lines }: { service: string; lines: number }, { signal }) =>
    tailLog(service, lines, { signal }),
});

const triage = agent({
  name: 'triage',
  model: anthropicModel({ client: new Anthropic() }),
  system: 'You triage production incidents. Find the cause, then say what to do next.',
  tools: [readLog],
  budget: { maxSteps: 30, maxTokens: 200_000, deadlineMs: 15 * 60_000 },
  persistence: sqlitePersistence({ path: 'runs.db' }),
});
```

Kill the process in the middle of that run and start it again: the same code resumes the run from its journal.

## Tools

```ts
import { RetryableToolError, tool } from '@kylewillett/steadfast';

const pageOncall = tool({
  name: 'page_oncall',
  description: "Page a team's on-call engineer.",
  input: {
    type: 'object',
    properties: { team: { type: 'string' }, summary: { type: 'string' } },
    required: ['team', 'summary'],
  },
  timeoutMs: 10_000,
  run: async ({ team, summary }: { team: string; summary: string }, ctx) => {
    if (!(await pager.reachable())) throw new RetryableToolError('The pager is down. Nothing was sent.');
    // The key is the same on every attempt and after every restart, so the pager can dedupe.
    return pager.page(team, summary, { idempotencyKey: ctx.idempotencyKey, signal: ctx.signal });
  },
});
```

- `input` is a JSON Schema, sent to the model as written. `parse` takes a [Standard Schema](https://standardschema.dev), such as a Zod schema, to check the model's input before `run` sees it. Input that fails it goes back to the model as an error, and the tool doesn't run.
- `run`'s output must be a JSON value, since it's journaled.
- A tool reports a failure by throwing, and the model sees the error. An **idempotent** tool that throws or times out is retried with backoff first. A tool that isn't idempotent gets one attempt, unless it throws `RetryableToolError` to say nothing happened.
- `ctx.signal` aborts on a timeout (default 60 s), when the run is cancelled and when it stops.
- `tool()` throws at once for a bad name, a missing description, a bad `timeoutMs` and an unknown option.

## Agents and runs

`agent()` checks its options and returns an `Agent`. `agent.run(runId, { input, reportTo })` returns an ordinary Troupe actor definition: spawn it, name it, watch it and supervise it like any other actor.

- **Spawning starts or resumes.** With no events in the journal, the run starts with `input`. With events, it resumes from them, and `input` is ignored, with a warning if it differs.
- **`reportTo` hears a `RunReport` once per incarnation**: `{ runId, outcome, text, usage }`. A run that's spawned after it finished reports at once, so a caller always hears the outcome, but may hear it more than once.
- A run's journal stream is `run-<agent name>-<runId>`. It snapshots every 100 events, so long runs recover quickly.
- Send it `{ type: 'status', replyTo }` for its phase, step, usage, what it's waiting on, its pending approvals and its live sub-runs, and `{ type: 'cancel', reason }` to finish it with `cancelled`.
- For plain async code, [`startRun`](#awaiting-a-run) wraps all of this in a handle you can await.

### Recovery

The journal holds facts, never intentions: each response, each tool result and each failed attempt. What a run does next is derived from them, so a fresh start and a recovery are the same code ([0001](docs/decisions/0001-a-run-is-a-persistent-actor.md)).

- A model call that was in flight is made again. It has no side effects, so that's always safe.
- A tool call that was in flight is run again with the same idempotency key, if it's idempotent. If it isn't, it doesn't run again, and the model is told it was interrupted and may or may not have run ([0003](docs/decisions/0003-unfinished-steps-retry-only-when-safe.md)). So idempotent tools run at least once, and the others at most once.

### Errors and retries

Every step runs in a supervised child ([0002](docs/decisions/0002-steps-run-in-supervised-children.md)), restarted with backoff from 1 s to 60 s after a retryable failure. A model error's `retryAfterMs` raises the delay. Every failed attempt is journaled, so a crash doesn't reset the count.

- A retryable model error (a 429, an overload, a timeout) is retried. When attempts run out, or for an error that isn't retryable, the run finishes with `failed`.
- A tool's failure goes back to the model, which can often work around it. So does a call to a tool that doesn't exist.

### Budgets

| Budget | Default | When it runs out |
| --- | --- | --- |
| `maxSteps` | 50 model calls | `stepsExceeded`, instead of running the tools the last response asked for |
| `maxTokens` | none | `tokensExceeded`, the same way. Input and output tokens both count. |
| `deadlineMs` | none | `deadlineExceeded`. Measured on the agent's `clock` from the run's start, so it holds across restarts. |
| `maxAttemptsPerStep` | 5 | A model call fails the run. A tool call's error goes to the model. |

| `maxDepth` | 3 levels of sub-runs | A delegation past it is an error result: the model hears it can't delegate any further. |

A response that asks for no tools ends the run on its own terms: a final answer past `maxTokens` is still `completed`.

A response that pauses (Anthropic's `pause_turn`, from a long server tool) has the stop reason `paused`. The run calls the model again with the transcript as it is, and it counts as a step, so `maxSteps` bounds a model that keeps pausing.

## Sub-agents

```ts
import { agent, delegate } from '@kylewillett/steadfast';

const analyst = agent({
  name: 'log-analyst',
  model,
  system: 'You read service logs and say what they show. Quote the lines that matter.',
  tools: [readLog],
  budget: { maxSteps: 10 },
  persistence,
});

const triage = agent({
  name: 'triage',
  model,
  system: 'You triage production incidents. Ask the log analyst to read logs for you.',
  tools: [
    queryMetrics,
    pageOncall,
    delegate(analyst, {
      name: 'ask_log_analyst',
      description: 'Give the log analyst a task, such as "find errors in checkout since 14:00".',
    }),
  ],
  budget: { maxSteps: 30, maxTokens: 200_000, deadlineMs: 15 * 60_000 },
  persistence,
});
```

`delegate()` makes a tool from an agent. The model sees an ordinary tool that takes a `task`. When it calls it, the run starts a **sub-run** of that agent, as a persistent child with a journal of its own, and the sub-run's report becomes the call's result ([0006](docs/decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md)).

- **An interrupted sub-run resumes.** It isn't retried, or reported as "may or may not have run" as an interrupted tool is. Its journal says where it was, so it carries on from there.
- **Its id is derived:** `<parent run id>/<step>.<index>`, such as `incident-4211/2.0`, where `index` is the call's place in the response. The tree can be read back from journals alone, and `readRun` names each delegation's `subRun`.
- **It can't outlive or outspend its parent.** It starts with its parent's deadline, what's left of its parent's `maxTokens`, and one less level of depth. The parent counts every sub-run's usage in its `treeUsage`, and checks `maxTokens` against it, so delegating isn't a way around the budget. Callers can pass `limits` to a run too, such as a tighter deadline than its agent's.
- Sub-runs started in the same step run at the same time. Each gets what's left of the budget when it starts, so together they can overshoot it, by at most one step's sub-runs.

## Approvals

```ts
import { tool } from '@kylewillett/steadfast';

const pageOncall = tool({
  name: 'page_oncall',
  description: "Page a team's on-call engineer.",
  input: { type: 'object', properties: { team: { type: 'string' } }, required: ['team'] },
  needsApproval: true, // or a function of the input, such as (input) => input.team === 'payments'
  approvalTimeoutMs: 10 * 60_000,
  run: ({ team }: { team: string }, { idempotencyKey, signal }) =>
    pager.page(team, 'Checkout is down.', { idempotencyKey, signal }),
});
```

A call that needs approval waits for a person's decision, and the wait is durable: the request and the decision are events in the journal, never promises in memory ([0007](docs/decisions/0007-approvals-are-durable-waits-in-the-journal.md)). A restart while it waits loses nothing, and the model isn't asked again.

- **The request is journaled** as `approvalRequested`, in the same write as the response that made the call, with the run id, the tool, its input, and the time on the agent's clock. Calls in the same step that don't need approval start at once.
- **A decision is a message:** `{ type: 'decide', runId, callId, approved, by, note?, replyTo? }`. Send it to the root. A run forwards it to the sub-run `runId` is in. The first decision wins, and a later one replies `notWaiting`.
- **A denial is a result.** The model sees `A person denied this call. <by>: <note>`, and the tool never runs. An approved call is an ordinary tool call from then on.
- **A timeout is a timer,** measured from the request on the agent's clock, so it holds across restarts. When it fires, the call is denied, and the model is told nobody decided in time.
- A `needsApproval` function runs once, when the response arrives, and its answer is journaled, so changing the code later doesn't change past runs. One that throws counts as `true`.
- **The run's deadline keeps running while it waits.** Give an agent that waits on people a deadline longer than its approval timeouts.

Every request and decision is tagged `steadfast.approval`, so an inbox of pending approvals across every run is a Troupe projection, with no polling of runs:

```ts
import { projection, type StoredEvent } from '@kylewillett/troupe/persistence';
import { APPROVAL_TAG, type RunEvent } from '@kylewillett/steadfast';

type Request = Extract<RunEvent, { type: 'approvalRequested' }>;
const inbox = new Map<string, Request>();

system.spawn(
  projection({
    name: 'approval-inbox',
    persistence,
    tag: APPROVAL_TAG,
    handle: (stored: StoredEvent) => {
      const event = stored.event as RunEvent;
      // A call id is unique within its run, and the stream id names the run.
      if (event.type === 'approvalRequested') {
        inbox.set(`${stored.persistenceId} ${event.callId}`, event);
      } else if (event.type === 'approvalDecided') {
        inbox.delete(`${stored.persistenceId} ${event.callId}`);
      }
    },
  }),
  'approval-inbox',
);
```

Each request carries the `runId` and `callId` a decision needs.

## Cancellation

`{ type: 'cancel', reason }` finishes a run with `cancelled`, and every run under it too. Each one journals its own `runFinished`, so no sub-run's journal is left open ([0008](docs/decisions/0008-cancellation-is-journaled-in-every-run.md)).

- **It cascades by message.** A run that finishes for any reason stops its tool calls, and tells each live sub-run `cancel`, with the reason `The parent run finished: <outcome>`. It reports once its whole tree has closed.
- **What the tree spent still counts.** Each closing sub-run's report is journaled after the run's `runFinished`, as `subRunClosed`, with its whole tree's usage, so the run's `treeUsage` counts it. One that hasn't reported within 30 s isn't counted, and the run reports without it ([0028](docs/decisions/0028-what-1-0-promises.md)). Look for a run's `runFinished` rather than taking its last event.
- **A crash halfway through can't leave a sub-run open.** A finished run that's spawned again closes any sub-run its journal says was still working.
- **`cancel` can target a sub-run** with a `runId`, forwarded as `decide` is. The sub-run finishes `cancelled`, and its parent's model sees that as the delegation's error result, and carries on.
- Cancelling ends pending approvals with the run: a decision that arrives afterwards replies `notWaiting`.

## Progress

```ts
import { actor } from '@kylewillett/troupe';
import type { RunProgress } from '@kylewillett/steadfast';

const screen = system.spawn(
  actor<RunProgress, null>({
    initial: () => null,
    receive(state, p) {
      if (p.type === 'text') process.stdout.write(p.text);
      if (p.type === 'journaled') console.log(`\n${p.runId} #${String(p.seq)} ${p.event.type}`);
      return state;
    },
  }),
  'screen',
);
system.spawn(triage.run('incident-4211', { input: 'Checkout is down.', progressTo: screen }), 'incident-4211');
```

A run tells its `progressTo` what's happening, and passes the ref down to its sub-runs, so one ref hears the whole tree, each message naming its `runId` ([0009](docs/decisions/0009-progress-is-told-to-a-ref.md)).

- **`journaled`** is each event once it's written, with the `seq` the journal gave it, in journal order per run. A gap in a run's `seq`s means a message was lost, and `readRun(agent, runId, { upTo })` fills it.
- **`resumed`** comes first, on every spawn, with the `seq` the run recovered to, 0 for a new run. Events up to it come from `readRun`.
- **`text`** is the model's text as it's generated, for a preview. It's delivered at most once and never journaled: the response's text is, when it's whole. `attempt` goes up when a call is retried, so a listener can clear what a failed attempt showed.
- `tell` never throws, so a slow or stopped listener never slows or breaks a run.

## Awaiting a run

For plain async code, outside an actor:

```ts
import { createActorSystem } from '@kylewillett/troupe';
import { startRun } from '@kylewillett/steadfast';

const system = createActorSystem();
const run = startRun(system, triage, 'incident-4211', {
  input: 'Checkout is returning 502s.',
  onProgress: (p) => {
    if (p.type === 'journaled' && p.event.type === 'approvalRequested') {
      const { runId, callId } = p.event;
      void run.decide({ runId, callId, approved: true, by: 'kyle', note: 'Go ahead.' });
    }
  },
});

const report = await run.done; // the RunReport
console.log(report.outcome, report.text);
```

- `startRun` spawns a small host actor, which spawns the run as its child, passes its progress to `onProgress`, and settles `done` with its first report. It then stops the run, and itself.
- `run.cancel(reason, runId?)` cancels the run, or one sub-run. `run.decide(decision)` resolves with the run's `DecideReply`.
- Starting a run that `startRun` is already running in the same system throws, rather than starting a second incarnation on the same journal.
- `done` rejects if the run stops without finishing, such as when the system terminates first. Spawning it again resumes it.
- It's a convenience over the actor API, never a replacement: everything it does goes through `reportTo`, `progressTo` and messages.

## Reading a run back

```ts
import { readRun } from '@kylewillett/steadfast';

const run = await readRun(triage, 'incident-4211'); // the whole run
const early = await readRun(triage, 'incident-4211', { upTo: 5 }); // as it was after event 5

for (const step of run.steps) {
  console.log(step.step, step.response?.text, step.tools.map((t) => [t.name, t.result]));
}
```

`readRun` returns `{ state, events, steps }`: the run's state, each event with its sequence number and timestamp, and the events grouped by step. It folds the journal through the same function the run recovers with, so it shows exactly what a recovering run would see. It never calls the model, and needs no actor system ([0005](docs/decisions/0005-model-responses-are-journaled-verbatim.md)).

Each step has its `request`: what its model call was asked, which is the agent's system prompt and tools and the transcript as it was when the call started. `system` and `tools` come from the agent you pass, as it is now, so they show what the run was given only if the agent hasn't changed since. The step a run is waiting on the model for is there too, with its request and no response yet.

`foldRun(agent, runId, events)` is the same fold for events you already have, such as the `journaled` progress a UI hears, so a live view and a read of the journal can't disagree ([0012](docs/decisions/0012-the-run-view-reads-progress-and-journals.md)).

> **The journal is as sensitive as the conversation.** It holds the input, every model response verbatim (thinking included) and every tool result. Store and share it as you would the conversation itself.

## Long runs

A run sends the model its whole transcript every step, so a long one outgrows the model's context window. With `context: { compactAt }`, the run compacts instead. Once a response has used that many tokens, it asks the model for a summary of the work so far, journals the summary, and carries on from the summary alone ([0031](docs/decisions/0031-a-run-compacts-its-own-transcript.md)).

This runs as it is, with no API key. A scripted model reads a log a page per step, a hundred pages in all, and counts 100 tokens for each turn it's sent. So the run compacts twice. The process crashes during the second compaction, and a new one resumes the run and finishes it:

```ts
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { agent, readRun, startRun, tool, type Model, type ModelResponse } from '@kylewillett/steadfast';
import { callTool, say } from '@kylewillett/steadfast/testkit';

let reads = 0;
const readPage = tool({
  name: 'read_page',
  description: 'Reads one page of the incident log.',
  input: { type: 'object', properties: { page: { type: 'integer' } }, required: ['page'] },
  idempotent: true,
  run: ({ page }: { page: number }) => {
    reads += 1;
    return Promise.resolve(`page ${String(page)}: nothing unusual`);
  },
});

// Reads page `step` at each step, and answers after page 100. A call with `compacting` set is the
// run asking for its summary. With `crashOnSummary`, that summary is still being written when the
// process dies.
function reader(crashOnSummary?: number): Model {
  let summaries = 0;
  return {
    name: 'scripted:reader',
    call(request, { step = 1, compacting }) {
      const usage = { inputTokens: 100 * request.transcript.length, outputTokens: 50 };
      if (compacting === true) {
        summaries += 1;
        if (summaries === crashOnSummary) return new Promise<ModelResponse>(() => undefined);
        const summary = `Read pages 1 to ${String(step - 1)}: nothing yet. Next: page ${String(step)}.`;
        return Promise.resolve(say(summary, { usage }));
      }
      return Promise.resolve(
        step <= 100
          ? callTool('read_page', { page: step }, { usage })
          : say('Read all 100 pages: nothing unusual.', { usage }),
      );
    },
  };
}

let kit = createTestKit();
// The journal outlives the process. Its clock follows whichever kit is current.
const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
const investigator = (model: Model) =>
  agent({
    name: 'investigator',
    model,
    system: 'You read logs, and say what they show.',
    tools: [readPage],
    context: { compactAt: 9_000 },
    budget: { maxSteps: 120 },
    persistence,
    clock: () => kit.scheduler.now(),
  });

startRun(kit.system, investigator(reader(2)), 'long-1', { input: 'Read the log.' });
await kit.settle(); // 92 pages read, and the second summary being written
await kit.shutdown(); // the crash

kit = createTestKit(); // the next process asks for the summary again, and carries on
const resumed = investigator(reader());
const run = startRun(kit.system, resumed, 'long-1', { input: 'Read the log.' });
await kit.settle();
const report = await run.done;
const { compactions } = await readRun(resumed, 'long-1');
console.log(`${report.outcome}: ${String(reads)} pages read, ${String(compactions.length)} compactions`);
// completed: 100 pages read, 2 compactions
await kit.shutdown();
```

- **What `compactAt` counts:** the last response's `usage`, input and output tokens together. That's the size of the transcript that call saw, plus what it added. It's read from the journal, so a resumed run or a replay compacts at the same step. There's no default: an agent without `context` never compacts.
- **How high:** the largest request a run sends is about `compactAt` plus one step's tool results, and the summarizing call is that request and its prompt, not twice it. So leave room below the window for one step's results and a summary. With a 200,000-token window and a step that reads a page of about 3,000 tokens, that's up to about 190,000.
- **When:** only before a model call, once every tool result of the step is in, never while a tool call or an approval is open.
- **What isn't sent again:** anything before the summary. The next request is one user turn, the run's input and then the summary, with no earlier turns and none of their thinking. The run's own journal keeps everything.
- **The summarizing call** is a supervised step of its own, sent the agent's system prompt, tools and transcript, and one more turn asking for the summary. That request starts with the previous call's, so a provider's cache reads the transcript. `context.summarizer` names another model. A summary that calls a tool, or comes back empty, is a failed attempt, retried within `maxAttemptsPerStep`. A crash during it asks again.
- **Budgets:** its tokens count toward `maxTokens`, and it isn't a step for `maxSteps`. A compaction that fails every attempt finishes the run with `failed`.
- **Progress:** `compacting` is told when the summarizing call starts, and the summary is journaled as `transcriptCompacted`. `readRun`'s `compactions` lists each one with its summary, and the run view on the [demo site](https://steadfast.kylewillett.com/evals/) marks each one on the timeline.
- **Testing:** a test that can't say which step compacts gives `scriptedModel` a `summary`, which answers every summarizing call, so the script stays one entry per step. A `Model` of your own, as above, reads `compacting` from the call's options, for a run that resumes partway. A run of a few hundred steps outlasts one `kit.settle()`, which runs about 250 steps and then throws `SettleTimeoutError`, though nothing is stuck. Settle again on that error, as `llms.txt`'s `until` does.
- **Replay** answers a summary from the recording. An agent that would now compact at another step diverges with `compaction`, and `assume: ['compaction']` carries on past it ([0034](docs/decisions/0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own.md)).

> **A compaction costs more than it saves unless many steps follow it.** Each one is a model call sent the whole transcript. On the example's long case, an analyst reading fourteen logs, two compactions saved 38% of the tree's tokens. On three live runs on Claude Haiku 5.5, whose analysts read only a few logs after compacting, it cost 46% more tokens ([0033](docs/decisions/0033-what-compaction-costs-and-keeps.md)). Set `compactAt` from the model's context window, well below it, rather than low, and measure a change with `npm run example:eval -- --case long-investigation`.

On Claude, the API can manage context itself instead: the Anthropic adapter's `contextManagement` turns on server-side compaction and the clearing of old tool results, which keep the transcript the run sends whole (see [Claude](#claude)).

## Claude

```ts
import Anthropic from '@anthropic-ai/sdk';
import { anthropicModel } from '@kylewillett/steadfast/anthropic';

const model = anthropicModel({ client: new Anthropic(), effort: 'high' });
```

`@kylewillett/steadfast/anthropic` is an adapter for Claude's Messages API. Steadfast never imports the SDK: `client` is anything with the SDK's `beta.messages.create` and `beta.messages.stream`, and `@anthropic-ai/sdk` is an optional peer dependency.

- **Defaults:** `claude-opus-5-5`, streamed, 64,000 output tokens (16,000 with `stream: false`), `effort: 'high'`, and the model's default thinking. Each is an option, and `serverTools` passes Anthropic's server tools through as written.
- **Streaming:** text deltas reach the run's `progressTo` as `text` progress as they're written. Only the final message is journaled, and a stream that fails partway is a failed attempt like any other.
- **Responses are journaled verbatim.** Each response's content is journaled as it came, and sent back as it came, thinking blocks included. The one exception is the API's own rule for a turn with a refusal fallback in it, which the adapter applies as it sends the turn back ([0010](docs/decisions/0010-adapters-apply-their-providers-resend-rules.md)).
- **Caching is an option.** `cache: true` sends a top-level `cache_control: { type: 'ephemeral' }`, so each call in a run reads the transcript the call before it wrote, at the cache's price. Each response's `usage` has `cacheReadTokens` and `cacheWriteTokens` whenever the API reports them, counted inside `inputTokens`, so a budget still sees everything the model read.
- **Context management is an option, in beta.** `contextManagement: { compact: { trigger: 150_000 }, clearToolResults: true }` adds Anthropic's server-side compaction and context editing to each request, with their betas. The API compacts or clears its own copy of the conversation, so later thinking stays valid. A `compaction` block comes back in the response, is journaled verbatim, and goes back as it came, and the run's transcript doesn't change. A run can use this, its own `context.compactAt` (see [Long runs](#long-runs)), or neither ([0032](docs/decisions/0032-provider-side-context-management-is-an-adapter-option.md)).
- **A tool's output that's a string goes as its text**, and any other output as JSON, so log lines read as lines. OpenAI's adapter does the same.
- **Retries belong to the run.** The SDK's own retries are off, so every attempt is supervised and journaled. Errors are retryable for a 408, 409, 429, 5xx or a lost connection, or as the API's `x-should-retry` says, and `retry-after` becomes `retryAfterMs`.

> **The refusal fallback is on by default.** Requests use the `server-side-fallback-2026-07-01` beta with `fallbacks: 'default'`, so a request a safety classifier declines is retried on a fallback model in the same call. That changes which model may answer, which each response's `model` records, and how a declined request is billed. Pass `fallbacks: false` to turn it off. A response that still refuses finishes the run with `refused`.

## OpenAI

```ts
import OpenAI from 'openai';
import { openaiModel } from '@kylewillett/steadfast/openai';

const model = openaiModel({ client: new OpenAI(), model: 'gpt-5.6' });
```

`@kylewillett/steadfast/openai` is an adapter for OpenAI's Responses API. It's there to prove `Model` isn't shaped around Anthropic's API: the same agent runs on it with no change but the model ([0011](docs/decisions/0011-the-second-adapter-is-openai-responses.md)). As for Claude, `client` is structurally typed, and `openai` is an optional peer dependency.

- **No default model.** `model` is required, so the adapter never goes stale behind your back. `stream` (default `true`), `maxTokens` and `effort` are options.
- **Stateless:** requests pass `store: false` and ask for encrypted reasoning, so the journal, not OpenAI, holds the conversation. A response's output items are journaled verbatim, and go back as they came.
- Tool arguments arrive as a JSON string. Ones that don't parse to an object are an error result for the model, and the tool doesn't run.
- Retries belong to the run, and errors are classified as for Claude.

## Testing agents

`@kylewillett/steadfast/testkit` has models that never touch the network, for tests on Troupe's virtual time:

```ts
import { createTestKit } from '@kylewillett/troupe/testkit';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { agent, type RunReport } from '@kylewillett/steadfast';
import { callTool, faultyModel, rateLimited, say, scriptedModel } from '@kylewillett/steadfast/testkit';

const kit = createTestKit();
// The journal's timestamps on the kit's clock too, so nothing reads the wall clock.
const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
const model = faultyModel(
  scriptedModel([callTool('read_log', { service: 'checkout', lines: 50 }), say('The cause is a bad deploy.')]),
  { step: 1, fail: [rateLimited({ retryAfterMs: 2_000 })] },
);
const triage = agent({
  name: 'triage',
  model,
  system: 'You triage production incidents.',
  tools: [readLog],
  persistence,
  clock: () => kit.scheduler.now(),
});

const reporter = kit.probe<RunReport>('desk');
kit.system.spawn(triage.run('incident-4211', { input: 'Checkout is down.', reportTo: reporter.ref }), 'incident-4211');
await kit.settle();
await kit.advance(5_000); // past the 429's backoff
reporter.expectMessage((report) => report.outcome === 'completed');
await kit.shutdown(); // in afterEach: a kit per test
```

- `scriptedModel(script)` answers each call with the next entry, a response or a function of the request, and records every request. It streams each response's text a word at a time, with no delay. A call past the end fails the run, so a test notices. `callTool` and `callTools` build its responses: a call's id defaults to `<name>_<step>_<n>`, with the step it's answered at, so it's unique in the run. Give `id` to name one in a test.
- `faultyModel(inner, faults)` fails chosen steps' first attempts with chosen errors: `rateLimited`, `overloaded`, `timedOut` and `badRequest`.
- Pass the kit's scheduler as the agent's `clock`, so deadlines run on virtual time too. The same seed gives the same run.
- `kit.settle()` runs the kit's actors until they're idle, with no time passing, and `kit.advance(ms)` moves virtual time, firing backoffs, timeouts and deadlines. Neither waits for a promise your test holds, such as `startRun`'s `done` or a `readRun`: settle or advance first, then await it. Code of yours that awaits before it calls `startRun` or `decide`, such as a read of the journal, hasn't reached the run when `settle` returns, so settle and advance until its promise settles. A run waiting on a backoff or an approval's timeout finishes only as you advance.

### A crash, in a test

A crash is the kit shut down while a call is in flight, and a new kit, with new agents and models, on the same persistence. The new run resumes from the journal at the step it was on. A tool that isn't idempotent is never run again, and the model is told it may or may not have run:

```ts
import { createTestKit } from '@kylewillett/troupe/testkit';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { agent, startRun, tool, type Model } from '@kylewillett/steadfast';
import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';

let refunds = 0;
const refund = tool({
  name: 'refund',
  description: 'Refunds an order.',
  input: { type: 'object' },
  run: () => {
    refunds += 1;
    return new Promise<{ refunded: boolean }>(() => undefined); // still going when the process dies
  },
});

let kit = createTestKit();
// The journal outlives the process. Its clock follows whichever kit is current.
const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
const support = (model: Model) =>
  agent({ name: 'support', model, system: 'You help customers.', tools: [refund], persistence, clock: () => kit.scheduler.now() });

startRun(kit.system, support(scriptedModel([callTool('refund', { orderId: 'o-1' })])), 'ticket-7', { input: 'Refund o-1.' });
await kit.settle(); // the refund has started
await kit.shutdown(); // the crash: every actor stops, and the journal stays

kit = createTestKit(); // the next process
const model = scriptedModel([say('The refund may have gone through, so I checked before trying again.')]);
const resumed = startRun(kit.system, support(model), 'ticket-7', { input: 'Refund o-1.' });
await kit.settle();
const report = await resumed.done; // completed, with refunds still 1
// The model's next call heard: "The tool was interrupted and may or may not have run."
```

## Evals on replay

`@kylewillett/steadfast/evals` makes a run that happened once into a test that runs forever, for free. Record any run, scripted or on a real model. Then replay it against a changed agent with no model calls, rehearse it under faults drawn from seeds, and score it in code.

This runs as it is, with no API key. It records the quick start's run, replays it and rehearses it under faults from 100 seeds, then changes what `read_log` returns and replays it again:

```ts
import { createActorSystem } from '@kylewillett/troupe';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { agent, startRun, tool } from '@kylewillett/steadfast';
import { evaluate, record, report, type AgentEnv, type EvalCase } from '@kylewillett/steadfast/evals';
import { callTool, say, scriptedModel } from '@kylewillett/steadfast/testkit';

// The triage agent on the model, persistence and clock it's given, with read_log saying `line`.
function triage(env: AgentEnv, line: string) {
  const readLog = tool({
    name: 'read_log',
    description: 'Read the last lines of a service log.',
    input: {
      type: 'object',
      properties: { service: { type: 'string' }, lines: { type: 'integer' } },
      required: ['service', 'lines'],
      additionalProperties: false,
    },
    idempotent: true,
    run: async ({ service }: { service: string; lines: number }) => [`${service}: ${line}`],
  });
  return agent({
    name: 'triage',
    model: env.model('triage'),
    system: 'You triage production incidents. Find the cause, then say what to do next.',
    tools: [readLog],
    budget: { maxSteps: 30, maxTokens: 200_000, deadlineMs: 15 * 60_000 },
    persistence: env.persistence,
    clock: env.clock,
  });
}
const TIMED_OUT = 'upstream payments timed out after 30000 ms';
const INPUT = 'Checkout is returning 502s.';

// Record a run. This one is scripted. On a real model, it's a run you want to keep. In a test,
// record on the kit, as "Testing agents" does, so time is the kit's and not the wall clock's.
const model = scriptedModel([
  callTool('read_log', { service: 'checkout', lines: 20 }),
  say('Payments is timing out. Roll back its last deploy.'),
]);
const env: AgentEnv = { model: () => model, persistence: inMemoryPersistence(), clock: Date.now };
const system = createActorSystem();
await startRun(system, triage(env, TIMED_OUT), 'incident-4211', { input: INPUT }).done;
const recording = await record([triage(env, TIMED_OUT)], 'incident-4211');
await system.terminate();

// A case: its recording, the agents to replay it against, and a score in code.
const incident = (line: string): EvalCase => ({
  name: '4211',
  input: INPUT,
  recording,
  agents: (env) => [triage(env, line)],
  score: (report) => ({ namesCause: /payments/i.test(report.text) }),
});

// Replay it with no model calls, and rehearse it under faults from 100 seeds.
const rehearse = { seeds: { from: 1, count: 100 } };
console.log(report(await evaluate([incident(TIMED_OUT)], { mode: 'replay', rehearse })));

// Change what the tool returns, and replay it again.
console.log(report(await evaluate([incident('payments timed out after 30 s')], { mode: 'replay' })));
```

The first report's case matched its recording and held on every seed:

```
| case | outcome | namesCause | tokens | rehearsal |
|---|---|---:|---:|---:|
| 4211 | matched | pass | 0 | 100 seeds, 0 failures |

0 failures
```

The second says where the change took the run off its recording, and why:

```
- **4211** left its recording at step 2: read_log returned a different result. It needs recording again, with a live run.
...
1 to record again, 0 failures
```

- **`record(agents, runId)`** returns a run tree's journals, verbatim, and the agents they ran with, as one JSON value to keep beside your tests. Every run journals a hash of its agent, so a recording knows it holds the agent its run ran with ([0015](docs/decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md)). `foldRecording` reads a recorded run back as `readRun` does, with no system at all.
- **`replay(recording, agents)`** runs the current agents on virtual time and answers each model call from the recording while the request matches it. Tools really run, and approvals are decided as recorded. The first step that departs is reported as data and in a sentence: a tool that returns something else, an input the new schema rejects, a tool that's gone or now needs approval, a budget the run would break. A changed system prompt, tool description or model stops it too, since the model was never asked that request, unless `assume` says to carry on. Replay never guesses what a model would say ([0016](docs/decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md)).
- **`rehearseRun({ recording, agents })`** is a scenario for Troupe's Rehearsal (`@kylewillett/troupe/rehearsal`). Each seed draws a plan of faults: process kills, a slow or failing journal and drifting clocks, and on the model and tools, rate limits, overloads, hangs, cut-off streams and crashes. Every seed's history is checked against `INVARIANTS`, which include that the run ends as recorded, that no model call is made twice for one step, that a tool that isn't idempotent has its effect at most once, and that budgets and approvals hold. A failure is shrunk to the fewest faults that still break it, with one line that replays it exactly ([0017](docs/decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md)).
- **`evaluate(cases, options)`** runs a set of cases and scores them with your code. `mode: 'replay'` makes no model calls, and with `rehearse` it rehearses each case too. `mode: 'live'` runs each case on a real model as a durable run tree, so a killed eval resumes, and returns a new recording for each case. `compare(before, after)` gives each score's paired difference with a 95% interval, and the cases that regressed. `report(results)` renders results as Markdown, misses first. There's no LLM judge, and only a person running a live eval ever calls a model ([0018](docs/decisions/0018-evals-score-with-code-and-compare-paired.md)).

The incident-triage example has three recorded cases. `npm run example:eval` replays and rehearses them under 200 seeds each, `-- --change round-metrics` changes a tool, and `-- --plant retry-unsafe-tool` plants a bug for the rehearsal to find. The [evals page](https://steadfast.kylewillett.com/evals/) runs the same rehearsal in your browser, seed after seed.

## Runs across nodes

`@kylewillett/steadfast/cluster` spreads one agent's runs across a cluster of Node processes, on Troupe's cluster sharding. From any node you can start a run, follow it, decide its approvals and cancel it, without knowing which node it's on. When a node dies, its runs come back on the others, recovered from their journals, and carry on from the step each was on.

### Quick start

This runs as it is, with no API key: three nodes in one process, on Troupe's in-memory network. Node 1 starts 30 runs, and while they read logs, node 3 leaves, as it would for a deploy:

```ts
import { createActorSystem, realScheduler } from '@kylewillett/troupe';
import { inMemoryNetwork, inMemoryShardStore, joinCluster } from '@kylewillett/troupe/cluster';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { agent, tool, type Model } from '@kylewillett/steadfast';
import { shardRuns } from '@kylewillett/steadfast/cluster';
import { callTool, say } from '@kylewillett/steadfast/testkit';

// A log that takes a second to read, so runs are in the middle of a call when a node leaves.
const readLog = tool({
  name: 'read_log',
  description: 'Read the last lines of a service log.',
  input: {
    type: 'object',
    properties: { service: { type: 'string' } },
    required: ['service'],
    additionalProperties: false,
  },
  idempotent: true,
  run: async ({ service }: { service: string }) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return [`${service}: upstream payments timed out after 30000 ms`];
  },
});

// Scripted by step, so a run gets the same answers on whichever node it's on.
const model: Model = {
  name: 'scripted',
  call: async (request) =>
    request.transcript.length === 1
      ? callTool('read_log', { service: 'checkout' })
      : say('Payments is timing out. Roll back its last deploy.'),
};

const triage = agent({
  name: 'triage',
  model,
  system: 'You triage production incidents. Find the cause, then say what to do next.',
  tools: [readLog],
  budget: { maxSteps: 10 },
  // One journal for every node, as nodes share Postgres.
  persistence: inMemoryPersistence(),
});

// Three nodes in one process. On three machines, each would have tcpTransport and Postgres.
const network = inMemoryNetwork({ scheduler: realScheduler() });
const shards = inMemoryShardStore();
const seeds = ['node-1', 'node-2', 'node-3'];
function startNode(address: string) {
  const cluster = joinCluster(createActorSystem({ name: address }), {
    name: 'incidents',
    transport: network.transport(address),
    seeds,
    shards,
    // How long the first seed waits for the others before it forms the cluster alone. Default 5 s.
    seedTimeoutMs: 500,
  });
  // Handles renew their watch on a run every third of watchMs, which is how a run that moved
  // finds them again. Default 30 s.
  return { cluster, runs: shardRuns(cluster, triage, { watchMs: 3_000 }) };
}
const [node1, node2, node3] = [startNode('node-1'), startNode('node-2'), startNode('node-3')];
const nodes = [node1, node2, node3];
await Promise.all(nodes.map((node) => node.cluster.whenUp));

// Start 30 runs from node 1. Each goes to whichever node holds its shard.
const handles = Array.from({ length: 30 }, (_, i) =>
  node1.runs.start(`incident-${String(i + 1)}`, { input: 'Checkout is returning 502s.' }),
);

// Half a second in, node 3 leaves. Its runs finish reading their logs, then carry on elsewhere.
await new Promise((resolve) => setTimeout(resolve, 500));
await node3.cluster.leave();

const reports = await Promise.all(handles.map((handle) => handle.done));
const completed = reports.filter((report) => report.outcome === 'completed').length;
console.log(`${String(completed)} of ${String(reports.length)} completed`); // 30 of 30 completed
await Promise.all(nodes.map((node) => node.cluster.system.terminate()));
```

About a third of the runs are on node 3 when it leaves. Each one finishes its `read_log` call before it moves, so nothing is cut off or made again, and its next model call is made on node 1 or node 2, from its journal. Every handle hears its run's report, wherever the run finished. The whole script takes about a second.

- **`shardRuns(cluster, agent, options?)`** hosts an agent's root runs on this node, as Troupe sharded entities: one entity type per agent, `run-<agent name>` by default, and each run an entity named by its run id. Call it on every node, with the same `type` and `shardCount`, and with `host: false` on a node that only routes, such as a web server. Runs are remembered, so a shard that lands on a node starts its runs at once, with nobody sending them anything. A run's sub-runs are its children, so its whole tree lives on one node and moves with it ([0020](docs/decisions/0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)).
- **A run id is an actor name** there: 1 to 64 letters, digits, `.`, `_`, `~` or `-`. Any other throws a `TypeError` at once.
- **`runs.start(runId, { input })`** starts a run from any node, or follows it if it has started already with the same input. It returns a handle with `done`, `decide` and `cancel`, as `startRun`'s does. `runs.follow(runId)` follows a run started elsewhere. `runs.decide(decision)` and `runs.cancel(runId, reason)` reach a run, or a sub-run, through its root. Messages between nodes are delivered at most once, so each of these asks again until it's answered, and each is safe to repeat. A `start` with a different input rejects `done` with a `RunConflictError`.
- **Handles follow a run by a watch they renew,** so the run's next incarnation, on another node, finds them again. Progress and the report reach each handle at most once, and any events it missed are read from the journal ([0021](docs/decisions/0021-callers-follow-a-run-by-a-watch-they-renew.md)).
- **A graceful leave interrupts nothing.** When a run's shard moves, by `cluster.leave()` or a rebalance, the run starts nothing new, lets its tree's calls in flight finish, for `handoffMs` at most (30 s), and then moves ([0022](docs/decisions/0022-a-run-being-handed-off-finishes-its-calls-in-flight.md)). After a kill, its runs come back once their shards' leases run out, and calls in flight are treated as after any crash: a model call is made again, an idempotent tool runs again with the same key, and a tool that isn't idempotent never runs twice ([0003](docs/decisions/0003-unfinished-steps-retry-only-when-safe.md)).
- **Counting every run's outcome.** `runStarted` and `runFinished` carry the tag `RUN_TAG`, `steadfast.run`, so a Troupe projection on it hears every run start and finish, across every node, durably, without asking any run anything. Journals written before 0.4.0 have no tags.
- **Rehearsed across nodes.** `/evals`'s `rehearseRun` takes `nodes: 3`, starts copies of a recorded run from a client that hosts nothing, and checks `CLUSTER_INVARIANTS` beside milestone 4's, over every run on every node: one live instance of each run, every report reaching its handle, a killed node's runs back elsewhere within a lease, and a graceful leave cutting off no call ([0023](docs/decisions/0023-runs-are-rehearsed-on-three-nodes.md)).

### The demo in Docker

This needs Docker and Node 22.18 or later, and no API key:

```bash
npm run cluster:up
```

It builds an image from your checkout, starts Postgres, three nodes and a dispatcher in Docker Compose ([docker-compose.cluster.yml](docker-compose.cluster.yml)), and follows their log in plain words. Every process is [examples/cluster/](examples/cluster/), set by its environment. The dispatcher opens 3,000 incident runs, 20 a second. They're the incident-triage agent on scripted models paced like real ones, one to four seconds a call. An on-call bot approves each page. Every 10 seconds the log says how far the runs have got and which node is working on how many.

In another terminal, kill a node while runs are working:

```bash
docker compose -f docker-compose.cluster.yml kill node-2
```

About a third of the runs go quiet. node-2 stops answering heartbeats, and once its shards' leases run out, about 10 s after the kill, its runs carry on on node-1 and node-3 from their journals. The log says how many moved, and how long after their last call on node-2. Start it again, and runs move back to it between their steps:

```bash
docker compose -f docker-compose.cluster.yml start node-2
```

Stop a node gracefully, as a deploy would:

```bash
docker compose -f docker-compose.cluster.yml stop node-3
```

Its runs finish the calls they're making, then are handed off, and carry on elsewhere a moment later. When every run has finished, the dispatcher's tally says how many runs worked on each node, how many model calls the kill cost, and that no page went out twice. The calls made again are the ones the kill cut off. The graceful stop adds none, which `npm run test:cluster` checks. `npm run cluster:logs` follows the log again, and `npm run cluster:down` removes everything.

This is from `npm run cluster:smoke`, which does all three with 1,200 runs, 30 a second:

```
  10.0s  248 of 1,200 runs started, 0 finished. Working: node-1 101, node-2 51, node-3 96.
  10.0s  node-2 stopped answering heartbeats. Its runs have gone quiet.
  15.8s  node-2 is back, as a new incarnation. Runs will move to it, between their steps.
  18.2s  node-3 is leaving gracefully: its runs finish the calls they’re making, then move.
  20.0s  51 runs from node-2 carried on from their journals on node-1 and node-3, a median 9.8 s after their last call on node-2.
  20.0s  11 runs from node-3 were handed off to node-2 between steps, a median 4.1 s after their last call there.
  22.1s  node-3 has handed off its runs, and stopped.
  ...
  71.6s  All 1,200 runs have finished: 1,200 completed.
  71.6s  Runs that worked on each node, counting a run once on every node it moved to: node-1 698, node-2 597, node-3 251.
  71.6s  Kills cost 51 model calls made again, the ones in flight, and 0 tool calls that are safe to repeat.
  71.6s  1,200 pages went out, and none twice.
```

`RUNS`, `START_RATE` and `APPROVE_MS` set the dispatcher's runs, starts a second and the bot's delay, as in `RUNS=600 npm run cluster:up`.

### What a failover costs

Measured with `npm run cluster:numbers`: three nodes and a dispatcher as processes on one machine, on TCP and Postgres 18, with the default leases of 10 s. Each of 20 rounds started 1,000 runs, killed one node with `kill -9` once they'd all started, and waited for every run to finish. These are the medians over the 20 kills, on an Apple M5 Pro with Troupe 1.4.0:

| | Node 22 | Node 24 | Node 26 |
| --- | ---: | ---: | ---: |
| From the kill until the last call it cut off is made again elsewhere | 9.7 s | 9.4 s | 8.6 s |
| Slowest of the 20 | 11.1 s | 11.3 s | 11.5 s |
| The killed node's runs resuming, first to last | 0.35 s | 0.39 s | 0.27 s |
| Model calls started in the busiest second after a kill | 608 | 622 | 622 |
| Runs one dispatcher starts a second | 588 | 641 | 643 |

Over 60,000 runs and 60 kills, every run completed. A kill cost the model calls in flight, one for nearly every run on the node, since almost all were waiting on the model, plus about 1% that had answered but weren't journaled yet. No page went out twice, no run's incarnations overlapped in its journal, and nothing logged a `JournalConflictError`. Failover is the lease: a killed node's shards are free once their leases run out, and a shorter lease fails over sooner, at the cost of more renewals. [0024](docs/decisions/0024-what-failover-costs-measured-with-real-processes-on-postgres.md) has every column, how each was measured, and how to read them.

On every push, CI runs `npm run test:cluster`, the same processes on Postgres with the default timings. It checks that 1,000 runs survive a `kill -9` of the busiest node, with its calls made again elsewhere within 15 s, and that a graceful stop makes no call twice and interrupts none. It also runs the Docker demo end to end with `npm run cluster:smoke`.

## How it compares

Durable agents are a crowded space. Steadfast's angle: a run is an actor with a journal, its steps are supervised children that fail alone, it's a library with no server or platform to adopt, and the model's responses are journaled verbatim, so a run can be read back exactly. Each row was checked against each project's own docs on 2026-11-28, and [How Steadfast works](https://steadfast.kylewillett.com/how-it-works/#others) carries the same table.

| Project | What it is | How Steadfast differs |
| --- | --- | --- |
| [Vercel Workflow SDK](https://workflow-sdk.dev/docs/ai) | Durable, retryable steps for TypeScript, with WorkflowAgent for AI SDK agents | Steps in a workflow, not a supervision tree. Runs on Vercel, or on a self-hosted World such as Postgres |
| [Cloudflare Agents and Workflows](https://developers.cloudflare.com/workflows/get-started/durable-agents/) | Durable agents on Workers and Durable Objects | Runs on Cloudflare's platform |
| [Temporal](https://docs.temporal.io/ai) | Durable execution, with integrations for agent SDKs | A general workflow engine, not an agent runtime. Needs a Temporal Service, self-hosted or Temporal Cloud |
| [DBOS](https://docs.dbos.dev/integrations/vercel-ai) | Durable execution as a library on Postgres, with an AI SDK integration | The closest in spirit. Workflows and steps rather than actors, on Postgres only in TypeScript. Its dashboard, Conductor, is a paid service |
| [Orkes Conductor Agents (formerly Agentspan)](https://docs.conductor-oss.org/quickstart/first-agent.html) | Open-source durable agent runtime | Compiles agents into workflows on the Conductor engine, which you run or Orkes hosts |
| [Dapr Agents, Diagrid Catalyst](https://docs.dapr.io/developing-ai/dapr-agents/dapr-agents-introduction/) | Durable agents on Dapr Workflows: Dapr Agents in Python, and Catalyst for other frameworks | Built on the Dapr runtime: run its sidecar yourself, or use Diagrid's hosted Catalyst |
| [LangGraph JS, Mastra](https://docs.langchain.com/oss/javascript/langgraph/checkpointers) | Agent frameworks with checkpoints and resume | Frameworks first, durability second: retries per step but no supervision tree, and replay calls the model again |

## Development

```bash
npm run lint
npm run typecheck      # the editor config, then the build config with no Node types
npm test
npm run coverage       # 90% lines on src/
npm run build
npm run example:check  # every path of the example, crashes, approvals and cancelling included, against dist/
npm run example:eval   # the example's cases, replayed and rehearsed under 200 seeds each, against dist/
npm run check:package  # what npm users get: the tarball's files, publint and attw, after a build
npm run smoke -- <version or .tgz>  # both quick starts from npm or a tarball, on Node 22, 24 and 26, in Docker
docker compose -f docker-compose.test.yml up -d --wait  # Postgres for the next two
npm run test:cluster   # three nodes and a dispatcher as processes on Postgres: a kill -9 and a graceful stop
npm run cluster:numbers -- --kills 20 --runs 1000  # what a failover costs, measured
npm run cluster:up     # the cluster demo in Docker; cluster:down removes it
npm run cluster:smoke  # the demo end to end: a kill, a restart and a graceful stop
```

Releases are published from CI when a `v*` tag is pushed, with provenance ([0014](docs/decisions/0014-publish-from-ci-with-provenance.md)).

## Licence

MIT
