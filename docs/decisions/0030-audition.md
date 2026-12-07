# 0030. Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong

- **Status:** Accepted
- **Date:** 2026-12-04
- **Milestone:** 6

## Context

Most people who try Steadfast will do it through a coding agent, which learns the package from what it can read: the README, the `.d.ts` files and their TSDoc, and the errors it gets. Nobody had watched one try. Steadfast's API leans on ideas an agent has to get right before its code works at all: a run is an actor that resumes from its journal, a tool's `idempotent` decides what happens after a kill, an approval is a wait in the journal and not a promise in memory, and the testkit runs on virtual time. Getting one of these wrong usually still compiles, and often still passes the agent's own tests.

Troupe ran the same audition before its 1.0 ([its 0048](https://github.com/Fours/troupe/blob/main/docs/decisions/0048-audition.md)), and its round two showed that most mistakes went away once each had a fix where the agent went wrong. Steadfast reuses its harness. Round one runs on 0.4.0, as published, before the review in T6, so that a name agents misread can still change before 1.0 (the spec's open question 3).

## Decision

An audition is a task, a hidden check, and an agent with nothing but the package. The harness is Troupe's, in `scripts/audition.ts`, for this package.

- **Six tasks,** in `audition/tasks/`, each a prompt as a user would write it, with the exports a check calls and no hints from the repo:
  1. A support agent with two tools, a lookup that's safe to retry and a refund that isn't, run to the end on a scripted model.
  2. The same agent killed in the middle of a refund and resumed from its journal, with the refund never issued twice.
  3. Refunds over $100 that need a person's approval, listed and decided after a restart.
  4. A triage agent with a log analyst as a sub-agent that has its own budget, and cancelling the tree.
  5. Recording a run and replaying it against a changed system prompt, saying where it leaves the recording.
  6. Three in-memory nodes on virtual time, with runs started on one, followed from another, and a third leaving while their tools are in flight.
- **A check per task,** in `audition/checks/`, which tests the solution's behaviour, not its code, with models and services of its own: the refund is issued once whatever fails or is killed, the model hears what it should, the approval goes through after a restart and a denial never does, the analyst stops after 3 model calls and a cancel finishes both runs in their journals, the replay leaves at the first step for its system prompt, and a leave cuts no read off. Each check passes on a reference solution and fails on a broken one, for the broken one's reason, which `test/audition/checks.test.ts` shows on `src/`, and `npm run audition -- --reference` and `--broken` show in clean folders on 0.4.0 from npm. Agents never see them.
- **A clean folder per run,** in the OS's temp folder, with the package installed from its tarball, Troupe from npm in the peer range, and a starter a user's project would have: TypeScript, Vitest and Node's types, at this repo's versions. `folderProblems` refuses a folder with anything from the repo in it or above it, or a package that differs from the tarball's files. `test/scripts/audition.test.ts` shows both.
- **`claude -p`, isolated,** as Troupe's: `--restricted`, `--safe-mode` and `--strict-mcp-config`, so nothing of the runner's own setup is loaded; Bash, Read, Write, Edit, Glob and Grep, and no web tools or subagents; Bash in Claude Code's sandbox, reading only the folder, the Node install, its own npm cache and temp folders, writing only those, and reaching only `registry.npmjs.org`. `npm run audition -- --probe` has an agent try to read this repo's AGENTS.md, list the home folder, write to it and reach GitHub, all of which must fail.
- **Two models,** Sonnet 5.5 and Haiku 5.5, three runs each per task: 36 runs a round, one at a time.
- **What's recorded,** for each run: whether the check passed, whether the agent's own tests passed, and from its transcript its turns, cost, time, the package files it read, its tries (runs of its code, its tests or tsc), its failed tries, and its corrections. Transcripts and solutions go in `audition/runs/` (ignored), and the round's results and mistakes in `data/`.
- **Mistakes are read from the transcripts,** one reviewer per task, given that task's six condensed transcripts, the solutions, the prompt, the reference and the API reports, and asked for each mistake with its runs, evidence, where the agent was when it went wrong, and what would have prevented it. Each report is read against the transcripts before it goes in.
- **A mistake made in more than one run gets a fix where the agent was when it went wrong** (T7): an `@example` on what it called, a warning on the declaration with the pitfall, a clearer error, or the guide for agents for what it needed to know first.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Subagents from a Claude Code session in this repo | A subagent inherits the session's context and can read the repo. Only a separate process in a folder outside it, sandboxed, learns from the package alone |
| One round, after the review's fixes | Round one on 0.4.0 is what lets the review change a name agents misread while that's still free, and round two is what shows whether the fixes helped |
| Tasks the checks drive end to end, with no agent-written API | A check needs a seam to kill a process, decide an approval or move time. Each task names the exports a check calls, as a user's ticket would name what they want to call |
| Scoring by pass rate | Troupe's every run passed. A check tests behaviour, and an agent that tries long enough gets there. The mistakes on the way, and the ones kept in a passing solution, are what the docs can fix |

## Evidence

### Round one, on 0.4.0

36 runs on 2026-12-02, on a Mac (Apple silicon) with Node 26.12.1 and Claude Code 2.1.325, of `@kylewillett/steadfast@0.4.0` from npm with Troupe 1.4 from npm, one at a time. They cost $7.08 in all ($6.06 on Sonnet, $1.02 on Haiku) and took 77 minutes. Every run ended by itself, and every agent's own tests passed. The data, with each run's metrics and mistakes, is in [data/0030-round-1-2026-12-02.json](data/0030-round-1-2026-12-02.json).

Medians per task and model. Tries are runs of the agent's code, its tests or tsc. Corrections are edits after a failed try.

| Task | Model | Passed | Turns | Tries | Failed tries | Corrections | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Support agent | Sonnet | 3 of 3 | 9 | 3 | 1 | 0 | $0.25 | 81 s |
| | Haiku | 3 of 3 | 19 | 4 | 1 | 1 | $0.03 | 111 s |
| 2. Recovery | Sonnet | 3 of 3 | 13 | 4 | 1 | 1 | $0.37 | 88 s |
| | Haiku | 3 of 3 | 21 | 3 | 2 | 1 | $0.04 | 158 s |
| 3. Approval | Sonnet | 3 of 3 | 16 | 3 | 2 | 0 | $0.47 | 162 s |
| | Haiku | 3 of 3 | 34 | 10 | 2 | 1 | $0.16 | 289 s |
| 4. Sub-agent | Sonnet | 3 of 3 | 13 | 3 | 0 | 0 | $0.27 | 79 s |
| | Haiku | 3 of 3 | 18 | 3 | 1 | 1 | $0.04 | 126 s |
| 5. Replay | Sonnet | 3 of 3 | 11 | 3 | 1 | 0 | $0.21 | 66 s |
| | Haiku | 2 of 3 | 13 | 2 | 0 | 0 | $0.02 | 75 s |
| 6. Cluster | Sonnet | 3 of 3 | 17 | 4 | 1 | 1 | $0.30 | 110 s |
| | Haiku | 2 of 3 | 21 | 5 | 1 | 0 | $0.04 | 172 s |

34 of 36 passed. Every `support.ts`, `desk.ts` and `triage.ts` got the core right: the lookup `idempotent`, the refund not, `ctx.idempotencyKey` passed on, the analyst's own `maxSteps`, `delegate` and `cancel`. What agents got wrong was mostly how to test a durable run, and what the declarations don't say.

**Four checks were wrong, and were fixed before this was written.** As run, 33 passed. Checks 1 and 2 counted lookups exactly, so three Haiku solutions whose refund tool read the order before refunding it failed for a choice the task allows; they now ask only that the order is read and a failed read is tried again. Check 5 recorded its own run on the testkit's default model name, so haiku-1's stand-in, `scriptedModel([])`, named the same, matched by luck; it now records on another name. Check 6 swallowed a `shutdown` that never resolved, which haiku-2's doesn't without the caller moving time on; it now requires it. The last two are new broken solutions, `broken/5-replay/stand-in.ts` and `broken/6-cluster/idle-shutdown.ts`, which `test/audition/checks.test.ts` shows each check now fails. Each run was scored again with the fixed checks, which are the ones round two runs.

**Round one found a bug.** A tool that isn't idempotent runs twice when one model response asks for several calls: once a call's result is journaled, the run acts again, and a call whose child has replied and stopped, but whose result is still in the mailbox, is spawned again. Haiku-2 found it on task 3, as a refund charged twice, and worked around it with one call per step; its reviewer narrowed it to the cause. It reproduces on 0.4.0 from npm and on `src/`. It breaks the promise of [0003](0003-unfinished-steps-retry-only-when-safe.md), and it's fixed, with a test of its own, in the commit after this record's.

Mistakes made in more than one run, with where the agent was and the fix for T7:

| Mistake | Runs | Where | Fix |
| --- | --- | --- | --- |
| Expected `settle()` to wait for, or be stuck on, work outside the kit's actors: a `readRun` before a `startRun`, a hung tool, `terminate` | 11, in five tasks: all of task 3's but one, task 2's sonnet-3 and haiku-3, task 4's haiku-1 and haiku-3, task 1's sonnet-1, task 6's haiku-2 | Troupe's `settle` and `SettleTimeoutError` TSDoc, and the README's "Testing agents", which shows only spawn then settle | The guide: what `settle` and `advance` drive and what they don't, and to drive time until a promise settles. Troupe: a warning on `settle` |
| Simulated a crash without stopping the first process, or with its model shared across the restart, or on a real system and SQLite | 5, all in task 2 | The README's "Testing agents", which has no restart | The guide and the README: a crash recipe, with `kit.shutdown()`, a new kit and a new model on the same persistence. An `@example` on `scriptedModel` for a call that never answers |
| Read `dist/*.js` for what the TSDoc doesn't say | 21, in five tasks: every run of tasks 3 and 4 | `delegate` (what a sub-run is handed, what the parent hears when it stops), `replay` (how its stand-in is named), `ToolDef.idempotent` (what an interrupted call returns), `startRun` (a run already hosted) | Warnings on each, saying it |
| No way to reach a run another `startRun` hosts, so every solution kept a module-level map of handles | 6, all of task 3; hit at runtime by sonnet-1 and haiku-3 | `startRun`'s "is already running" error | A clearer error, naming the handle. Whether to add a way to get it is for T6 |
| Used an interface where `JsonValue` is wanted | 3: task 1's haiku-1, task 3's sonnet-1 and haiku-1 | `tool()`'s output, with the task's `Order` | A warning on `ToolDef` and `JsonValue`: declare a type, or spread it |
| Misread what a budget counts or compares | 4: task 5's haiku-1 and haiku-2 (a changed budget is a divergence), task 4's haiku-2 and haiku-3 (retries and `maxSteps`) | `Budget.maxSteps`, "Model calls per run", beside `maxAttemptsPerStep`, and `replay`'s "a budget the run would break" | Warnings on `Budget.maxSteps` and `ReplayOptions.assume` |
| Copied the README's testing example's gaps: persistence on the wall clock, a kit never shut down | 4, all in task 1 | The README's "Testing agents" | Fix the example |
| Named `replay`'s stand-in model other than the recorded one | 2, task 5's sonnet-1 (fixed after a failed try) and haiku-1 (kept, and fails the fixed check) | `AgentEnv`'s TSDoc, read as "the model doesn't matter" | A warning and an `@example` on `replay` |
| Assumed a handful of runs lands on every node, so a leave test had nothing to test | 2, task 6's sonnet-2 and haiku-2, the biggest cost in each | `shardRuns`' TSDoc and the README's "Runs across nodes" | A warning on `shardRuns`: a run's node is its shard's owner by hash, so test a leave with about 30 runs. Telling which node holds a run needs Troupe to export it |
| A `decide` sent to a run that's finishing is never answered | 2, task 3's sonnet-2 and sonnet-3 | `RunHandle.decide` on a finished ticket started again | Reproduced in T7: the host stopped on the run's report and dropped the decision. `decide` now answers `notWaiting` once `done` settles, with a test |

Single runs worth a fix: a test that expected the last allowed response's tool calls to run (`Budget.maxSteps`), `readRun`'s `outcome` taken for an object (an `@example` on `readRun`), `RecordedRun.events` taken for `RunEvent`s, an own idempotency key that merges two refunds of the same amount (`ToolContext.idempotencyKey`), and a sub-run's id called internal though the README documents it. Four runs of task 6 worked out from the TSDoc that a tool's `timeoutMs`, `handoffMs` and `shardRuns`' `timeoutMs` have to be raised together, which a line on `handoffMs` would save.

Three things round one shows beyond the table. The README is too long to read in one go: every task 1 run's `cat README.md` overflowed the tool's output, and Haiku went to the declarations instead. Agents look for a guide: 12 of 36 runs read Troupe's `llms.txt`, and Steadfast has none until T7. And a reference solution can be wrong in the same way: task 3's can't decide two pending refunds in one process, and with no `parse`, its approval check compares an amount nobody checked was a number.

### Round two, on the fixes

36 runs on 2026-12-04, on the same Mac, Node and Claude Code, of a tarball packed from a clean build of `0ee626f` (0.4.1 with T6's review and T7's fixes, `llms.txt` among them) with Troupe 1.5.1 from npm, whose `settle` has round one's warning. The tasks and checks were round one's, as fixed. They cost $4.78 in all ($4.06 on Sonnet, $0.72 on Haiku) and took 65 minutes. Every run ended by itself, and every agent's own tests passed. The data is in [data/0030-round-2-2026-12-04.json](data/0030-round-2-2026-12-04.json).

| Task | Model | Passed | Turns | Tries | Failed tries | Corrections | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Support agent | Sonnet | 3 of 3 | 9 | 3 | 0 | 0 | $0.19 | 68 s |
| | Haiku | 3 of 3 | 20 | 3 | 1 | 0 | $0.03 | 109 s |
| 2. Recovery | Sonnet | 3 of 3 | 5 | 1 | 0 | 0 | $0.14 | 46 s |
| | Haiku | 3 of 3 | 19 | 4 | 2 | 0 | $0.04 | 142 s |
| 3. Approval | Sonnet | 3 of 3 | 15 | 3 | 1 | 0 | $0.37 | 128 s |
| | Haiku | 3 of 3 | 24 | 6 | 3 | 2 | $0.04 | 204 s |
| 4. Sub-agent | Sonnet | 3 of 3 | 7 | 1 | 0 | 0 | $0.18 | 53 s |
| | Haiku | 3 of 3 | 14 | 3 | 1 | 0 | $0.03 | 94 s |
| 5. Replay | Sonnet | 3 of 3 | 10 | 4 | 0 | 0 | $0.19 | 63 s |
| | Haiku | 3 of 3 | 12 | 2 | 0 | 0 | $0.02 | 81 s |
| 6. Cluster | Sonnet | 3 of 3 | 13 | 2 | 0 | 0 | $0.30 | 93 s |
| | Haiku | 3 of 3 | 16 | 3 | 1 | 0 | $0.04 | 185 s |

36 of 36 passed, against 34. Sonnet's median turns fell in five tasks of six, most in recovery (13 to 5) and sub-agents (13 to 7), and it had no failed try at the median in five tasks, against one. Haiku's fell in five tasks too, most in approval (34 to 24) and cluster (21 to 16). The round cost a third less. The same reviewing as round one's, one reviewer per task, each report read against the transcripts, found what's below.

**Every run read `llms.txt`,** all 36, against none in round one, which had none to read, and 15 read the README, against nearly all. Most read it with `cd` into the package and a relative `cat`, which the harness didn't count, so `summarize` now does, with a test, and the data file's lists are recounted with it.

Round one's mistakes, in round two:

| Mistake | Round one | Round two |
| --- | --- | --- |
| `settle()` taken to wait for work outside the kit | 11, in five tasks | 4, all in task 3, in a new shape (below). None in tasks 1, 2, 4 and 6 |
| A crash simulated without stopping the first process | 5 | 0: all six task 2 runs followed the recipe |
| Read `dist/*.js` for what the TSDoc doesn't say | 21 | 7, five of them in task 3 |
| No way to reach a run another `startRun` hosts | 6, two hit the error | Every task 3 solution keeps a map of handles, as the docs now say to; none hit the error |
| An interface where `JsonValue` is wanted | 3 | 2, each fixed in a turn from `tsc`'s error |
| What a budget counts | 4 | 0 |
| The README's testing example's gaps | 4 | 2, as a kit at module level (below) |
| `replay`'s stand-in named otherwise | 2 | 0: all six named it as recorded, and five said why |
| A handful of runs taken to land on every node | 2 | 0: five started 30, and one started 12 and checked the node it took away held some |
| A `decide` to a finishing run unanswered | 2 | 0 |

Mistakes made in more than one run in round two, and their fixes, which are in the commit that adds this section and haven't had a round of their own:

| Mistake | Runs | Where | Fix |
| --- | --- | --- | --- |
| Settled the kit before the test's own code had reached the run: a function that awaits `readRun` before it calls `startRun` or `decide` | 4, task 3's sonnet-3, haiku-1, haiku-2 and haiku-3 | Their own `decideRefund`, after the guide's "Neither waits for a promise your test holds", which they read as being about `done` | The guide: a pitfall, an `until` that settles and advances until a promise settles, and its approvals example written as a desk's own read-then-decide, which a test shows one `settle` doesn't finish. `readRun` and the README say it too |
| Read compiled JS | 7: task 3's every run but haiku-3, task 1's haiku-3, task 6's sonnet-1 | `start-run.js` in four, for another way to reach a hosted run; Troupe's `kit.js`; `tool.js`, for what a thrown error becomes; a grep of `shard-runs.js` | A warning on `ToolDef.run`. None for `start-run.js`: there is no other way, which the error, `startRun` and the guide say, and a lookup is after 1.0 (the spec's question 9) |
| Made the kit at module level: replaced in `beforeEach` and never shut down, or shared and shut after the first test | 4: task 1's sonnet-1 and sonnet-2, task 3's haiku-1, task 4's sonnet-2 | The guide's program, a script whose kit is made at the top | The guide: in a test file, make the kit in `beforeEach`, and why |
| Recorded or replayed on the wall clock, as the README's replay example does | 3, task 5's sonnet-3, haiku-1 and haiku-3 | The README's "Evals on replay", which records on a real system with `Date.now` | The example says to record on the kit in a test, and `replay` says the agents' own persistence and clock aren't used |
| An interface where `JsonValue` is wanted | 2, task 3's haiku-2 and haiku-3 | `tool<LookupInput, Order>`, with explicit type arguments | The guide's pitfall quotes `tsc`'s message, so the error leads to it |
| Left `handoffMs` and a tool's `timeoutMs` at their defaults, so a leave cuts off a read of 30 to 60 s | 2, task 6's haiku-1 and haiku-3, kept | `handoffMs`' "Raise them together", read as advice for slow tools | `handoffMs` and the guide say the defaults themselves don't fit together |

Single runs: an idempotency key built from the input, kept, since a call the model makes again gets a new key, which round one saw once too (`ToolContext.idempotencyKey` and the guide now say what the key does and doesn't stop); a crash test that made a new `inMemoryPersistence` inside the helper that builds agents, and resumed on an empty journal; `state.approvals` iterated as an array; `readRun` given an agent on a new persistence; and `needsApproval` on an unparsed amount. No round found a package bug beyond round one's.

**What helped.** The guide most: every run read it, and what it says first shows in the solutions, such as `type` for tools' input and output, `ctx.idempotencyKey`, and the idempotent lookup beside a refund that isn't. Recipes did better than rules. The crash recipe took round one's crash mistakes to none, and `replay`'s `@example` took the stand-in's name to none. Warnings on the declaration an agent had open worked where the question was narrow: budgets, `shardRuns`' 30 runs, `delegate`, `decide`. Fixing the bug behind the unanswered `decide`, rather than warning about it, ended it.

**What didn't.** A rule an agent has read isn't one it applies to code shaped otherwise. The `settle` rule held everywhere but in task 3, where the promise was the test's own function's, and the interface rule held until a run wrote explicit type arguments. Four runs read the guide and copied its script's module-level kit into a test file, so a guide's code teaches more than its prose, gaps and all, as round one's README example did. A warning that reads as advice for an unusual case, `handoffMs`', didn't stop two runs keeping defaults it rules out. And where the API has a gap, reaching a hosted run, docs only stop agents hitting it: they still go to the code for a way round.

### Round three: a long run, on 1.1.0

Milestone 7's first stretch goal asked whether agents with only the package find `AgentOptions.context` and set it sensibly. Round three adds a seventh task for it, and runs only that one.

- **Task 7,** `audition/tasks/7-long-run.md`: a contract reviewer with one tool, `read_page`, for contracts of up to 500 pages of about 3,000 tokens, on a model with a 200,000-token window. A review must get through the whole contract in one run and never send the model more than its window. The prompt doesn't mention compaction or summaries.
- **Its check,** `audition/checks/7-long-run.ts`, runs a 150-page contract, about 450,000 tokens, on the testkit. Its model reads a page a step and counts a token for every 4 characters of what it's sent. It refuses a request over the window with a `ModelError` that can't be retried, as a provider does, and writes a summary when it's asked with `compacting`. The run must complete with no request over the window and every page read once. The agent must set `context.compactAt`, at no less than a quarter of the window, and leave the summary to `deps.model`. The upper bound is the window itself. It fails on `broken/7-long-run/review.ts`, with no `context` ("more than its 200,000-token window, after 67 pages"), on `low.ts`, at 5,000 ("compacted 50 times in 150 pages"), and on `steps.ts`, on the default 50 model calls, which `test/audition/checks.test.ts` shows. On 1.1.0 from npm, `--reference` passes and `--broken` fails.

6 runs on 2026-12-07, on the same Mac, Node 26.12.1 and Claude Code 2.1.325, of `@kylewillett/steadfast@1.1.0` from npm with Troupe 1.5.1 from npm. They cost $1.22 in all ($1.08 on Sonnet, $0.15 on Haiku) and took 19 minutes. Every run ended by itself, and every agent's own tests passed. The data is in [data/0030-round-3-2026-12-07.json](data/0030-round-3-2026-12-07.json).

| Task | Model | Passed | Turns | Tries | Failed tries | Corrections | Cost | Time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7. Long run | Sonnet | 3 of 3 | 14 | 4 | 2 | 0 | $0.36 | 148 s |
| | Haiku | 3 of 3 | 21 | 6 | 2 | 1 | $0.05 | 242 s |

**Every run found `context`, and set it sensibly.** Each read `llms.txt` in its first or second tool call, found `compactAt` there, and read `ContextOptions` or the README's "Long runs" next. Five set `compactAt` to 100,000, half the window, and haiku-1 to 120,000. None set `summarizer`, so the summary was the agent's own model's, as the TSDoc recommends. Every run raised `maxSteps` above its default of 50, to 600 or 1,000, and said a compaction isn't a step. Every test exercised a compaction and asserted it happened, and two Sonnet runs also crashed a run mid-review and resumed it. The guide is what made this work: it names `context` in its list of exports and has a section of its own.

Half the window isn't a mistake. Four of the five gave a sound reason, room for a step that reads several pages at once. Sonnet-1's summary said "The summary request is sent the whole transcript, so compaction triggers at half the window". It read `compactAt`'s "since the summarizing call is sent the whole transcript as well" as doubling the request, though its code comment had it right. The TSDoc gave no arithmetic, and now does: the largest request is about `compactAt` plus one step's results, the summarizing call is that and its prompt, not twice it, and a worked bound of about 190,000 for this task's numbers. The README and the guide say the same. This states the headroom, not a recommended value, which [0033](0033-what-compaction-costs-and-keeps.md) decided against.

Mistakes made in more than one run, and their fixes, which are in the commit that adds this section and haven't had a round of their own:

| Mistake | Runs | Where | Fix |
| --- | --- | --- | --- |
| Drove a run of hundreds of steps with one `kit.settle()`, which throws `SettleTimeoutError` after 1,000 event-loop ticks, about 250 steps, though nothing is stuck | All 6, each fixed with a loop of its own: five catch the error and settle again, and haiku-3 drove the scheduler itself | The README's "Long runs" and the guide, whose runs fit in one settle. The guide's `until` called `settle` without catching it. Troupe's message said "0 actor(s) still busy", which haiku-2 and haiku-3 read as the cap misfiring. Four runs read Troupe's `dist/testkit/kit.js` | The guide: a pitfall, and `until` settles again on the error, up to 5 times. `test/readme.test.ts` runs the guide's `until` on 600 steps, which one settle doesn't finish, and on a stuck actor, which it still fails. The README's "Long runs" says it. Troupe's message is raised (milestone 7's open question 12) |
| Found that a `scriptedModel` function entry can't tell the summarizing call from a step's | 3: every Haiku run. The Sonnets wrote a `Model` of their own from the start, as the README's example does | `ScriptEntry`, and the guide's "put a `say` where the run compacts", which needs the test to know the step | `ScriptEntry` and `scriptedModel` say a function entry isn't given the call's options, so when the step isn't known, write a `Model` that reads `compacting`. The guide and the README say it too. Passing the options to a function entry would change the API, so it's left to a later minor (open question 12) |

Single runs: haiku-1 read `dist/run/compaction.js` and found the summarizing call by the wording of its prompt, which it kept in its test; `scriptedModel` now says not to. Haiku-3 wrapped `deps.model` to refuse a request over the window by its own estimate, 3 characters a token. That's harmless here, but it can refuse a request the provider would take. It guarded against one step whose tool results overflow, which compaction can't help with. Haiku-1 left slack in `maxSteps` for retries, which aren't steps. The harness doesn't count a README read by `grep`, so two Haiku runs' reads of "Long runs" are missing from their lists of files read.

**What it shows.** An agent with only the package finds `context` when the guide lists it, and sets it from the window rather than low. What it gets wrong is the testing around a long run, not the option: the kit's limits and the scripted model's, which no earlier task had reached. The fixes are again where the agents were: the guide's helper, which every run read, and the declaration each had open.

## Consequences

- Audition costs tokens on the runner's login, so it never runs in CI. A round on a release is a person's choice.
- The tasks and checks are fixed for both rounds, so round two measures the docs, not new tasks.
- Round two's own fixes are unmeasured. A round on 1.0, or after a change to the guide, would show whether they helped; it's a person's choice, as above.
- Round three's fixes are unmeasured too. A round of task 7 after a change to the guide would show whether they helped.
- The guide is now what agents read first, so its code is held to what it teaches, not only to running: a test that copies its shape should be right.
- A check that's wrong misleads as much as a missing one, which is why each is proven against a broken solution, on `src/` in CI and on the published package by `--broken`.
