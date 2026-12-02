# 0030. Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong

- **Status:** Proposed
- **Date:** 2026-12-02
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
| A `decide` sent to a run that's finishing is never answered | 2, task 3's sonnet-2 and sonnet-3 | `RunHandle.decide` on a finished ticket started again | Reported from two timeouts, not yet reproduced. T7 confirms it, then answers it `notWaiting` or warns on `decide` |

Single runs worth a fix: a test that expected the last allowed response's tool calls to run (`Budget.maxSteps`), `readRun`'s `outcome` taken for an object (an `@example` on `readRun`), `RecordedRun.events` taken for `RunEvent`s, an own idempotency key that merges two refunds of the same amount (`ToolContext.idempotencyKey`), and a sub-run's id called internal though the README documents it. Four runs of task 6 worked out from the TSDoc that a tool's `timeoutMs`, `handoffMs` and `shardRuns`' `timeoutMs` have to be raised together, which a line on `handoffMs` would save.

Three things round one shows beyond the table. The README is too long to read in one go: every task 1 run's `cat README.md` overflowed the tool's output, and Haiku went to the declarations instead. Agents look for a guide: 12 of 36 runs read Troupe's `llms.txt`, and Steadfast has none until T7. And a reference solution can be wrong in the same way: task 3's can't decide two pending refunds in one process, and with no `parse`, its approval check compares an amount nobody checked was a number.

## Consequences

- Audition costs tokens on the runner's login, so it never runs in CI. A round on a release is a person's choice.
- The tasks and checks are fixed for both rounds, so round two measures the docs, not new tasks.
- A check that's wrong misleads as much as a missing one, which is why each is proven against a broken solution, on `src/` in CI and on the published package by `--broken`.
