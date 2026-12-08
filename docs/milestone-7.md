# Milestone 7: Long runs: context management

Source: [roadmap](roadmap.md), Milestones → 7, added when milestone 6 was done. Carries milestone 2's open question 6, which [0028](decisions/0028-what-1-0-promises.md) settled as "after 1.0, a milestone of its own", and which milestone 2 said needed the evals to measure it. The first minor version under 0028's promise, so everything here is additive: a new event, a new progress type, a new divergence kind and new options, each in an open union or optional. Open questions 1 to 11 answered in spec review on 2026-12-04, each as recommended.

## Outcome

A run that would outgrow its model's context window keeps going. When the transcript nears a size the agent sets, the run summarizes it in a supervised step, journals the summary as an event, and carries on from the summary. A crash during that step resumes as any step does, replay answers it from the recording, and the rehearsal checks it under faults. For Claude, the Anthropic adapter can also turn on the API's own compaction and context editing instead, with their blocks journaled verbatim. An eval measures what compaction costs and keeps, so the default is chosen from numbers rather than guessed.

**Demo at the end:**

```bash
npm install @kylewillett/steadfast@1.1
```

and the README's "Long runs" quick start runs an agent through a hundred tool calls on a scripted model with a small `compactAt`, compacts twice, crashes during the second compaction, resumes and finishes. The run view on the demo site marks each compaction on the timeline. `npm run example:eval -- --case long-investigation` compares the case with and without compaction: tokens, steps and outcome.

## Scope

In scope:

- **Compaction in the run:** an agent option that sets when, a summarizing step run in a supervised child, a `transcriptCompacted` event, the fold, budgets, progress, and recovery
- **Replay, rehearsal and journals:** replay answers a compaction from the recording, a divergence kind for one that moved, an invariant, and fixtures for compacted runs
- **Provider-side context management in the Anthropic adapter:** server-side compaction and context editing as adapter options, with their blocks journaled and resent as they came ([0010](decisions/0010-adapters-apply-their-providers-resend-rules.md))
- **Measuring it:** a long case in the incident-triage example, recorded, replayed and compared with and without compaction
- **The run view, the README, `llms.txt` and TSDoc**
- **1.1.0** on npm, after your approval of the tag

Out of scope:

| Item | Where |
| --- | --- |
| Clearing old tool results in Steadfast's own transcript, provider-neutral | Not planned (open question 5). On current Claude models an edit to earlier turns invalidates every later thinking block, and Steadfast never rewrites a response's blocks (0010). The Anthropic adapter's context editing does it server-side, where it isn't an edit |
| Keep-tail compaction: a summary of older turns plus recent turns verbatim | Not planned (open question 5), for the same reason: the kept turns' thinking was made with the full history before it |
| Anthropic's compaction on demand (`compact-2026-09-04`), which T3 found: a request that returns only a summary block, sent first in later requests in place of what it summarized | Not planned unless T4's numbers give a reason ([0032](decisions/0032-provider-side-context-management-is-an-adapter-option.md)). Its block replaces turns, which isn't 0031's transcript, but it could write 0031's summary on Claude |
| Memory across runs, retrieval, a scratchpad tool | After this milestone, if anyone needs it. A tool can do it today |
| Approving with changes, who may decide, a tool that finishes a run, nudges and a last turn, retrying a tool's failure, a streamed preview of declined text, telling watchers a run is moving | After 1.0, each a minor version of its own (open question 8) |
| Two versions in one cluster, Audition in CI, mutation testing on the adapters | Milestone 6's stretch goals, still open |

Design for these without building them:

- **Runs that never compact don't change.** With no `context` option, a run journals and does exactly what 1.0.0's did. 1.0.0's fixtures fold and resume, the example's recordings replay unchanged, and the rehearsal's history hashes stay the same, apart from the version `runStarted` journals.
- **The summary is the run's.** It's journaled before the run acts on it ([0001](decisions/0001-a-run-is-a-persistent-actor.md)), so replay, `readRun` and a follower on another node all see the same transcript, and nothing depends on a provider keeping state between calls.

## Design

### When a run compacts

```ts
const analyst = agent({
  name: 'log-analyst',
  model,
  system: 'You read service logs and say what they show. Quote the lines that matter.',
  tools: [readLog, grepLogs],
  context: { compactAt: 120_000 },
  persistence,
});
```

`context.compactAt` is a count of input tokens. Before each model call, the run looks at the last response's journaled `usage`: its `inputTokens` and `outputTokens`, the size of the transcript that call saw plus what it added. If they reach `compactAt`, the run compacts before it calls the model again (open question 3). The count comes from the journal, so a replay or a resumed run compacts at the same step, and nothing is estimated from text, which would differ between tokenizers.

A run never compacts in the middle of a tool round. It compacts only when the next thing it would do is call the model: after a step's tool results are all journaled, never while a call or an approval is waiting. That's also the boundary Anthropic's docs ask for, since an assistant turn waiting on its tool results must go back with its thinking intact.

`compactAt` must be a positive integer, and `context` without it throws when the agent is made. There's no default: an agent that sets nothing never compacts (open question 11).

### The compaction step

Compaction is a model call, so it runs in a supervised child, as every model call does ([0002](decisions/0002-steps-run-in-supervised-children.md)). Its request is the run's own: the agent's system prompt and tools, the transcript as it stands, and one more user turn that asks for the summary. Keeping the system prompt, tools and transcript the same makes the request a prefix match of the call before it, so a cached provider reads the transcript from cache. The turn asking for the summary says what to keep: the task as given, what's been found and where, what's been tried and failed, decisions and their reasons, open questions, and the next step. It ends by saying not to call a tool. A response that calls one anyway is a failed attempt, and retried within `maxAttemptsPerStep` (open question 4 covers a separate summarizer model).

Its result is journaled as one event:

```ts
{
  type: 'transcriptCompacted';
  step: number;          // the step the run was about to take
  summary: string;       // the summary's text
  response: ModelResponse;  // verbatim, as every response is (0010)
  replaced: number;      // how many turns the summary replaces
}
```

The fold replaces the transcript with one user turn: the run's input, then the summary, marked as a summary of the work so far (open question 2). Nothing before it is sent again: no earlier turns, and none of their thinking. That's Anthropic's "simple compaction", the one client-side shape their history-editing check accepts, and it needs nothing from any adapter, so a structurally typed model of the user's own works with it unchanged.

A run can compact many times. Each later summary is made from a transcript that starts with the one before it.

### Budgets, progress and failures

- The summarizing call's usage counts toward the run's `usage` and `treeUsage`, and so toward `maxTokens`.
- It isn't a step for `maxSteps`, which counts the model's turns on the task (open question 7). It has attempts as a step does, `maxAttemptsPerStep` of them.
- A compaction that fails every attempt fails the run with `failed`, as a model step that fails does, and its error says it was compacting.
- `RunProgress` gains `compacting`, sent when the call starts, so a UI can say why the run is quiet. A follower and a run's watchers skip it if they're on an older version, as they do any progress type they don't know.
- A crash during compaction resumes and compacts again, since nothing was journaled. A model call is safe to repeat.

### Replay and the rehearsal

- **Replay** answers a compaction call from the recording, as it answers any model call: while the request matches. A changed agent that would compact at another step, or not at all, departs with a new `Divergence` kind, `compaction`, whose sentence says which step each compacted at. `assume` can carry on past it, since the summary is what the run went on with.
- **The rehearsal** draws its step faults on the compaction call too: errors, timeouts and kills during it. A new invariant, `compactsCleanly`, checks that a run never compacts while a tool round is open, that every compaction's turns-replaced count matches the fold, and that the transcript after one starts with its summary. It joins `INVARIANTS`, which is open.
- **Recordings** carry `transcriptCompacted` like any event, so a recording made on 1.1 replays on any later 1.x. One made on 1.0 has none, and replays as before.

### Provider-side context management

Anthropic's API can manage context itself, in beta, and on current models it's the one way to drop old tool results without invalidating later thinking: it edits its own copy of the conversation, not the one sent, so it isn't counted as an edit. The Anthropic adapter takes it as an option:

```ts
anthropicModel({
  client,
  model: 'claude-sonnet-5-5',
  contextManagement: {
    compact: { trigger: 150_000 },     // server-side compaction
    clearToolResults: true,            // context editing: old tool results
  },
});
```

The adapter adds the betas and `context_management` to each request. The response's `compaction` blocks come back in `raw`, are journaled verbatim, and go back to the API as they came, as 0010 requires. The run's transcript is still everything, and the adapter maps it whole: the API drops what a compaction block replaced. So nothing in the run, the journal or replay changes, and a run can use this, Steadfast's own compaction, or neither.

The beta names and shapes above are from Anthropic's API reference as of December 2026: compaction under `compact-2026-01-12`, with a default trigger of 150,000 tokens, and context editing's `clear_tool_uses_20250919` under `context-management-2025-06-27`. T3 checks each against the live docs before it builds anything, and the option's TSDoc names the betas, since a beta can change. The OpenAI adapter gets the same only if OpenAI's Responses API has an equivalent that keeps the request append-only, which T3 checks too (open question 10).

### Measuring it

The incident-triage example gains a case, `long-investigation`: an incident whose cause is buried, so the analyst reads many logs before it finds it, with tool results long enough that a small `compactAt` triggers twice. It's recorded with scripted models, so CI replays and rehearses it for free. The eval harness runs it with and without compaction and reports tokens, steps and outcome with `compare`'s paired intervals.

Scripted models can't show whether a summary kept what the task needed, so a live comparison on a real model does (open question 9). Its numbers go in the record that settles the summary prompt and whether compaction is worth a default.

### Journals across versions

A run that compacts journals an event 1.0.0 doesn't know, so 1.0.0 refuses its journal, naming both versions, as 0027 says a reader must. Every 1.1 still folds and resumes every 1.0.0 fixture, which `test/journals.test.ts` checks. `scripts/journal-runs.ts` gains runs that compact: finished after a compaction, and stopped mid-compaction. They're recorded into `unreleased/` from `dist/` until 1.1.0 is on npm, when the release records `1.1.0/` and removes it, as AGENTS.md's release steps say. `RunState` gains the count of compactions, so the run's snapshots move to version 6, and a version-5 snapshot is skipped once.

## Tasks

Do these in order, except T3, which can run any time after T1. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. Compaction in the run | Done | 118655d |
| T2. Replay, the rehearsal and journals | Done | e87c373 |
| T3. Context management in the Anthropic adapter | Done | 4441c4e |
| T4. The long case, and what compaction costs | Done | c573c83 |
| T5. The run view and the docs | Done | 326f4e8 |
| T6. 1.1.0 | Done | 6f3a874 |

### T1. Compaction in the run

Write [0031](#decision-records).

- `AgentOptions.context`, checked when the agent is made
- The compaction step in a supervised child, `transcriptCompacted`, its fold, and the snapshot version
- Budgets, the `compacting` progress type, recovery, and the error for a compaction that fails
- The API reports for the new types, and `test/package.test.ts`'s lists

**Done when:**

- [x] A run with `compactAt` compacts at the first model call where the last response's usage reaches it, and a test shows the step
- [x] A run never compacts with a tool call or an approval open, shown with a step whose tools finish out of order and one that waits on an approval
- [x] The next request's transcript is one user turn with the input and the summary, and nothing before it, and a test reads the request a scripted model saw
- [x] A crash during compaction resumes, compacts again and finishes, with no tool run twice
- [x] The summarizing call's usage counts toward `maxTokens`, isn't a step for `maxSteps`, and retries within `maxAttemptsPerStep`. A response that calls a tool is a failed attempt
- [x] A run with no `context` journals exactly what 1.0.0's does: the example's recordings and the rehearsal's hashes don't change
- [x] Invalid `context` options throw when the agent is made
- [x] `npm run mutate -- --target fold` keeps its floor, and each new survivor is killed or in 0029's table

### T2. Replay, the rehearsal and journals

Write [0034](#decision-records), added during the task.

- Replay of compaction calls, and the `compaction` divergence
- Step faults on the compaction call, and `compactsCleanly`
- Compacted runs in `scripts/journal-runs.ts`, recorded into `unreleased/`

**Done when:**

- [x] A recording with compactions replays to the same end, with no model calls
- [x] An agent with another `compactAt` diverges with `compaction`, and `assume` carries on past it
- [x] Seeds 1 to 1,000 of a compacting case pass every invariant on one node and three, and a run planted to compact mid-round fails `compactsCleanly`
- [x] Every 1.0.0 fixture still folds and resumes, and the new `unreleased/` fixtures do too
- [x] `npm run mutate -- --target invariants` keeps its floor

### T3. Context management in the Anthropic adapter

Write [0032](#decision-records).

- Check the betas and request shapes against Anthropic's live docs, and OpenAI's Responses API for an equivalent
- `AnthropicModelOptions.contextManagement`, mapped into each request with its betas
- Compaction blocks journaled verbatim and resent as they came, citing the docs' rule

**Done when:**

- [x] A request with each option carries the betas and `context_management` the docs give, on recorded responses
- [x] A response with a `compaction` block is journaled verbatim, and the next request sends it back unchanged
- [x] A transcript with a compaction block maps the same on every later call, so the cached prefix holds
- [x] The OpenAI adapter has the equivalent, or 0032 says why it doesn't

### T4. The long case, and what compaction costs

Write [0033](#decision-records).

- `long-investigation` in the incident-triage example, recorded with scripted models
- `npm run example:eval -- --case long-investigation`, with and without compaction
- The live comparison, if open question 9 says so

**Done when:**

- [x] The case is recorded, and CI replays and rehearses it
- [x] The eval reports tokens, steps and outcome with and without compaction, with paired intervals
- [x] 0033 has the numbers, the summary prompt they settled, and whether compaction gets a default

### T5. The run view and the docs

- The run view marks each compaction on the timeline and opens its summary
- A "Long runs" section in the README, and `llms.txt`'s, with their code typechecked and run
- TSDoc on every new export, with what `compactAt` counts and what isn't sent again, and what a compaction costs and when it pays, as [0033](decisions/0033-what-compaction-costs-and-keeps.md) found

**Done when:**

- [x] The run view shows a compacted run's timeline, and a Playwright test opens a summary
- [x] The README's quick start runs in `test/readme.test.ts` and in the smoke test
- [x] `llms.txt` covers compaction, and its code runs

### T6. 1.1.0

- The changelog, the version, and the release steps in AGENTS.md
- Tag, publish and smoke from npm, after your approval of the tag, record `1.1.0/`, and deploy the site

**Done when:**

- [x] The changelog lists every change, and the API reports changed only by addition
- [x] After your approval in chat, `v1.1.0` is tagged and published with provenance
- [x] `test/fixtures/journals/1.1.0/` is recorded from npm, and `unreleased/` is gone
- [x] The deployed site passes the Playwright suite

## Stretch goals

Only after T6, and only if the milestone is otherwise done.

- **An Audition task on a long run,** to see whether agents with only the package find `context` and set it sensibly. Done: task 7, and round three in [0030](decisions/0030-audition.md). Every run found `context` and set it from the window. What they got wrong was testing a long run, which questions 12 and 13 take on.
- **Compaction for a sub-run's report,** so a parent hears a summary of a long sub-run rather than its last text, if T4's case shows a parent needs it.

## Definition of done

- [x] T1 to T6 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `coverage`, `build` and `check:package` all pass, locally and in CI, and so do the Playwright job, `example:eval`, `test:histories`, `test:cluster` and `cluster:smoke`.
- [x] Line coverage is at least 90% for `src/`, and the fold and the invariants keep their mutation floors.
- [x] A run that doesn't set `context` journals and does what 1.0.0's did.
- [x] Every 1.0.0 fixture folds and resumes, and 1.1.0's are in the repo.
- [x] The API reports changed only by addition.
- [x] `@kylewillett/steadfast` 1.1.0 is on npm with provenance.
- [x] Records 0031 to 0034 are Accepted, each with its evidence.

## Decision records

This milestone adds these, as Proposed, and accepts them once their tests pass. Read [0001](decisions/0001-a-run-is-a-persistent-actor.md), [0002](decisions/0002-steps-run-in-supervised-children.md), [0010](decisions/0010-adapters-apply-their-providers-resend-rules.md), [0016](decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md), [0027](decisions/0027-each-releases-journals-are-fixtures.md) and [0028](decisions/0028-what-1-0-promises.md) first.

| # | Decision | Task |
| --- | --- | --- |
| [0031](decisions/0031-a-run-compacts-its-own-transcript.md) | A run compacts its own transcript in a supervised step, journals the summary, and sends nothing from before it | T1 |
| [0032](decisions/0032-provider-side-context-management-is-an-adapter-option.md) | Provider-side context management is an adapter option, and its blocks are journaled and resent as they came | T3 |
| [0033](decisions/0033-what-compaction-costs-and-keeps.md) | What compaction costs and keeps, measured on a recorded long case and a live one | T4 |
| [0034](decisions/0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own.md) | Replay and the rehearsal treat a compaction as a model call of its own | T2 |

## Open questions

1. **Steadfast's own compaction, the provider's, or both.** Options: (a) only Steadfast's, provider-neutral and journaled; (b) only the Anthropic adapter's, passing the API's through; (c) both, independent of each other. Recommendation: (c). Steadfast's works on every model, a user's own included, and keeps the run's transcript in the journal, where replay and a follower can see it. Anthropic's is the only way to clear old tool results on current Claude models without invalidating later thinking, and costs Steadfast an option and a mapping.

   *Answer (spec review, 2026-12-04): (c), both, independent of each other.*

2. **How the summary sits in the transcript.** Options: a `user` turn with the input and the summary; or a new `Turn` role, `summary`, that each adapter maps. Recommendation: a `user` turn. Every adapter and every model of a user's own already handles one, the event says it was a summary, and `Turn` stays as it is. A new role would reach a user's own model as a role it doesn't know.

   *Answer (spec review, 2026-12-04): a `user` turn with the input and the summary. `Turn` doesn't change.*

3. **What triggers it.** Options: the last response's journaled usage; counting the transcript's tokens with a provider's count endpoint before each call; or a count of turns. Recommendation: the journaled usage. It's free, exact for the model that answered, and the same on replay. A count endpoint is a network call, so it would be a step of its own, and a turn count says nothing about size.

   *Answer (spec review, 2026-12-04): the last response's journaled usage.*

4. **Which model summarizes.** Options: the agent's own, with its system prompt and tools, so the request reads from cache; or a `context.summarizer` of its own, such as a cheaper model. Recommendation: the agent's own, with `summarizer` as an option. The cached prefix makes the agent's own cheaper than it looks, and a summary written by the model that did the work knows what mattered. A separate summarizer can't read the cache, and on Claude it can't read the agent's thinking.

   *Answer (spec review, 2026-12-04): the agent's own model, with `context.summarizer` as an option.*

5. **Keep-tail compaction, and clearing old tool results.** Should Steadfast keep the last few turns verbatim after a summary, or blank out old tool results itself? Recommendation: neither. On current Claude models each is an edit to history that makes every later thinking block a 400 for new accounts, and Steadfast would have to strip thinking from responses it journals verbatim, which 0010 forbids. Summary-only compaction, and the adapter's server-side editing, do what they would without either problem.

   *Answer (spec review, 2026-12-04): neither. Summary-only compaction, and the adapter's server-side editing.*

6. **Compaction and sub-runs.** Each run compacts its own transcript, with its agent's own `context`. Should a parent's `context` reach its sub-runs? Recommendation: no. A sub-run's agent is its own, and its options say what it does. A parent hears a sub-run's report, not its transcript, so a parent's size doesn't depend on its sub-runs'.

   *Answer (spec review, 2026-12-04): no. Each sub-run compacts with its own agent's `context`.*

7. **Does compaction count as a step?** Recommendation: not for `maxSteps`, which a user sets for the model's turns on the task, and a run near its limit shouldn't lose a turn to housekeeping. Its tokens count toward `maxTokens`, so it can't run unbounded.

   *Answer (spec review, 2026-12-04): not a step for `maxSteps`. Its tokens count toward `maxTokens`.*

8. **Any of the small after-1.0 features in this milestone?** Options: none; or the oldest, retrying a tool's failure (milestone 1's open question 7). Recommendation: none. Each is a minor version of its own, and keeping this milestone to one feature keeps its release notes, its records and its divergence kinds about one thing.

   *Answer (spec review, 2026-12-04): none. Each is a minor version of its own.*

9. **A live comparison.** Options: one live comparison on Claude Haiku 5.5, the long case with and without compaction, three runs each, after your approval of the spend; or scripted models only. Recommendation: the live comparison, which should cost a few dollars. Scripted models show compaction happens and resumes, but only a real model shows whether a summary kept what the task needed, which is what decides the summary prompt.

   *Answer (spec review, 2026-12-04): the live comparison on Claude Haiku 5.5, three runs each with and without compaction. Its spend is approved in chat before T4 runs it.*

10. **OpenAI's adapter.** OpenAI's Responses API has context features of its own, which T3 checks against its live docs. Recommendation: map one only if it keeps the request as the run's transcript, append-only, and its state comes back in the response to be journaled. Anything kept only on OpenAI's side would make a run depend on state outside its journal, which 0001 rules out. If none fits, the OpenAI adapter gets nothing, and Steadfast's own compaction covers it.

   *Answer (spec review, 2026-12-04): map an OpenAI feature only if the request stays the run's transcript, append-only, with its state in the response. Otherwise the OpenAI adapter gets nothing.*

11. **A default.** Options: off unless `compactAt` is set; or on, at a size such as 150,000 tokens. Recommendation: off. Turning it on by default would change what runs do in a minor version, and a model's window and cost per token vary too much for one number to suit every agent. T4's numbers may make the case for a recommended value in the TSDoc.

   *Answer (spec review, 2026-12-04): off unless `compactAt` is set.*

12. **Troupe's `settle` on a long run.** Audition's round three ([0030](decisions/0030-audition.md)) had every agent's first test of a 500-page run throw `SettleTimeoutError` from one `kit.settle()`. One settle runs about 250 steps before its cap of 1,000 event-loop ticks. The error says "0 actor(s) still busy … is one awaiting a promise that never settles?" while bounded pipes are still running and the run is making progress, so two agents took it for the cap misfiring. The guide's `until` now settles again on the error, which works around it in tests. But the message is Troupe's, so per AGENTS.md this is raised with Troupe, not fixed here. Recommendation: Troupe's message says when the work still running is bounded pipes and they're making progress, and either the cap counts ticks without progress, or `settle` takes a `maxTicks`.

   *Answer (2026-12-07): fixed in Troupe for its next minor, not here ([its 0056](https://github.com/Fours/troupe/blob/main/docs/decisions/0056-settle-says-whether-it-was-making-progress.md)). `createTestKit({ settleTicks })` sets the cap for `settle` and for each settle in `advance`, and the default stays at 1,000. A cap on ticks without progress was turned down, because an actor that pipes to itself forever would then spin until the test runner's timeout. The error names the busy actors and the pipes with a signal still pending. When work ran in the last 10 ticks, it says nothing looks stuck and to settle again or raise `settleTicks`. Otherwise it says nothing ran, as a hang does. The guide's `until` still settles again on the error, since that works on every Troupe in the peer range, `^1.5.0`.*

13. **A scripted model's function entry and `compacting`.** `ScriptEntry`'s function is given `(request, call)`, not the call's options, so it can't tell a run's summarizing call from a step's, and three of round three's six runs wrote a `Model` of their own for it. The TSDoc now says so. Recommendation: in a later minor, pass the options as a third argument. That's additive for existing entries, but it changes a line in the testkit's API report, so it needs its changelog reason and a release of its own.

   *Answer (2026-12-08): a `summary` option on `scriptedModel` instead, in the next minor. A third argument breaks code that calls an entry itself, as the demo's paced model and the eval helpers do, and [0028](decisions/0028-what-1-0-promises.md) promises the exported types until 2.0. `ScriptedModelOptions.summary` is a response, or a function of the request and the call's options, and answers every call with `compacting: true`. Those calls take no entries from the script, so a test that can't say which step compacts keeps one entry per step, which a third argument wouldn't have given it. Without the option, a summarizing call takes the next entry, as before. The API report for `/testkit` only gains lines.*
