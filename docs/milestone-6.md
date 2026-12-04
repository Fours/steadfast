# Milestone 6: 1.0: the API's shape, journals across versions, and hardening

Source: [roadmap](roadmap.md), Milestones → 6, added when milestone 5 was done, as its open question 8 answered: 1.0 comes after an API review and hardening of every entry point together, not after a milestone's worth of new API. The checks follow Troupe's milestone 6 (`../troupe/docs/milestone-6.md`), and the promise follows Troupe's [0039](https://github.com/Fours/troupe/blob/main/docs/decisions/0039-what-1-0-promises.md). Carries milestone 1's open question 7, milestone 2's 3, 5, 6, 8 and 9, milestone 4's 10 to 12, and milestone 5's 11 and T8's note on handoffs. Open questions 1 to 7 answered in spec review on 2026-12-02.

## Outcome

`@kylewillett/steadfast` 1.0.0 on npm, with a written promise of what a minor version won't break, and four checks that hold it to that promise, each one a reviewer can run:

- **The API's shape.** A report of every public declaration, per entry point, committed to the repo. CI fails when the build's declarations differ from it, so a changed signature is a deliberate, reviewed commit.
- **Journals across versions.** A durable runtime's journals outlive the version that wrote them. From 1.0.0, each release's journals, finished and stopped mid-run, are committed as fixtures, and every later build reads each one with `readRun` and resumes each unfinished one to the end. Journals from 0.x are read as well as they happen to be, and aren't promised (open question 1).
- **Mutation testing** on the code everything else trusts: the run's fold, its budgets and approvals, and the invariants that make a passing seed mean something. Every mutant that survives is killed by a stronger test or written down as equivalent, with a reason.
- **Audition:** coding agents that have never seen Steadfast get the npm package and nothing else, and a handful of real tasks, each checked by a test the agent never sees. Round one runs on 0.4.0, before the review, so what agents get wrong can still change a name. What they get wrong becomes TSDoc examples, warnings, clearer errors and a guide for agents, and round two shows whether that helped.

On the way, the run actor's command handler and the other functions over a complexity of 15 are split up, and lint holds `src/` to that limit. The open questions carried from earlier milestones are each settled as before 1.0 or after it, and the ones that would change a default or a meaning after 1.0 are done now.

**Demo at the end:**

```bash
npm install @kylewillett/steadfast@1
```

and the README's quick starts work as they say. `docs/api/` holds the API report. `test/fixtures/journals/1.0.0/` holds the release's journals, and the changelog's 1.0.0 entry links to the record of what 1.0 promises. `npm run mutate` prints a score per file. The Audition record has a table of tasks, runs before and after, and what agents got wrong. `steadfast.kylewillett.com/llms.txt` is live.

## Scope

In scope:

- **An API report** of each entry point's public declarations, built from `dist/`, committed, and checked by `check:package`
- **Journals across versions:** a script that records a release's journals as fixtures, tests that fold and resume them, and a version in `runStarted`, from 1.0.0 on
- **The review:** every export's name, TSDoc and readiness, the open unions, and a record of what 1.0 promises
- **The carried open questions,** each settled as before 1.0 or after, and the before-1.0 ones done
- **Mutation testing** with Stryker on the fold, budgets, approvals and invariants. Not in CI on every push
- **Splitting the complex functions,** with a lint rule that holds the limit, and proof that recordings and seeds play out the same
- **Audition:** tasks, hidden checks, two rounds, and the fixes between them
- **A guide for agents**, `llms.txt`, on the site and in the package, with its code typechecked and run like the README's
- **1.0.0** on npm, after your approval of the tag

Out of scope:

| Item | Where |
| --- | --- |
| New runtime features. A fix that Audition or the review shows the API needs, such as a clearer error or a rename, is in scope. A feature either suggests goes in Open questions | After 1.0, as minor versions |
| Context management (milestone 2's open question 6) | A milestone of its own after 1.0. A new event for it is a minor version once `RunEvent` is open (open question 2) |
| Approving with changes, who may decide, a tool that finishes a run, nudges and a last turn, opting a tool out of retries, a progress signal for declined text, telling watchers of a handoff | After 1.0, as minor versions, if T6 finds each one additive (open question 6) |
| Mutation testing on the cluster, `rehearse-run.ts`'s drawing or the adapters' mappings. Seeds and recorded responses test those, and a mutation run across them would take hours | Stretch goals |
| A cluster with nodes on two Steadfast versions | Stretch goals |
| Changes to Troupe. If the review finds Steadfast needs one, it's raised there, as milestones 1 to 5 did | Troupe |

Design for these without building them:

- **Runs don't change.** Nothing in this milestone changes what a run journals or does, except where T6 settles a carried question before 1.0, and each such change is named in the changelog. The recordings in `examples/` and `docs/decisions/data/` replay unchanged unless T6 says why one doesn't.
- **What's public is what's listed.** `test/package.test.ts`'s lists stay the one source of what each entry point exports, and the API report and the review both read from them.

## Design

### The API report

As Troupe's [0046](https://github.com/Fours/troupe/blob/main/docs/decisions/0046-the-api-is-a-committed-report.md): [API Extractor](https://api-extractor.com) writes one `.api.md` per entry point, from `dist/`'s declarations, into `docs/api/`. Six entry points, `.`, `/testkit`, `/anthropic`, `/openai`, `/evals` and `/cluster`, means six configs, generated from `scripts/entry-points.ts`'s list, which `test/package.test.ts` reads and `test/api.test.ts` checks against `package.json`, so a new entry point can't be missed. (The configs were to come from `test/package.test.ts` itself, but a script can't import a test file; see [0026](decisions/0026-the-api-is-a-committed-report.md).)

`npm run api` rewrites the reports, and `check:package` checks them, failing when a report differs from the build. A report changes only in a commit that means to change the API, and from 1.0 a line removed or changed outside a major version needs a reason in the changelog, which AGENTS.md says.

Two things differ from Troupe. The adapters were expected to name types from the provider SDKs, so API Extractor would need them installed; in T1 they turned out not to, since the adapters' clients are structurally typed. And `/cluster` names Troupe's `Cluster` type, so the report shows which of Troupe's types Steadfast's API leans on, which the review needs.

### Journals across versions

A run's journal can be months old when it's read. A deploy of a new version recovers every unfinished run from journals the old one wrote, and `readRun`, recordings and the run view read finished ones for as long as they're kept. The journal's event types have grown fields in every milestone, each optional and documented as "Missing in a journal from before milestone N", but no test reads a journal another version actually wrote.

The promise starts at 1.0.0 (open question 1). Journals from 0.x are read as well as they happen to be: the fields milestones 1 to 5 added are optional, so most will fold, but no fixture holds them to it. The 1.0.0 changelog says so, and suggests letting 0.x runs finish before upgrading.

- **A script,** `scripts/record-journals.ts`, runs scripted runs on Troupe's in-memory journal against a build of Steadfast, either `dist/` or a version installed from npm in a clean folder of its own, and writes each journal stream, events, tags and sequence numbers, as JSON to `test/fixtures/journals/<version>/`, with what that version's `readRun` printed for each run beside it. It never runs in CI, since a release's folder comes from npm.
- **What the runs cover:** a finished run; one stopped mid-model-call and one mid-tool, idempotent and not; a tree with sub-runs; a pending approval and a decided one; a cancelled run; a run that hit a budget; failed attempts; and a run with snapshots. A run stopped mid-way is a journal with no `runFinished`, as a kill leaves it.
- **The test,** `test/journals.test.ts`, loads every folder into the testkit's journal and checks that `readRun` folds each run to the state its version printed, and that each unfinished run, started on the current build with a scripted model, resumes at the step it was on and finishes. An unfinished tool that isn't idempotent is reported to the model, never run again ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)).
- **Before 1.0.0,** T2 records from `dist/` into `test/fixtures/journals/unreleased/`, which proves the script and the test, and is recorded again whenever T6 changes what a run journals. T8 replaces it with `1.0.0/`, recorded from npm. From then on a folder is never changed, and every release adds its own as part of its release task, which AGENTS.md says.
- **Snapshots.** The run's snapshots are at version 4. A snapshot whose version isn't the reader's must be skipped and the run folded from its events, which a fixture with a hand-made older snapshot shows, so that a 1.x that changes the snapshot's shape still reads an older 1.x's journal.
- **A version in `runStarted`.** From 1.0, `runStarted` journals the Steadfast version that started the run, as an optional field, so a reader can say which version wrote a journal. A journal from a newer minor version than the reader may hold an event type the reader doesn't know. The fold refuses it with an error that names both versions, rather than skipping it and resuming the run in the wrong place.

### The review, and what 1.0 promises

Every export of every entry point is reviewed for its name, its TSDoc and whether it's ready to promise, as Troupe's 0039 did, and milestone 3's T5 did for 0.1.0. Audition's round one comes first, so a name agents misread can still change.

The record, 0028, says what a minor version won't break:

- **The exports,** exactly the names on `test/package.test.ts`'s lists, and their documented behaviour. Nothing else is public: not `dist/`'s other files, nor the wording of errors and violation messages.
- **The journal.** Every journal a 1.x release writes is folded and resumed by every later 1.x, as each release's fixtures show. Journals from 0.x, and from a newer version than the reader, aren't promised. Stream names (`run-<agent>-<runId>`) and tags (`steadfast.run`, `steadfast.approval`) are part of it, since projections are built on them.
- **Open unions.** A minor version can add cases, so code that `switch`es over them needs a `default`, and each one's TSDoc says so. The candidates: `RunEvent` and fields on an event, progress events, `StepError`'s kinds, fault kinds in `STEP_FAULTS`, history entries, and a run's messages. `Outcome` stays closed, since a caller acting on how a run ended needs to know every way it can, so a new outcome waits for 2.0 (open question 2).
- **Messages between nodes.** A run's messages cross the wire on a cluster, so during a rolling deploy one version sends them to another. Within a major version they can gain optional fields only.
- **Recordings and replay lines.** A recording from any 1.x replays on any later 1.x, since it's journals and agents. A rehearsal's seed and replay line are promised within one version only, as Troupe's are, since any fix changes what a seed's run does. A replay line carries the version that recorded it, as Troupe's do.
- **Peers and Node.** Troupe's peer range only narrows in a major version. So do the provider SDKs' ranges, and the Node lines.
- **Defaults** can be tuned in a minor version, and the changelog names each change.

### The carried open questions

Each is settled in T6 as one of: done before 1.0, because after it the change would be major; or after 1.0, because it can arrive as a minor version. The test is whether it changes a default, a meaning or a journal's shape. A new option, a new event or a new field is additive once the unions are open.

| Question | From | Proposed |
| --- | --- | --- |
| Scripted call ids collide across steps: `callTool`'s default id is `<name>_1` | Milestone 4, 12 | **Before 1.0.** A `/testkit` default, and invariants rely on ids being unique. Default to `<name>_<step>_<n>`. Recordings keep their recorded ids |
| A cancelled sub-run's usage is lost to its parent's `treeUsage` | Milestone 2, 8 | **Before 1.0.** A run waits for its closing sub-runs' usage, up to the closing timeout, before it journals `runFinished` (open question 5) |
| Retrying a tool's failure vs reporting it | Milestone 1, 7 | After 1.0: a tool option, defaulting to today's behaviour |
| Approving with changes; who may decide | Milestone 2, 3 and 5 | After 1.0: an optional field on `approvalDecided`, and a tool option |
| Context management | Milestone 2, 6 | After 1.0, a milestone of its own |
| A streamed preview of declined text | Milestone 2, 9 | After 1.0: a new progress event, once progress events are open |
| A tool that finishes a run; nudges and a last turn | Milestone 4, 10 and 11 | After 1.0: tool and agent options |
| Troupe exporting `instances` and `pastTheMargin` | Milestone 5, 11 | Raise with Troupe. Steadfast's API doesn't change either way |
| Telling watchers a run is moving | Milestone 5, T8 | After 1.0: a new message, internal to a run's watch |

### Mutation testing

As Troupe's [0047](https://github.com/Fours/troupe/blob/main/docs/decisions/0047-mutation-testing-on-demand.md): Stryker, with its Vitest runner, on the code that the rest of the tests trust and that a quiet bug would hurt most.

- **The fold,** `src/run/state.ts`, and what it derives: `budget.ts`, `approvals.ts` and `request.ts`. A run is its fold over its journal. A mutant that survives here is a run that resumes wrong and no test notices.
- **The invariants,** `src/evals/invariants.ts` and `cluster-invariants.ts`. A mutant that survives here is an invariant that passes a history it should fail, which makes every passing seed worth less. Their tests are the hand-made histories each invariant fails on, and the planted bugs' hunts.

`npm run mutate` runs both and writes its report to `mutation/` (ignored). A recorded run's scores go in `docs/decisions/data/`. Each survivor is killed by a new or stronger test, or listed in the record as equivalent, with why. It runs on demand in a `workflow_dispatch` job, not on every push.

### Splitting the complex functions

ESLint's `complexity` rule, at 15, flags twenty functions in `src/`. The worst are the run actor's command handler, `onCommand` in `src/run/actor.ts` (70), the adapters' `settingsOf` (33 and 20) and the OpenAI mapping's `fromResponse` (33), `rehearseRun`'s `checkOptions` (31) and `checkFaults` (28), `clusterInvariants`' `check` (27), `tool` (27), and the follower's `receive` (26). The fold's `onEvent` is 20.

`onCommand` is a `switch` over every message a run takes, so it splits by message into named handlers. Option checkers are long lists of independent checks, so they become table-driven or split by group. The invariants split into named steps. Then the rule is on for `src/` at 15.

The one thing that mustn't change is what a run does. The recordings in `examples/` and `docs/decisions/data/` replay unchanged, T2's journals fold and resume as before, and a test hashes the histories of seeds 1 to 1,000 of the example's rehearsal on one node and on three, recorded before the split starts. This comes after mutation testing, so the fold's and the invariants' tests are as strong as they'll get before their code moves.

### Audition

As Troupe's [0048](https://github.com/Fours/troupe/blob/main/docs/decisions/0048-audition.md), whose harness this reuses: a task, a hidden check, and an agent with nothing but the package, in a clean folder outside the repo.

- **Tasks,** in `audition/tasks/`, each a prompt written as a user would ask, with no hints from the repo. Six, covering what users do:
  1. An agent with two tools, one of them not idempotent, run to the end with a scripted model on the testkit
  2. The same agent killed mid-tool and recovered from its journal, with the tool that isn't idempotent never run twice
  3. A tool that needs a person's approval, decided after a restart
  4. A sub-agent with its own budget, and cancelling the tree
  5. Recording a run and replaying it against a changed system prompt, and reading where it departs
  6. Three in-memory nodes with `shardRuns`, a run started on one and followed from another through a graceful leave
- **Checks,** in `audition/checks/`, each a test of the solution's behaviour: the run finished with the right outcome, the tool ran once, the approval went through, the replay named the departure. Agents never see them.
- **A clean folder** for each run, with the package from a tarball and Troupe from npm, and nothing else: no repo, no AGENTS.md, no records. What an agent learns, it learns from the README, the `.d.ts` files and their TSDoc, and errors.
- **What's recorded:** whether the check passed, the tries the agent needed, what it read, and each mistake and where it went wrong. Transcripts go in `audition/runs/` (ignored), and a summary in the record.

Round one runs on 0.4.0 as published, before the review. Round two runs on the build with T6's and T7's fixes. A mistake made in more than one run gets a fix where the agent was when it went wrong: an `@example` in the TSDoc of what it called, a warning where the pitfall is, a clearer error, or the guide for agents.

### A guide for agents

`llms.txt`, in the [llms.txt](https://llmstxt.org) convention, gives an agent Steadfast's model in one read: a run as a persistent actor and its journal, steps as supervised children, what's retried and what isn't, approvals, budgets, sub-runs, the testkit's scripted models on virtual time, recordings and replay, the cluster, the entry points, and the pitfalls. It links to the README's sections for the rest. The site serves it at `steadfast.kylewillett.com/llms.txt`, and the package ships it at its root. Its code is typechecked and run by `test/readme.test.ts`, like the README's.

What it says comes from Audition's round one, so it's written in T7.

## Tasks

Do these in order, except T3, which can run any time after T1, since it runs on 0.4.0 from npm. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. The API report | Done | 45ca11c |
| T2. Journals across versions | Done | 9cb6988 |
| T3. Audition, round one | Done | 912ae9d |
| T4. Mutation testing | Done | 6e8604e |
| T5. Splitting the complex functions | Done | ae0ef76 |
| T6. The review, and what 1.0 promises | Done | 9c8e12a |
| T7. The fixes, the guide for agents, and round two | Done | 0ee626f |
| T8. 1.0.0 | Done | e157d5b |

### T1. The API report

Write [0026](#decision-records).

- API Extractor configs for the six entry points, generated from `scripts/entry-points.ts`'s list, which `test/package.test.ts` reads, and `npm run api`
- `docs/api/`, with a report per entry point
- `check:package` checks the reports, and AGENTS.md says when a report may change

**Done when:**

- [x] Each of the six entry points has a report in `docs/api/`, and a test fails if an entry point on `test/package.test.ts`'s list has no config
- [x] Making an optional field required, changing a parameter's type, or removing an export makes `check:package` fail, and each is shown failing once
- [x] Changing only a TSDoc comment's wording doesn't fail it, or the record says why it does
- [x] CI runs the check

### T2. Journals across versions

Write [0027](#decision-records).

- `scripts/record-journals.ts`, and its output from `dist/` in `test/fixtures/journals/unreleased/`
- `test/journals.test.ts`
- The version in `runStarted`, and the fold's error for an event it doesn't know

**Done when:**

- [x] The script records, from `dist/` or from a version on npm, every run "Journals across versions" lists
- [x] `readRun` folds every fixture to the state its version printed
- [x] Every unfinished run resumes on the current build at the step it was on and finishes, with no tool that isn't idempotent run again
- [x] A snapshot whose version isn't the reader's is skipped and the run folds from its events
- [x] A journal with an event type the fold doesn't know fails with an error naming the versions, and a test shows it
- [x] A new run's `runStarted` carries the version, and `test/version.test.ts` holds it to `package.json`'s

### T3. Audition, round one

Write [0030](#decision-records), with round one's results.

- The tasks, the checks, and the way to run a task in a clean folder, from Troupe's harness
- Three runs of each task per model on 0.4.0 as published

**Done when:**

- [x] Each check passes on a reference solution and fails on a broken one, such as an agent whose tool runs twice after a kill
- [x] A run's folder holds the package and nothing from the repo, and a test shows it
- [x] Round one's results are in 0030: each task's passes, tries and mistakes, and the mistakes made in more than one run

### T4. Mutation testing

Write [0029](#decision-records).

- Stryker with its Vitest runner, on the fold and the invariants, and `npm run mutate`
- A `workflow_dispatch` job that runs it
- Tests that kill the survivors

**Done when:**

- [x] `npm run mutate` runs both targets and prints a score per file
- [x] Every surviving mutant is killed by a new or stronger test, or listed in 0029 as equivalent, with why
- [x] The final run's scores are in `docs/decisions/data/`, and 0029's Evidence has the scores before and after
- [x] The job runs in CI on demand, and passed once

### T5. Splitting the complex functions

- A test that hashes the histories of the example's rehearsal, seeds 1 to 1,000, on one node and on three, recorded before the split
- `onCommand`, the option checkers, the invariants, the mappings and the rest under the limit
- ESLint's `complexity` rule on `src/`

**Done when:**

- [x] Lint fails on a function in `src/` over a complexity of 15, and none is over it
- [x] Seeds 1 to 1,000 give byte-identical histories, on one node and on three, before and after
- [x] The recordings and T2's journals replay and resume unchanged, and the planted bugs' hunts find what they found
- [x] A mutation run on the split code scores no lower than T4's

The histories were hashed in [bfea26b](https://github.com/Fours/steadfast/commit/bfea26b), before any function moved, and that commit's `histories` job passed on them in CI: `test/fixtures/histories.json` holds a SHA-256 per case and node count, of each seed's history as a line of JSON. `npm test` checks every case on one node and the approved case's first 25 seeds on three, since 100 passed 100 s under coverage on CI's runners, and `npm run test:histories` checks them all, in a CI job of its own, since three nodes' 3,000 seeds take about ten minutes. A change that means to change what a run does, such as T6's settling of open question 5, records them again with `npm run histories:record`, in the commit that makes it.

The run actor's `onCommand` is a table of handlers, one per message type, which TypeScript holds to every type `RunMsg` has. `act` and `onSignal` split into the steps they take, and the fold's `onEvent` into a function per event. The option checkers split by group, in the order they checked before, so a bad option gets the same first error. The invariants split into named steps. `test/lint.test.ts` checks the rule is on for `src/` and off outside it, and that a function with 16 paths fails it.

A mutation run on the split code scored 97.44% on the fold and 97.46% on the invariants, against T4's 97.40% and 97.44%, with the same survivors, one for one ([0029](decisions/0029-mutation-testing-on-demand.md)'s Evidence). Breaking a split on purpose, by starting an approval's timer 1 ms late, changed the timed-out case's hash and no other. The hashes caught one real change, too: splitting `responseDeparture`, which the rehearsal's model awaits, into async helpers added microtask turns, so a model's reply landed after another actor's work in the same ms, and seeds 152, 393 and 844 of the approved case on three nodes ran differently. The split keeps the old awaits now, and says why.

Outside `src/`, nine functions in the demo, the examples, the scripts and one test are over 15 too. The rule stays on `src/`, the package, as the spec says, and they're left as they are.

### T6. The review, and what 1.0 promises

Write [0028](#decision-records).

- Every export reviewed, with round one's findings beside it
- Each carried open question settled, and the before-1.0 ones done
- The open unions' TSDoc, and a `default` wherever Steadfast's own code switches over one
- A replay line that carries its version

**Done when:**

- [x] 0028 has a table of every entry point, its names, and what the review found, and anything renamed or removed is in the changelog with why
- [x] Each open union's TSDoc says a minor version can add to it, and the run view and the invariants skip a case they don't know, which a test shows
- [x] Each carried question is in 0028 as before 1.0 or after, and each before-1.0 one has its test
- [x] A replay line from another version that doesn't reproduce names both versions, and one from before 1.0, with none, still runs
- [x] The API reports show only the changes 0028 lists

[0028](decisions/0028-what-1-0-promises.md) reviews 163 names across six entry points. Nothing is removed or renamed. The open unions are the ones open question 2 meant, plus `StopReason` and `Turn`, which a user's own adapter switches over. `test/unions.test.ts` checks each one's TSDoc, and that `Outcome` says it's closed. The run view shows a run as of the event before one it doesn't know, and says the run is from a later version. The invariants skip a history entry or an event they don't know, except `journalFolds`, whose job is to say that a journal can't be folded (`test/evals/unknown-cases.test.ts`).

Two carried questions were settled before 1.0. Scripted calls default to `<name>_<step>_<n>`, numbered by the model's step. A cancelled sub-run's usage reaches its parent's journal, but not as open question 5's answer put it. A run doesn't wait before it journals `runFinished`. It journals `runFinished` as it did, then a new event, `subRunClosed`, as each closing sub-run reports, up to the closing timeout. Waiting would have kept a cancelled run's end, and the progress, the report and `done` behind it, for as long as the slowest sub-run took to close. It would also have needed a new phase between running and finished, which every reader of the state would have to learn. The journal still holds everything the report says. `runFinished`'s meaning doesn't change, and a reader before 1.0 that sees a run as finished still does. A new journal fixture, `tree-cancelled`, holds the event.

A replay line needed Troupe: its decoder refuses keys it doesn't know, so Steadfast couldn't add its version to the line by itself. Troupe 1.5.0 lets a scenario give its own version ([Troupe's 0055](https://github.com/Fours/troupe/blob/main/docs/decisions/0055-a-scenario-can-give-its-own-version.md)), and the peer range is `^1.5.0`. `rehearseRun` and `rehearseCluster` give Steadfast's.

### T7. The fixes, the guide for agents, and round two

- A fix for each mistake made in more than one run in round one, where the agent went wrong
- `llms.txt`, on the site and in the package, with its code typechecked and run
- Round two, three runs of each task per model, on the fixed build

**Done when:**

- [x] Each mistake 0030 lists has a fix, or a reason it doesn't
- [x] `llms.txt` is in the tarball and in the site's build, and `test/readme.test.ts` typechecks and runs its code
- [x] Round two's results are in 0030, beside round one's, and 0030 says what helped and what didn't
- [x] The write-up cites 0026 to 0030, which `test/demo/records.test.ts` checks

*Done (2026-12-04): round one's fixes and `llms.txt` in `0ee626f`, round two in the next commit. Round two ran on a tarball of `0ee626f` with Troupe 1.5.1: 36 of 36 passed, for $4.78 and 65 minutes, and every run read `llms.txt`. Round one's crash, budget, stand-in, 30-runs and `decide` mistakes didn't recur. Its `settle` mistake came back only in task 3, as a test's own code awaiting `readRun` before it reached the run, and round two's fixes for that and five others are in its commit, unmeasured by a round of their own. The harness now counts reads relative to a `cd` into the package, which its round two summaries missed.*

### T8. 1.0.0

- The changelog, with every change since 0.4.0 and a link to 0028, and the version in `package.json` and `src/version.ts`
- The README's status line, which still says 0.3.0 is on npm, and its note that 0.x can break the API
- `test/fixtures/journals/1.0.0/`, recorded from npm, in place of `unreleased/`, and AGENTS.md's release steps say every release adds its folder
- Tag, publish and smoke from npm, after your approval of the tag, and deploy the site

**Done when:**

- [x] The changelog lists every change, and every line removed or changed in an API report since 0.4.0 has a reason
- [x] `check:package` and the smoke test pass from a tarball on Node 22, 24 and 26
- [x] CI passes on the lowest Troupe in the peer range and on the locked one
- [x] After your approval in chat, `v1.0.0` is tagged and published with provenance, and the quick starts work from npm
- [x] `test/fixtures/journals/1.0.0/` is recorded from the published package, and the test folds and resumes it
- [x] `steadfast.kylewillett.com/llms.txt` is live, and the deployed site passes the Playwright suite

*Done (2026-12-04): `v1.0.0` tagged on `e157d5b` and published by the release workflow with provenance. The changelog's 1.0.0 entry gives a reason for each line changed in the API reports since 0.4.0, rebuilt from 0.4.0's tarball: none was removed or renamed. `runStarted` journals the version, so the example's recordings and the rehearsal's hashes were recorded again, with the version the only change. The tarball, and then 1.0.0 from npm, passed the smoke test on Node 22, 24 and 26. CI passed on Troupe 1.5.0, which is both the range's lowest and the locked one, and the fixtures from npm ran on 1.5.1, the range's newest, after a re-run of the Playwright job, whose first run timed out installing Chromium's packages from a slow mirror. `test/fixtures/journals/1.0.0/` was recorded from npm and replaces `unreleased/`, with the version the only change. 0.4.0's journals, recorded from npm, also folded and resumed on 1.0.0, uncommitted, since 0.x isn't promised. The site is deployed, `llms.txt` on it matches the repo's, and all 38 Playwright tests passed against it.*

## Stretch goals

Only after T8, and only if the milestone is otherwise done.

- **Two versions in one cluster.** A rolling deploy from 0.4.0 to 1.0.0, a node at a time, with runs in flight and a kill while the cluster is mixed, as Troupe's [0051](https://github.com/Fours/troupe/blob/main/docs/decisions/0051-two-versions-in-one-cluster.md) did. T2's fixtures show a new version resumes an old one's journals in one process. This would show it does so while the old one is still running beside it.
- **Mutation testing on `rehearse-run.ts`'s option checks and the adapters' mappings,** if T4's run time leaves room.
- **Audition in CI,** if a round costs little enough to run on each release.

## Definition of done

- [x] T1 to T8 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `coverage`, `build` and `check:package` all pass, locally and in CI, and so do the Playwright job, `example:eval`, `test:cluster` and `cluster:smoke`.
- [x] Line coverage is at least 90% for `src/`.
- [x] There are no runtime dependencies besides the Troupe peer, and both adapters' SDKs are optional peers.
- [x] `src/` builds with no Node types and imports no Node built-ins.
- [x] No test calls a real model.
- [x] The API reports, 1.0.0's journals, the mutation scores and both Audition rounds are in the repo.
- [x] `@kylewillett/steadfast` 1.0.0 is on npm with provenance, and `llms.txt` is live on the site.
- [x] Records 0026 to 0030 are Accepted, each with its evidence.

## Decision records

This milestone adds these, as Proposed, and accepts them once their tests pass. Read [0001](decisions/0001-a-run-is-a-persistent-actor.md), [0003](decisions/0003-unfinished-steps-retry-only-when-safe.md), [0014](decisions/0014-publish-from-ci-with-provenance.md), [0015](decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md) and [0020](decisions/0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md) first, and Troupe's 0039 and 0046 to 0048, since these build on them.

| # | Decision | Task |
| --- | --- | --- |
| 0026 | The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit | T1 |
| 0027 | From 1.0.0, each release's journals are fixtures, and every later 1.x folds and resumes them | T2 |
| 0028 | What 1.0 promises: the export lists, the journal, open unions, and a replay line within its version | T6 |
| 0029 | Mutation testing covers the fold and the invariants, and runs on demand | T4 |
| 0030 | Audition: what agents with only the package got wrong, what was fixed, and whether it helped | T3, T7 |

## Open questions

1. **What a journal promises across versions.** Options:
   - (a) Every journal any release from 0.1.0 wrote is folded and resumed by every 1.x. A journal from a newer version than the reader isn't promised, and the fold refuses an event it doesn't know, naming both versions.
   - (b) Only journals from 1.0.0 on are promised, and older ones are read as well as they happen to be.
   - (c) As (a), and a newer journal is read too, skipping events the reader doesn't know.

   Recommendation: (a). There are five releases, all on npm, so the fixtures cost a script run each, and anyone running 0.x has journals that a 1.0 deploy will recover. (c) sounds kinder, but a fold that skips an event it doesn't know resumes a run in the wrong place, which is the one thing a durable runtime mustn't do. A rollback to an older minor version, with newer runs in flight, fails loudly rather than wrongly.

   *Answer (spec review, 2026-12-02): (b), only journals from 1.0.0 on. 0.x journals are read as well as they happen to be, and the 1.0.0 changelog says so. A journal from a newer version than the reader is refused, naming both versions, since (c), skipping what the reader doesn't know, wasn't chosen.*

2. **Which unions are open.** Options: every union a user might `switch` over, as Troupe's 0039 made them; or every one but `Outcome`, which stays closed, so a new way for a run to end is a major version. Recommendation: every one but `Outcome`. A caller that acts on how a run ended, by paging someone or retrying it, needs to know it has covered every case, and a run has ended the same eight ways since milestone 1. `RunEvent` must be open, or context management after 1.0 would be a 2.0.

   *Answer (spec review, 2026-12-02): every one but `Outcome`, which stays closed.*

3. **Audition.** Options: two rounds, as above, on Sonnet 5.5 and Haiku 5.5, three runs each per task, which is seventy-two runs; one round, after the fixes the review makes; or none. Recommendation: two rounds on both models. Troupe's round two showed fourteen of seventeen mistakes gone, and agents are how most people will try Steadfast. Round one on 0.4.0, before the review, lets it change names while that's still free. It reuses Troupe's harness, so it's tasks and checks, not tooling.

   *Answer (spec review, 2026-12-02): two rounds, on Sonnet 5.5 and Haiku 5.5, three runs of each task per model, round one on 0.4.0 before the review.*

4. **The complexity limit.** Options: 15 on `src/`, as Troupe's; 20; or no limit, splitting only `onCommand`. Recommendation: 15, as Troupe. The run's command handler at 70 is the function a reader most needs to follow, and a limit that matches Troupe's means one rule across both packages.

   *Answer (spec review, 2026-12-02): 15 on `src/`, as Troupe's.*

5. **A cancelled sub-run's usage** (milestone 2's open question 8). The parent's journal has ended by the time a cancelled sub-run reports, so the root's `treeUsage` undercounts what the tree spent. Options:
   - (a) The report adds what its closing sub-runs used, and `readRun`'s `treeUsage` is documented as the journal's count, which may be less.
   - (b) A run waits for its closing sub-runs' usage before it journals `runFinished`, so the journal has it, at the cost of a slower cancel, up to the closing timeout.
   - (c) Leave it, and document the undercount.

   Recommendation: (b). The journal is the run ([0001](decisions/0001-a-run-is-a-persistent-actor.md)), so a report that says something the journal doesn't breaks the rule every other part of Steadfast keeps, and a cancel already waits for its tree to close. It changes when `runFinished` is journaled, so it's before 1.0 or never.

   *Answer (spec review, 2026-12-02): (b). A run waits for its closing sub-runs' usage, up to the closing timeout, before it journals `runFinished`.*

6. **The test for "after 1.0".** The carried questions marked after 1.0 above assume each can be added without breaking anything. Options: accept the table as proposed, and let T6 move any it finds isn't additive; or do every carried question before 1.0. Recommendation: the table. Most of them are features with no evidence yet that a user needs them, and 1.0 is a promise about what exists, not a list of everything that might.

   *Answer (spec review, 2026-12-02): the table as proposed. T6 moves any it finds isn't additive to before 1.0.*

7. **Troupe.** Nothing here looks like it needs Troupe changed. Milestone 5's open question 11, exporting `instances` and `pastTheMargin` from `/rehearsal`, is still to raise, and doesn't touch Steadfast's API. Recommendation: raise it with Troupe during T4, since the invariants' tests are open then, and keep `src/evals/history.ts`'s readings until a Troupe release has them.

   *Answer (spec review, 2026-12-02): raise it with Troupe during T4, and keep `src/evals/history.ts`'s readings until a Troupe release has them.*

   *Raised in T4 (2026-12-03), in Troupe's roadmap under "Later ideas" ([b3c5de0](https://github.com/Fours/troupe/commit/b3c5de0)). T4 also mutates `history.ts`, so its readings are tested as hard as the invariants until then.*

   *T6 did need Troupe changed: a replay line couldn't carry Steadfast's version without it. Troupe 1.5.0 added a scenario's own version ([Troupe's 0055](https://github.com/Fours/troupe/blob/main/docs/decisions/0055-a-scenario-can-give-its-own-version.md)).*

8. **A tool that isn't idempotent runs twice** (found by Audition's round one, [0030](decisions/0030-audition.md)). When one model response asks for several tool calls, the run acts again as each result is journaled, and spawns again a call whose child has replied and stopped but whose result is still in its mailbox. It's in 0.4.0, and breaks [0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)'s promise. Options: (a) fix it now, with a test, as its own commit before T4, and release 0.4.1 so 0.4 users have it; (b) fix it now, and ship it with 1.0; (c) fix it in T7 with Audition's other fixes. Recommendation: (a). It moves money twice in the one case the runtime exists to prevent, and round two should run on a build without it.

   *Answer (2026-12-02): fixed before T4, with a test of a step whose calls all finish before any is journaled. Released as 0.4.1 (2026-12-03), from main, so it carries T1 and T2 as well.*

9. **Reaching a run another `startRun` hosts** (Audition's round one). Every task 3 solution kept a module-level map of `RunHandle`s, since a second `startRun` on a hosted run throws and nothing returns the first handle. Options: (a) a clearer error only; (b) `startRun` on a hosted run returns a handle to it; (c) a way to look a hosted run up. Recommendation: settle it in T6's review, since (b) changes what `startRun` means, and do (a) in T7 whatever T6 decides.

   *Answer (T6, 2026-12-03): (a) in T7, and (c) after 1.0 if anyone needs it, since a lookup is additive. Not (b): returning the first handle would ignore the second call's `input` and `onProgress` without a word ([0028](decisions/0028-what-1-0-promises.md)).*

10. **Troupe, from Audition** (round one). Two fixes belong in Troupe: a warning on `TestKit.settle` and `SettleTimeoutError` that a promise awaited outside a handler neither blocks nor is moved by `settle`, and a public way to tell which node owns an entity, which Steadfast would expose for a run. Recommendation: raise both with Troupe in T7, alongside Steadfast's own fixes.

   *Answer (T7, 2026-12-03): the warning is in Troupe 1.5.1, a release of docs only, on `TestKit.settle` and `SettleTimeoutError` and in its `llms.txt`, so round two's agents read it. The owner of an entity is a feature, so it's in Troupe's roadmap under "Later ideas" ([d349206](https://github.com/Fours/troupe/commit/d349206)), and `shardRuns`' TSDoc says to start about 30 runs until then.*
