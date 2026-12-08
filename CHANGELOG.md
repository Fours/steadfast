# Changelog

This project follows [Semantic Versioning](https://semver.org/). From 1.0.0, a minor or patch version doesn't break what [0028](https://github.com/Fours/steadfast/blob/main/docs/decisions/0028-what-1-0-promises.md) promises: the names each entry point exports and their types, the journal, the closed `Outcome`, and a replay line within its version. A minor version can add a case to an open union, and its entry lists each one. Before 1.0.0, a minor version could break the API. Each design choice behind these entries has a record in [docs/decisions](https://github.com/Fours/steadfast/tree/main/docs/decisions).

## 1.2.0 (2026-12-08)

The fixes from milestone 7's Audition, round three, where agents with only the package wrote tests of a 500-step run ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)). Everything is additive: the API report for `/testkit` gains an option, and no line in any report is removed or changed ([0026](https://github.com/Fours/steadfast/blob/main/docs/decisions/0026-the-api-is-a-committed-report.md)). Runs journal and do what 1.1.0's did, apart from the version `runStarted` journals.

**Testkit**, from Audition's round three, where three of six runs wrote a `Model` of their own to answer a summary ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)):

- **`ScriptedModelOptions.summary`** answers every call with `compacting: true` in its options: a response, or a function of the request and the call's options. Those calls take no entries from the script, so a test that can't say which step compacts keeps one entry per step. Without it, a summarizing call takes the next entry, as before. The API report for `/testkit` only gains the option's lines.

**Docs,** from Audition's round three, a long run ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)):

- **`llms.txt`'s `until` settles again on `SettleTimeoutError`,** up to 5 times, since one `kit.settle()` runs about 250 steps of a run and then throws though nothing is stuck. The guide and the README's "Long runs" say so.
- **`ContextOptions.compactAt` says how much room to leave:** the largest request is about `compactAt` plus one step's tool results, and the summarizing call is that and its prompt, not twice it.
- **`ScriptEntry` says a function entry isn't given the call's options,** so it can't tell a summarizing call from a step's, and points to `summary`.

## 1.1.0 (2026-12-07)

Milestone 7: long runs. A run that would outgrow its model's context window keeps going: when the transcript nears a size the agent sets, the run summarizes it in a supervised step, journals the summary, and carries on from it. For Claude and OpenAI, the adapters can turn on the provider's own context management instead. The first minor version under [0028](https://github.com/Fours/steadfast/blob/main/docs/decisions/0028-what-1-0-promises.md), so everything is additive: a new event, a new progress type, a new divergence kind, a new invariant and new options, each in an open union or optional. A run whose agent doesn't set `context` journals and does what 1.0.0's did, apart from the version `runStarted` journals.

**Upgrading from 1.0.**

- **Upgrade every node before an agent sets `context`.** A run that compacts journals `transcriptCompacted`, which 1.0.0 doesn't know, so a 1.0.0 node refuses its journal and names both versions, as [0027](https://github.com/Fours/steadfast/blob/main/docs/decisions/0027-each-releases-journals-are-fixtures.md) says it must. In a rolling deploy, turn compaction on once the last node runs 1.1.0. Every 1.0.0 journal folds and resumes on 1.1.0.
- **The run's snapshots move to version 6,** since `RunState` gains `compactions`. A snapshot 1.0.0 saved is skipped once, and its run folds from its events.
- **A `switch` over `RunEvent`, `RunProgress`, `Divergence`, `ReplayAssumption` or an invariant name** meets a new case, which its `default` handles.

**Compaction in the run** ([0031](https://github.com/Fours/steadfast/blob/main/docs/decisions/0031-a-run-compacts-its-own-transcript.md)):

- **`AgentOptions.context`**, `{ compactAt, summarizer? }`, checked when the agent is made. Off unless `compactAt` is set. The run compacts before the first model call whose last response used `compactAt` tokens or more, input and output together, as journaled, so replay compacts at the same place.
- **The summary is a model call in a supervised child,** `compact-<step>`, asked with the agent's own system prompt, tools and transcript, plus one user turn asking for the summary, so it reads the transcript from the cache. `context.summarizer` can name another model. It's journaled verbatim as a new event, `transcriptCompacted`, with the step it came before, the summary, the response and how many turns it replaced. From there the transcript is one user turn, the run's input then the summary, and nothing before it is sent again.
- **It never compacts with a tool round or an approval open,** nor straight after a paused response.
- **Budgets.** The summary's tokens count toward `maxTokens`. It isn't a step for `maxSteps`, and its attempts count within `maxAttemptsPerStep`, under `<step>:compaction`. A summary that calls a tool, stops other than by ending its turn, or is empty is a failed attempt, journaled as `attemptFailed` with `compacting: true`.
- **Recovery.** A crash during a compaction compacts again when the run resumes, and runs no tool twice.
- **Progress.** `RunProgress` gains `compacting`, told when the summarizing call starts, and again if the run resumes before the summary is journaled. `ModelCallOptions`, `ModelReplied`, `ModelFailed` and `AttemptFailed` gain an optional `compacting: true` on a summary's call. `RunState` gains the count of `compactions`, and `RunFold` and the run view's timeline the compactions themselves, each with its attempts, request, response and summary.

**Replay and the rehearsal** ([0034](https://github.com/Fours/steadfast/blob/main/docs/decisions/0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own.md)) treat a compaction as a model call of its own:

- **A recording with compactions replays to the same end** with no model calls. A summary is answered from the recording's `transcriptCompacted`, and its request is compared as a step's is. `AgentSpec` gains `context`, outside `agentHash`.
- **A new divergence kind, `compaction`,** where the run compacts and its recording didn't, or the other way round, since its agent's `context` changed. `assume: ['compaction']` carries on past it with the recording's `compactAt`. A changed summarizer is a `model` divergence.
- **A new invariant, `compactsCleanly`:** a run compacts only between steps, as its journal and its calls show. The rehearsal's faults and kills land on summaries too, and `noRepeatedCalls`, `endsAsRecorded`, `budgetsHold` and `drainsCleanly` tell a summary apart from its step.
- **Fixed: in a rehearsal on more than one node, a lost `approvalRequested` could leave a run waiting for good.** The dispatcher now decides, every 10 s, the recorded approvals of each copy it hasn't heard report. In 1.0.0's `/evals`. Found by seed 973 of the compacting case, on three nodes.

**Provider-side context management** ([0032](https://github.com/Fours/steadfast/blob/main/docs/decisions/0032-provider-side-context-management-is-an-adapter-option.md)), an adapter option independent of `context`:

- **`anthropicModel`'s `contextManagement`:** `compact` turns on the API's compaction (`compact-2026-01-12`), with a trigger of at least 50,000 tokens and instructions of your own, and `clearToolResults` its clearing of old tool results (`context-management-2025-06-27`). A compaction block is journaled in `raw` and sent back unchanged on every later call, with nothing before it dropped, so each request stays a prefix of the next and the cache holds. Usage adds each compaction iteration's tokens, which the API bills but leaves out of its top-level fields, and a `compaction` stop reason reads as paused.
- **`openaiModel`'s `contextManagement`:** `{ compact }`, sent as `context_management` with a `compact_threshold` of at least 1,000. Requests stay stateless, and the compaction item goes back as it came.

**What compaction costs and keeps** ([0033](https://github.com/Fours/steadfast/blob/main/docs/decisions/0033-what-compaction-costs-and-keeps.md)), measured on a recorded long case and a live one:

- The incident-triage example gains `long-investigation`, incident 4318, where the analyst reads fourteen logs before it finds the cause. CI replays and rehearses it, and `npm run example:eval -- --case long-investigation` compares it with and without compaction with `compare`'s paired intervals: 81,854 tokens without, 50,628 with. `--live` runs the same on Claude.
- On Claude Haiku 5.5, the summaries kept every line that mattered, and compaction cost more tokens where few steps followed it. The summary prompt stays as 0031 wrote it, and `compactAt` has no recommended value. `ContextOptions`' TSDoc says what a compaction costs and when it pays.

**The run view and the docs:**

- The run view marks each compaction on the timeline and opens its summary, and a run waiting on its summary reads "Summarizing its work so far". The demo site's evals page has incident 4318's recording, which compacts twice.
- The README's "Long runs": a scripted model reads 100 pages, compacts twice, crashes during the second summary, resumes and finishes with no page read twice. The tests and the smoke test run it. `llms.txt` has a "Long runs" section, and the README's Claude section has `contextManagement`.

**What changed in the API reports since 1.0.0.** No declaration was removed or renamed. Two lines in the `/evals` report changed, each to add a case to an open union: `INVARIANTS` gains `"compactsCleanly"`, and `ReplayAssumption` gains `'compaction'`. Every other change is an added line: in the main entry, `ContextOptions`, `TimelineCompaction`, `context` on `Agent` and `AgentOptions`, `compacting` on `ModelCallOptions`, `ModelReplied`, `ModelFailed`, `AttemptFailed` and `attemptFailed`, the `transcriptCompacted` event, the `compacting` progress type, `compactions` on `RunState` and `RunFold`; in `/evals`, `RecordedContext`, `AgentSpec.context` and the `compaction` divergence; and in each adapter, its context management types and option, and the response fields they read.

## 1.0.0 (2026-12-04)

Milestone 6: 1.0. The API was reviewed as a whole, every entry point together, and [0028](https://github.com/Fours/steadfast/blob/main/docs/decisions/0028-what-1-0-promises.md) says what 1.0 promises: the names each entry point exports, the journal, the unions a minor version can add to, and a replay line within its version. Four checks hold it to that: the API reports in [docs/api](https://github.com/Fours/steadfast/tree/main/docs/api), which CI compares with each build; each release's journals, which every later build folds and resumes, starting with this one's; mutation testing on the run's fold and the invariants; and Audition, where coding agents with only the package do real tasks. This entry has everything since 0.4.1, which carried the first of the milestone: the API reports, the version in `runStarted`, the fold refusing an event it doesn't know, and a fix for a tool that isn't idempotent running twice.

**Upgrading from 0.4.**

- **Journals from 0.x aren't promised.** Every field 0.1.0 to 0.4.1 added is optional, so most 0.x journals fold and resume, and 0.4.0's fixtures fold and resume on 1.0.0. But only journals from 1.0.0 on are fixtures every later 1.x must read ([0027](https://github.com/Fours/steadfast/blob/main/docs/decisions/0027-each-releases-journals-are-fixtures.md)), so let 0.x runs finish before you upgrade, or check yours with `readRun` first.
- **A run's journal can end with `subRunClosed` events,** after its `runFinished`. Code that reads how a run ended should find its `runFinished`, not take the last event.
- **A scripted call's default id has its step in it,** `<name>_<step>_<n>`. A test that wrote out a default id, as `<name>_<n>`, needs the step.
- **A `switch` over an open union needs a `default`.** Every union but `Outcome` can gain a case in a minor version. A function that returns from a `switch` with no `default` builds today and stops building when a case is added, and one that doesn't return skips the new case without a word.
- **Troupe** `^1.5.0` is the peer range.

**What changed in the API reports since 0.4.0.** No declaration was removed or renamed in any entry point. In the main entry's report, `runStarted` and `RunState` gain an optional `version`, `RunEvent` gains `subRunClosed`, which turns its last case's `};` into `}`, and three `// (undocumented)` lines on `Tool`'s `idempotent`, `needsApproval` and `timeoutMs` are gone, since each now has TSDoc. The other five reports are as 0.4.0's declarations print.

**The review**, and two questions carried from earlier milestones that change what a run or a test does, so they're settled before 1.0:

- **A cancelled sub-run's usage reaches its parent.** When a run finishes with sub-runs still working, it cancels them, and now journals each one's report as a new event, `subRunClosed`, with the usage of the sub-run's whole tree, after its own `runFinished`. The run's `treeUsage`, in `readRun` and in its report, counts what the tree spent. A sub-run that doesn't report within the closing timeout isn't counted. Before, the parent's journal had ended, and that usage was lost. A run's journal can now end with `subRunClosed` events, so code that reads a run's ending should look for `runFinished` rather than the last event.
- **A scripted call's default id has its step in it.** `callTool` and `callTools` default an id to `<name>_<step>_<n>`, filled in by `scriptedModel` from the step it answers, so a run that calls one tool in two steps has two ids, as a provider's would, and its recording passes `stableIdempotencyKeys`. A response built by `callTool` still has `<name>_<n>` until a scripted model serves it. Ids given with `id` are kept.
- **Open unions.** `RunEvent`, `RunProgress`, `RunMsg`, `StopReason`, `Turn`, the reasons of `StartReply`, `CancelReply` and `DecideReply`, and `/evals`' `Divergence`, `CaseOutcome`, `StepFault`, `ReplayAssumption` and invariant names say in their TSDoc that a minor version can add to them, so a `switch` over one needs a `default`. `Outcome` stays closed. Steadfast's own switches have defaults: a follower and a run's watchers skip a progress type they don't know, as a cluster in a rolling deploy needs, and each adapter refuses a turn of a role it doesn't know.
- **A replay line carries Steadfast's version** beside Troupe's, through Troupe 1.5.0's scenario version, so one from another version that doesn't reproduce names both. Lines from before carry none, and still run. **Troupe** `^1.5.0` is the peer range.
- TSDoc that dated journals "before milestone 4" says "before 0.2.0", and `RunMsg`'s names every message for callers.

**Hardening**, with nothing a run does changed:

- **Functions in `src/` stay under a complexity of 15,** as Troupe's do, which lint checks. Twenty were over it, the run actor's command handler at 70 among them, and each was split. Seeds 1 to 1,000 of the example's rehearsal give byte-identical histories before and after, on one node and on three, which `npm run test:histories` checks.
- **Mutation testing** with Stryker on the run's fold, its budgets and approvals, and the invariants, on demand with `npm run mutate`, rather than on every push. The fold scores 97.44% and the invariants 97.46%, and each surviving mutant is in [0029](https://github.com/Fours/steadfast/blob/main/docs/decisions/0029-mutation-testing-on-demand.md) with why it's equivalent.

What Audition's round one found agents getting wrong ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)), fixed where each agent was when it went wrong:

- **`llms.txt`, a guide for coding agents,** at the package's root and at [steadfast.kylewillett.com/llms.txt](https://steadfast.kylewillett.com/llms.txt): the model in seven rules, the entry points, testing on virtual time, a crash in a test, approvals after a restart, sub-agents, replay, the cluster and the pitfalls. Its code is one program, which the tests typecheck and run. The README's first lines point to it.
- **Fixed: a decision sent to a run as it finished was never answered.** `RunHandle.decide` on a run that finished while the decision was on its way, or on a finished run `startRun` had just started again, was dropped with the host, and its ask timed out after 5 s. It resolves `notWaiting` once `done` has settled, as its TSDoc said.
- `startRun`'s error for a run it's already hosting says to use the first handle, kept by run id.
- Warnings in the TSDoc where agents read `dist/*.js` or went wrong: what `delegate`'s sub-run is given and what the parent hears, what a tool that isn't idempotent returns after a crash, what `Budget.maxSteps` counts and that the last step's tools don't run, that `ToolDef`'s types must be `type`s rather than interfaces, `ToolContext.idempotencyKey` over a key of your own, how `replay`'s stand-in model must be named, that a changed budget needs no `assume`, that `RecordedRun.events` wrap their `RunEvent`s, that a run's node is chosen by hash, and which timeouts go with `handoffMs`. `scriptedModel`, `replay` and `readRun` have examples, which the tests typecheck.
- The README's "Testing agents" puts the journal on the kit's clock, shuts the kit down, says what `settle` and `advance` don't wait for, and has a crash in a test.

What round two, on those fixes, found ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)): all 36 runs passed, and every agent read `llms.txt` first.

- `llms.txt` has `until`, which settles and advances the kit until a promise of yours settles, for code that reads the journal before it calls `startRun` or `decide`, and its approvals example is such code. It says to make a kit per test in `beforeEach`, quotes `tsc`'s error for an interface where a `JsonValue` is wanted, and says the default `handoffMs` is below a tool's default `timeoutMs`.
- Warnings on `ToolDef.run` (a throw becomes an error result, tried again only for an idempotent tool or a `RetryableToolError`), `ToolContext.idempotencyKey` (a call the model makes again has a new key), `readRun` (code that awaits it before it reaches the run), `replay` (the agents' own persistence and clock aren't used) and `ShardRunsOptions.handoffMs` (its default and a tool's don't fit together). The README's replay example says to record on the kit in a test.

## 0.4.1 (2026-12-03)

A fix for a tool that isn't idempotent running twice, which every release from 0.1.0 to 0.4.0 has. Upgrade if an agent has a tool that isn't idempotent and a model that asks for several calls at once. It also carries the first of milestone 6, which adds to journals and to `RunState` and removes nothing: a 0.4.0 still folds what 0.4.1 writes, and the API report for each entry point is in [docs/api](https://github.com/Fours/steadfast/tree/main/docs/api).

- **Fixed: a tool that isn't idempotent could run twice.** When one model response asked for several tool calls and they finished before the run had journaled any, the run started each later call again as the earlier results were journaled, since a call whose result was still in its mailbox looked as if it had never started. Each call now runs once in an incarnation, as [0003](https://github.com/Fours/steadfast/blob/main/docs/decisions/0003-unfinished-steps-retry-only-when-safe.md) promises. Journals don't change: the second results were dropped, but the second calls were made. In every release up to 0.4.0. Found by Audition's round one ([0030](https://github.com/Fours/steadfast/blob/main/docs/decisions/0030-audition.md)).
- **`runStarted` journals the Steadfast version that started the run,** as an optional `version`, and `RunState` carries it, so a reader can say which version wrote a journal. Missing in a journal from before 1.0. The run's snapshots move to version 5, so a snapshot an earlier version saved is skipped once, and its run folds from its events ([0027](https://github.com/Fours/steadfast/blob/main/docs/decisions/0027-each-releases-journals-are-fixtures.md)).
- **The fold refuses an event it doesn't know,** such as one a newer version wrote, rather than skipping it and resuming the run in the wrong place. `readRun` rejects and `foldRun` throws with an error that names the event's type, this version and the version that started the run, and the run's recovery fails with it.
- **Journals across versions.** `test/fixtures/journals/` holds the journals of twelve runs, finished and stopped mid-way, and every build folds and resumes them. From 1.0.0, each release's are committed and never changed.

## 0.4.0 (2026-12-01)

Milestone 5: many runs across nodes. One agent's runs spread across a cluster of Node processes on Troupe's cluster sharding, and a killed node's runs carry on elsewhere from their journals. The new entry point is `/cluster`. Runs on one system work as they did, and the main entry, `/testkit` and the adapters load no cluster code, which `test/package.test.ts` checks. The Troupe peer range rises, which breaks an install on an older Troupe.

- **`@kylewillett/steadfast/cluster`**, runtime-agnostic like the core. It takes the `Cluster` you made with Troupe's `joinCluster`, on any transport and shard store, so it loads only Troupe's types.
  - **Runs as sharded entities.** `shardRuns(cluster, agent, options?)` hosts an agent's root runs on a node: one entity type per agent, each run an entity named by its run id, remembered so a shard that lands on a node starts its runs with nobody asking. A run's sub-runs are its children, so a tree lives on one node and moves with it. A root run id must be an actor name, and any other throws a `TypeError` at once ([0020](https://github.com/Fours/steadfast/blob/main/docs/decisions/0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)).
  - **A handle from any node.** `start`, `follow`, `decide` and `cancel` reach a run wherever it is. Each asks again until it's answered, since messages between nodes are delivered at most once, and each is safe to repeat. A `start` that finds the run started with another input rejects with `RunConflictError`.
  - **Following a run across a failover.** A handle watches its run and renews the watch, so the run's next incarnation, on another node, finds it again. Progress and the report reach it at most once, and events it missed are read from the journal ([0021](https://github.com/Fours/steadfast/blob/main/docs/decisions/0021-callers-follow-a-run-by-a-watch-they-renew.md)).
  - **A graceful handoff.** When a run's shard moves, by a leave or a rebalance, the run starts nothing new, lets its tree's calls in flight finish, for `handoffMs` at most, then moves, so a rolling deploy repeats no model call and interrupts no tool ([0022](https://github.com/Fours/steadfast/blob/main/docs/decisions/0022-a-run-being-handed-off-finishes-its-calls-in-flight.md)).
- **Starting a run by message.** `agent.run`'s `input` is optional: without it, a new run waits for a `start` message carrying its input and limits, which replies whether it started the run. Starting is idempotent. `RunMsg` gains `Start`, `Watch`, and a `replyTo` on `cancel`, with the new types `StartReply` and `CancelReply`.
- **The outcomes projection.** `runStarted` and `runFinished` carry the tag `RUN_TAG`, `steadfast.run`, so a Troupe projection on it counts every run's outcome across every node, durably. Journals written before 0.4.0 have no tags.
- **Rehearsed across nodes.** `/evals`'s `rehearseRun` takes `nodes`, from 1 to 8, and `runs`. On more than one node it rehearses a cluster, with kills, pauses, partitions, graceful leaves and a spare node joining, and checks `CLUSTER_INVARIANTS` beside milestone 4's: `oneLiveInstance`, `reportsReach`, `failoverWithin` and `drainsCleanly` ([0023](https://github.com/Fours/steadfast/blob/main/docs/decisions/0023-runs-are-rehearsed-on-three-nodes.md)). With `nodes: 1` it's milestone 4's rehearsal, unchanged.
- **What a failover costs,** measured with three node processes on TCP and Postgres, on Node 22, 24 and 26: a killed node's runs carry on elsewhere about a lease later, at the cost of the model calls that were in flight, and no page goes out twice ([0024](https://github.com/Fours/steadfast/blob/main/docs/decisions/0024-what-failover-costs-measured-with-real-processes-on-postgres.md)). The repository's `examples/cluster/`, `npm run cluster:up` and the demo site's [cluster page](https://steadfast.kylewillett.com/cluster/) show it ([0025](https://github.com/Fours/steadfast/blob/main/docs/decisions/0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal.md)).
- **Troupe** `^1.4.0` is the peer range, for the handoff that waits for an entity (Troupe's 1.3.0) and `cluster.system` (1.4.0).
- The README has a "Runs across nodes" section, whose quick start, three nodes in one process with a graceful leave, the smoke test runs from the tarball on Node 22, 24 and 26.

## 0.3.0 (2026-12-01)

What log-triage, Steadfast's first user outside its own examples, needed to move onto it unchanged. Under 0.x this is a minor, since a tool that returns a string now sends the model different text.

- **A tool's output that's a string goes to the model as its text,** on both adapters. Before, every output was sent as JSON, so a tool returning log lines sent one escaped string, with its newlines as `\n`. Other outputs still go as JSON, and the journal is unchanged: recordings made on 0.2.0 still replay.
- **`anthropicModel`'s `cache` option** sends a top-level `cache_control: { type: 'ephemeral' }` with each request, so each call in a run reads the transcript the call before it wrote. Default `false`.
- **`Usage` gains optional `cacheReadTokens` and `cacheWriteTokens`**, counted inside `inputTokens`, so a cost can price them apart while budgets stay as they were. The Anthropic adapter reports both when the API does, and the OpenAI adapter reports `cacheReadTokens` from `input_tokens_details.cached_tokens`. A run's `usage` and `treeUsage` carry them once any response has.

## 0.2.0 (2026-11-30)

Milestone 4: evals on replay. A run that happened once becomes a test that runs forever, with no model calls. The new entry point is `/evals`. Everything else is additive, but the Troupe peer range rises, which breaks an install on an older Troupe.

- **`@kylewillett/steadfast/evals`**, runtime-agnostic like the core. It's the only entry point that loads Troupe's Rehearsal, which `test/package.test.ts` checks.
  - **Recordings.** `record(agents, runId)` returns a run tree's journals, verbatim, and the specs of the agents they ran with, as one JSON value. `foldRecording` reads a recorded run as `readRun` does, and `recordedAgents` gives stand-in agents built from a recording's specs. `agentHash` is an agent's fingerprint ([0015](https://github.com/Fours/steadfast/blob/main/docs/decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md)).
  - **Replay against a changed agent.** `replay(recording, agents, { assume? })` answers each model call from the recording while its request matches, runs the tools for real, decides approvals as recorded, and reports the first step that departs, as one of twelve `Divergence` kinds with a sentence that says why. A changed system prompt, tool spec or model stops it unless `assume` says to carry on ([0016](https://github.com/Fours/steadfast/blob/main/docs/decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md)).
  - **Fault injection.** `rehearseRun({ recording, agents, faults? })` is a Rehearsal scenario on one node. Each seed draws Rehearsal's kills, journal faults and clock faults, and Steadfast's own `STEP_FAULTS` on models and tools, and checks the history against `INVARIANTS`: `endsAsRecorded`, `noRepeatedCalls`, `atMostOnceEffects`, `stableIdempotencyKeys`, `journalFolds`, `budgetsHold`, `finishes` and `approvalsSurvive`. A failure shrinks to the fewest faults that still break it, with a replay line ([0017](https://github.com/Fours/steadfast/blob/main/docs/decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md)).
  - **The eval harness.** `evaluate(cases, options)` replays and rehearses cases offline, or runs them live on a real model as durable run trees that resume and re-record. Scores are code. `compare(before, after)` gives paired differences with seeded 95% bootstrap intervals and the cases that regressed, and `report(results)` renders Markdown, misses first ([0018](https://github.com/Fours/steadfast/blob/main/docs/decisions/0018-evals-score-with-code-and-compare-paired.md)).
- **Journals carry more, optionally.** `runStarted` journals `agentHash`, and `attemptFailed` journals `failedAt`, which `readRun`'s attempts show. Journals from 0.1 have neither, and still fold.
- **`ModelCallOptions` gains `runId` and `step`**, which a run always passes, so a model can tell which run and step it's answering. Both are optional for code that calls a model directly.
- **Fixed:** `startRun` restarts its run from the journal, with backoff, when a journal write fails, as sub-runs already did. Before, one failed write stopped the run for good. The rehearsal found it.
- **Troupe** `^1.2.0` is the peer range, for the faults and history entries of a scenario's own that `/evals` needs (Troupe's 1.1.0 and 1.2.0). CI tests the range's lowest version as well as the locked one.
- The README has an "Evals on replay" section, whose quick start the smoke test runs from the tarball on Node 22, 24 and 26.

## 0.1.1 (2026-11-29)

- The package's `homepage` is the demo site, <https://steadfast.kylewillett.com/>, where the README's links to the demo and to the design write-up, "How Steadfast works", now lead. No code changed.

## 0.1.0 (2026-11-28)

The first release: milestones 1 and 2, and what milestone 3's run view reads. Durable agent runs on Troupe actors, in one process, with adapters for Claude and OpenAI. No runtime dependencies: Troupe is the one required peer, and each provider's SDK is an optional peer for its adapter.

- **Runs are actors.** `agent()` defines an agent, and `agent.run(runId, options)` is the actor for one run: an event-sourced Troupe actor whose journal is the run, with every model call and tool call in a supervised child ([0001](https://github.com/Fours/steadfast/blob/main/docs/decisions/0001-a-run-is-a-persistent-actor.md), [0002](https://github.com/Fours/steadfast/blob/main/docs/decisions/0002-steps-run-in-supervised-children.md)).
- **Tools.** `tool()`, with an input schema, an optional Standard Schema `parse`, a timeout, an abort signal and an idempotency key that's the same on every attempt. `RetryableToolError` asks for a retry with backoff.
- **Recovery.** A run spawned again resumes from its journal at the step it was on. An interrupted idempotent tool runs again with the same key, and the model is told about any other that may or may not have run ([0003](https://github.com/Fours/steadfast/blob/main/docs/decisions/0003-unfinished-steps-retry-only-when-safe.md)).
- **Failures and budgets.** Model and tool calls retry with backoff, and wait at least a provider's `retry-after`. Budgets limit steps, tokens, a deadline, attempts per step and depth, and `limits` tightens them for one run.
- **Sub-agents.** `delegate()` makes a tool that hands a task to another agent's run, which resumes rather than retrying, and shares the tree's token budget and deadline ([0006](https://github.com/Fours/steadfast/blob/main/docs/decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md)).
- **Approvals.** `needsApproval` makes a call wait for a person's `decide`, durably, with an optional timeout. The wait is in the journal, so it survives a restart ([0007](https://github.com/Fours/steadfast/blob/main/docs/decisions/0007-approvals-are-durable-waits-in-the-journal.md)).
- **Cancellation.** `cancel` finishes a run `cancelled`, and every run under it journals that too ([0008](https://github.com/Fours/steadfast/blob/main/docs/decisions/0008-cancellation-is-journaled-in-every-run.md)).
- **Progress.** `progressTo` is told each event as it's journaled, in every run of the tree, the model's text as it's written, and where a run resumed ([0009](https://github.com/Fours/steadfast/blob/main/docs/decisions/0009-progress-is-told-to-a-ref.md)).
- **`startRun()`**, for plain async code: a handle with `done`, `cancel` and `decide`.
- **`readRun()`**: a run's state, events and steps from its journal, at any sequence number, with no model calls. Each step has the `request` its model call was given, and the step a run is waiting on the model for is shown. `foldRun()` folds events a caller already has, as `readRun` does.
- **`@kylewillett/steadfast/anthropic`:** `anthropicModel()`, for Claude's Messages API, with streaming and the refusal fallback on by default. Responses are journaled verbatim, and Anthropic's resend rules apply on the way back ([0010](https://github.com/Fours/steadfast/blob/main/docs/decisions/0010-adapters-apply-their-providers-resend-rules.md)).
- **`@kylewillett/steadfast/openai`:** `openaiModel()`, for OpenAI's Responses API, with streaming, and nothing stored at OpenAI ([0011](https://github.com/Fours/steadfast/blob/main/docs/decisions/0011-the-second-adapter-is-openai-responses.md)).
- **`@kylewillett/steadfast/testkit`:** `scriptedModel`, `faultyModel`, the responses `say`, `callTool`, `callTools` and `pause`, and the errors `rateLimited`, `overloaded`, `timedOut` and `badRequest`, for tests on Troupe's virtual time.
- **Troupe** `^1.0.0` is the peer range, and CI tests its lowest version as well as the locked one ([0014](https://github.com/Fours/steadfast/blob/main/docs/decisions/0014-publish-from-ci-with-provenance.md)).
- The API review before this release removed nothing. Each entry point's exact exports are checked by `test/package.test.ts`, and every export and member has TSDoc.
- Published from CI with npm's trusted publishing and provenance ([0014](https://github.com/Fours/steadfast/blob/main/docs/decisions/0014-publish-from-ci-with-provenance.md)).
