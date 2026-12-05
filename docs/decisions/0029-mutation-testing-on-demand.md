# 0029. Mutation testing covers the run's fold and the invariants, and runs on demand, not on every push

- **Status:** Accepted
- **Date:** 2026-12-03
- **Milestone:** 6

## Context

Two pieces of Steadfast are trusted by everything else. One is the run's fold, `onEvent` in `src/run/state.ts`, and what derives from its state: the budgets in `budget.ts`, the approval checks in `approvals.ts`, and the model request in `request.ts`. A run is its fold over its journal ([0001](0001-a-run-is-a-persistent-actor.md)), so a bug there makes a run resume in the wrong place, and every recovery test would replay it faithfully. The other is the invariants, `src/evals/invariants.ts` and `cluster-invariants.ts`, with the readings of a history in `history.ts` that the cluster's invariants rest on ([0017](0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md), [0023](0023-runs-are-rehearsed-on-three-nodes.md)). An invariant that passes a history it should fail turns every passing seed into nothing. The planted bugs test one way for each invariant to fail, and nothing tests the rest.

AGENTS.md's rule, to break each key behaviour by hand and see a test fail, covers what a task's author thought of. Troupe hit the same gap in its own milestone 6 and closed it with mutation testing ([Troupe's 0047](https://github.com/Fours/troupe/blob/main/docs/decisions/0047-mutation-testing-on-demand.md)), so this follows it.

## Decision

[Stryker](https://stryker-mutator.io), with its Vitest runner, mutates two targets, one at a time, and checks that the tests notice each mutant. `npm run mutate` runs both, through `scripts/mutate.ts`, and prints a row per file: killed, timed out, survived, no coverage, compile errors and the score.

- **Two targets, each with only its own tests.**
  - **fold:** `src/run/state.ts`, `budget.ts`, `approvals.ts` and `request.ts`. It runs against every test that runs a run on the testkit, reads one, or resumes one from a journal: `test/run/`, `test/steps/`, `test/testkit/`, and the top-level tests of agents, delegation, journals, `readRun`, `startRun`, tools, models and JSON. The evals' rehearsals reach the fold too, but they'd turn a run of seconds into one of many minutes, and they test the fold no better than the recovery tests do.
  - **invariants:** `src/evals/invariants.ts`, `cluster-invariants.ts` and `history.ts`. It runs against each invariant's tests on hand-edited histories, the planted bugs' hunts on one node and on three, and the recorded cases rehearsed on the cluster. `history.ts` wasn't in the spec's list, but the cluster's invariants trust its `entityInstances` and `pastTheMargin`, so a survivor there is an invariant passing what it shouldn't, as much as one in the invariants themselves.

  The list is in `scripts/mutate.ts`, which passes each target's tests to `vitest.mutate.config.ts`, a config with the main config's aliases and none of its coverage settings.
- **Troupe's settings.** `perTest` coverage, so each mutant runs only the tests that reach it. The TypeScript checker, on `tsconfig.build.json`, with `prioritizePerformanceOverAccuracy`: 726 of the 1,664 mutants, 44%, don't compile, and Vitest's esbuild would otherwise run them and some would survive as noise. Static mutants run too. A `timeoutFactor` of 3, since the hunts slow down when eight runners share the machine. Each target has its own sandbox and incremental file, and `--incremental` retests only what changed, which is how the survivors were worked through.
- **The quick tests first.** Stryker's runner stops a mutant's run at its first failing test, and runs a target's files one at a time, in the order Vitest's sequencer gives, which is slowest first. So `vitest.mutate.config.ts` has a sequencer that runs them in the order `scripts/mutate.ts` lists them: the edge tests on hand-made histories, which take milliseconds, then the edited rehearsals, then the hunts and the cluster cases, which take seconds each. A mutant the edge tests kill never waits on a hunt. This, with the edge tests, took the invariants' run from 2,074 s to 147 s (see Evidence).
- **A floor per target.** Each target's floor is its recorded score, rounded down: 97 for the fold and 97 for the invariants. `scripts/mutate.ts` fails, naming the target, when a run scores below it. T5 splits the run actor's command handler and the invariants into smaller functions, and its check that a mutation run "scores no lower than T4's" is this floor.
- **Every survivor is killed or listed.** A survivor that some input could tell apart from the code is a missing test, and gets one. One that no input can is equivalent, and is listed below with why. None is hidden with a `// Stryker disable` comment.
- **Built in the test, never at module level.** Stryker turns a mutant on after a test file's module code has run, so an invariant or agent built at module level is built with every mutant off. The invariants' tests already built theirs in each test, the new ones do too, and AGENTS.md now says so.
- **Histories built by hand.** Most survivors were at edges a rehearsal never reaches: two things in one ms, a respawn exactly at a bound, a fault ending exactly as a drain began, an outcome changed without its text. `test/evals/hand-made.ts` builds a history entry by entry, on the committed 4211 recording's journal, so each edge can be placed exactly, and each test checks the whole violation, message and all, since the message is what a user reads when a seed fails.
- **On demand, not on every push.** The Mutation workflow (`.github/workflows/mutate.yml`) runs `npm run mutate` on `workflow_dispatch`, uploads Stryker's HTML and JSON reports, and fails below a floor. A recorded run's scores go in `data/`, with `--record`. AGENTS.md says a change to a mutated file runs its target before it's committed.

### Equivalent mutants

Line numbers are those of the run after milestone 6's T5 split the complex functions (2026-12-03), and each row names the function its code is in now, so it can be found again when lines move. Several rest on what a history can hold: a node runs one incarnation at a time, and an incarnation makes no entry after its process ends, as Troupe's README describes the history.

**The fold**, 5:

| Line | Mutant | Why no input tells it apart |
| --- | --- | --- |
| `state.ts` 66 | `case 'toolUse'`'s `return` removed, in `outcomeOf` | It falls through to `case 'paused'`, which returns `'failed'` as well. |
| `state.ts` 237 | `: []` → `['Stryker was here']`, in `inCallOrder` | Unreachable: while tools are pending, the last turn is the response that called them. And an order holding no call id sorts the same as an empty one, since `indexOf` is -1 for every result. |
| `budget.ts` 115 | `budget.deadlineMs !== undefined` → `true`, in `deadlinePassed` | Without a deadline of its own, `own` is `undefined`, so the comparison after it is false unless the limit is `undefined` too, and a run whose deadline passed has one or the other. |
| `budget.ts` 116 | `limits.deadlineAt === undefined` → `false`, in `deadlinePassed` | With no limit, `deadlineOf` is the run's own deadline, so the comparison after it is true anyway. |
| `approvals.ts` 77 | `typeof input !== 'object'` → `false`, in `hasTask` | A string, number or boolean has no `task` property, so the check after it is false for them anyway. |

**The invariants**, 19:

| Line | Mutant | Why no input tells it apart |
| --- | --- | --- |
| `invariants.ts` 79 | `?? ''` → `'Stryker was here!'`, for the recorded root's text | The text is missing only when the recorded root never finished. Its outcome is then `undefined`, which no rehearsed root's outcome matches, and the message names only the outcome. |
| `invariants.ts` 87 | `rootAgent === undefined` → `false`, in `endsAsRecorded` | `find` then looks for a run whose agent is `undefined`, finds none, and returns no violation, as the early return does. |
| `invariants.ts` 155 | `?? ''` → `'Stryker was here!'`, for a run's agent in `atMostOnceEffects` | No agent has either name, so `idempotent` finds no tool and says `true` either way. |
| `invariants.ts` 312 | `?? ''` → `'Stryker was here!'`, for a call's tool in `expectedEnding` | No tool has either name, so the call is taken as idempotent either way. |
| `invariants.ts` 520 | `pauses.length === 0` → `false`, in `staleCaller` | With no pauses, no call woke from one, so every call gets `undefined` either way. The early return only saves reading the instances. |
| `invariants.ts` 562 | `plus < where` → `<=`, and → `false`, in `writtenAt` | `+` and `@` are never at one index. With `+` before `@`, the count is read from text that holds the `@`, which is `NaN`, so no event is marked written either way. |
| `invariants.ts` 600 | `moved = true` → `false`, in `clearFrom` | `faultWindows` lists faults in order of their end, so once one moves `clear` to its end, every fault before it in the list has ended, and a second pass never moves it. |
| `cluster-invariants.ts` 88 | `found.length === 0` → `false`, in `oneLiveInstance` | Mapping an empty list gives an empty list. |
| `cluster-invariants.ts` 311 | `f !== leave` → `true`, in `drainsCleanly`'s `leaveViolations` | The leave itself never disturbs a drain: `disturbs` is false for it. |
| `cluster-invariants.ts` 325 | `i.inc === stop.inc` → `true`, in `cutOffCalls`' `drained` | The node's earlier incarnations' instances all ended at their stops, before this one started, so none is live as it leaves. |
| `cluster-invariants.ts` 331 | `c.n.time > S` → `false`, in `cutOffCalls` | An incarnation makes no note after its exit. |
| `cluster-invariants.ts` 333 | `?? ''` → `'Stryker was here!'`, in `cutOffCalls` | `split` always returns at least one string. |
| `history.ts` 60 | `open.delete(key)` → removed, for a stop in `entityInstances` | A stopped incarnation publishes nothing more, and a restart is a new incarnation, whose keys are its own, so nothing closes the instance again. |
| `history.ts` 65, 74 | `i.inc === e.inc` → `true`, for a stop and for a lost lease, in `entityInstances` | When a node's incarnation stops or loses a lease, its earlier incarnations' instances have all ended, and no later one has begun. |
| `history.ts` 84 | the defaults of `type`, `shard` and `id` → other strings, three | The pattern's three groups match at least one character each, so the defaults are never used. |

## Alternatives considered

| Option | Why not |
| --- | --- |
| Run it in CI on every push | The invariants' run takes 147 s on a laptop, and longer on GitHub's two runners, against seconds for each push's checks that a change already ran. On demand, with a floor, catches the same regressions whenever someone asks, and AGENTS.md says to ask whenever a mutated file changes. |
| One target with all seven files | `perTest` coverage would still send each mutant in the fold to the hunts, which run runs and so reach the fold, and the fold's run would go from seconds to many minutes. |
| The evals' rehearsals in the fold's tests | They reach the fold through every run they rehearse, but a mutant they'd kill is one the recovery tests kill first, and each would cost a rehearsal. |
| `// Stryker disable` comments at each equivalent mutant | The reports would read 100%, but the fold and the invariants, the code a reader most needs to trust, would carry a tool's markup. A table here can be checked against the code just as well, as Troupe found. |
| Vitest's own order, slowest files first | The first run took 2,074 s for the invariants. Every mutant the hunts would kill waited for them, and every survivor ran them all. |
| Without the TypeScript checker | Vitest's esbuild strips types, so mutants that don't compile would run anyway, and some would survive as noise. |
| Mutating the adapters' mappings or `rehearse-run.ts`'s option checks too | Recorded responses and seeds test those, and a mutation run across them would take hours. They're a stretch goal of milestone 6. |

## Evidence

**Setup:** an Apple M5 Pro, macOS 26.4.1 (darwin 25.4.0), Node 26.12.1, Stryker 10.1.1 and Vitest 4.1.12. The command is `npm run mutate -- --record`, with Stryker's default of 8 test runners.

**Scores before and after:**

| File | Before: killed, timed out / survived, no coverage | Before | After: killed, timed out / survived, no coverage | After |
| --- | --- | --- | --- | --- |
| `run/state.ts` | 74, 0 / 10, 1 | 87.05% | 83, 0 / 1, 1 | 97.64% |
| `run/budget.ts` | 44, 0 / 2, 0 | 95.65% | 44, 0 / 2, 0 | 95.65% |
| `run/approvals.ts` | 40, 0 / 20, 2 | 64.51% | 61, 0 / 1, 0 | 98.38% |
| `run/request.ts` | 0, 0 / 0, 0 | 100.00% | 0, 0 / 0, 0 | 100.00% |
| The fold, all four | 158, 0 / 32, 3 | 81.86% | 188, 0 / 4, 1 | 97.40% |
| `evals/invariants.ts` | 242, 21 / 92, 11 | 71.85% | 352, 6 / 6, 2 | 97.81% |
| `evals/cluster-invariants.ts` | 165, 38 / 78, 3 | 71.47% | 278, 1 / 4, 1 | 98.23% |
| `evals/history.ts` | 33, 14 / 42, 6 | 49.47% | 89, 0 / 3, 3 | 93.68% |
| The invariants, all three | 440, 73 / 212, 20 | 68.85% | 719, 7 / 13, 6 | 97.44% |

Before is the first run, before any test was added ([raw data](data/0029-mutation-2026-12-03-before.json)), with Vitest's own order. It took 36 s for the fold and 2,074 s for the invariants. After is the recorded run ([raw data](data/0029-mutation-2026-12-03.json)), with the files in listed order: 27 s and 147 s. The 5 and 19 survivors are the two tables above, one for one, so after is 100% of the mutants some input can tell apart. `request.ts`' five mutants don't compile. Of the invariants' seven timeouts, six are `clearFrom`'s loop made endless, and one makes `failoverWithin` skip every kill, so a hunt runs every seed.

**What killed them:**

- **The fold, at its edges.** `test/run/fold-edges.test.ts` folds hand-made events: an approval asked or decided for another step, or for a call nobody asked about; one call decided while another waits; a response that stops for one reason with tool calls for another; a later step's results finishing out of order; a field that must be missing, not `undefined`; and the unknown event's message, whole. It calls the approval checks with what no scripted run sends: an unknown tool, arguments the adapter couldn't read, a tool that never asks, and a delegation's input as `null`, an array, a string, or a task that isn't a string.
- **Approval timers.** `test/run/approvals.test.ts` now has three calls in one step, each with a timeout, and one decided. If every call's timer had one key, as a mutant made it, starting the third replaced the second's, and the second never timed out.
- **The invariants, at their edges.** `test/evals/invariants-edges.test.ts` and `cluster-invariants-edges.test.ts`, on hand-made histories, cover:
  - endings: an outcome changed without its text and the other way round, an ending of exactly 80 characters, two roots each excused only by its own tree, and a run of another agent with the root's id;
  - bounds: a model call in the ms its response was written, a run finished or cut short exactly at its bound, a respawn exactly at a failover's bound or a ms past it, and a drain that ran exactly to its handoff;
  - budgets: tokens exactly a step past the budget, a deadline exactly its grace and twice the drift away, from a run that didn't start at 0, and a fault that begins at the deadline or after it;
  - a pause: on another node, still under way, ending just as the node called, or a run that moved to the same node's next incarnation;
  - drains: a call on another node, on the node's earlier incarnation, or in the exit's very ms, a tool's result written after the exit, interrupted or not, and each kind of fault that does or doesn't disturb a drain;
  - the readings: a path that only ends like an entity's, a lease lost on another shard or by another node, a fault with no beginning, jumps out of order in the plan, and drift going either way.

**No bugs found.** Unlike Troupe's run, every survivor was a missing test or an equivalent mutant. Nothing in `src/` changed.

**The workflow, on demand:** its first run ([47143598480](https://github.com/Fours/steadfast/actions/runs/47143598480)), on GitHub's `ubuntu-latest` with Node 24 and two test runners, scored the same as the recorded run on every file, with the same survivors. It took 101 s for the fold and 779 s for the invariants: 15 minutes in all, inside the job's 60.

**After T5's split (2026-12-03):** milestone 6's T5 split the fold's `onEvent` into a function per event, `budgetViolations` into a step per limit, and `drainsCleanly`'s `check` into named steps, under lint's complexity limit of 15, and the run was redone ([raw data](data/0029-mutation-2026-12-03-after-t5.json)). The fold scored 97.44%: 191 killed, 4 survived and 1 with no coverage, in 32 s. The invariants scored 97.46%: 723 killed, 7 timed out, 13 survived and 6 with no coverage, in 166 s. Both are above T4's, and above their floors. The survivors are the same 5 and 19 mutants as before, one for one, at the lines the tables above now give.

**After T6 (2026-12-03):** milestone 6's T6 added `subRunClosed` to the fold. The fold scored 97.54%: 199 killed, 4 survived and 1 with no coverage. The invariants, whose code T6 didn't change but whose tests gained cases they don't know, scored 97.46% again. The survivors are the same as before. One new survivor, the fold's check that a run had finished before it counted a closing sub-run, was a check nothing needed, since only `runFinished` fills the list of sub-runs being closed, so it was removed rather than listed as equivalent.

**After milestone 7's T1 (2026-12-04):** T1 added compaction ([0031](0031-a-run-compacts-its-own-transcript.md)): `transcriptCompacted` in the fold, and a fifth file in the fold's target, `run/compaction.ts`, which says when a run compacts, what the summary is asked and what counts as one. Its first run scored 81.63% on the new file, with 9 survivors: the six pieces of the summary prompt, which every test read from its constant, and three that no input could tell apart: a phase check behind a pending check that only a running run passes, and a backwards loop's bounds, where a missing turn and the input's turn are never a response. The prompt's wording is now pinned in `test/run/fold-edges.test.ts`, and the other two were simplified away rather than listed. The fold then scored 98.00%: 246 killed, 4 survived and 1 with no coverage, in 32 s, with `run/compaction.ts` at 100%. The survivors are the same as before.

**After milestone 7's T2 (2026-12-05):** T2 added `compactsCleanly` to `invariants.ts`, taught `endsAsRecorded`, `noRepeatedCalls` and `budgetsHold` about a summary, and keyed a summary apart from its step's call in `cluster-invariants.ts` ([0034](0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own.md)). Its first run scored 96.70%, under the floor, with 8 new survivors and 1 new mutant with no coverage in `invariants.ts`. Five were missing tests, now in `test/evals/compaction-invariants-edges.test.ts`: a paused response with a transcript longer than two turns, a summary for a later step asked once an earlier one was written, a summary asked again by a node that woke from a pause, a model call's attempts running out, and a summary's at steps and counts of two digits, or quoted after other text. Two were checks no history can tell apart, simplified away rather than listed: waiting on the model, a run's last turn is a response only when that response paused, and a finished run has no tools pending. The invariants then scored 97.75%: 821 killed, 7 timed out, 13 survived and 6 with no coverage, in 190 s, with `invariants.ts` at 98.25%. The survivors are the same 19 as before, one for one. Their lines have moved: in `invariants.ts`, 79, 87, 155, 312, 520, 562 and 600 are now 86, 94, 168, 470, 686, 728 and 766, and in `cluster-invariants.ts`, 88, 311, 325, 331 and 333 are now 91, 325, 339, 345 and 347.

## Consequences

- A change to the fold or the invariants has a test of its tests. A change that leaves them less tested shows up as a lower score, or a survivor that isn't in the tables above.
- The tables have to be kept up. A change that moves lines shifts their numbers, so each row names its function as well as its line, and the next run's survivors must still match them one for one.
- Tests in a target's list can't build an invariant or an agent at module level.
- The invariants' run is slow because the hunts are, and a mutant that silences an invariant makes its hunt run every seed. If it gets slower, the hunts' seed counts are the first thing to look at.
