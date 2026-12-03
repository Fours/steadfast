# 0028. What 1.0 promises: the export lists, the journal, open unions, and a replay line within its version

- **Status:** Accepted
- **Date:** 2026-12-03
- **Milestone:** 6
- **Supersedes, in part:** [0008](0008-cancellation-is-journaled-in-every-run.md)'s consequence that a cancelled sub-run's usage never reaches its parent

## Context

Semver says what a major version is for, not what this package's public API is, and for a durable runtime some of it isn't obvious. A run's journal outlives the version that wrote it. A cluster in a rolling deploy runs two versions side by side, sending each other a run's messages. Users `switch` over `RunEvent`, progress, a replay's `Divergence` and a rehearsal's fault kinds, and every milestone so far has added cases to at least one of them. A rehearsal's seed is meant to give the same run every time, but any fix changes what a seed's run does. Troupe settled the same questions for its 1.0 in [its 0039](https://github.com/Fours/troupe/blob/main/docs/decisions/0039-what-1-0-promises.md), and Steadfast's answers follow it, adding what Troupe doesn't have: journals of runs and their unions.

The milestone 6 spec also carried nine questions from earlier milestones, each to be settled before 1.0, if after it the change would break something, or after it, if it can arrive in a minor version. Round one of Audition ([0030](0030-audition.md)) ran on 0.4.0 before this review, so a name agents misread could still change.

## Decision

From 1.0.0, a change that breaks any of the following waits for a major version.

- **The exports.** Exactly the names on each entry point's list in `test/package.test.ts`, and their documented behaviour: 163 names on six entry points, in the table below. Nothing else is public: not `dist/`'s other files, not what the package's own tests and scripts reach under `src/`, and not the wording of errors and violation messages.
- **The journal.** Every journal a 1.x release writes is folded by `readRun` and resumed to its end by every later 1.x, which each release's fixtures in `test/fixtures/journals/` show ([0027](0027-each-releases-journals-are-fixtures.md)). Stream names, `run-<agent>-<runId>`, and the tags `steadfast.run` and `steadfast.approval` are part of it, since projections are built on them. Journals from 0.x are read as well as they happen to be, and a journal from a newer version than the reader isn't promised: the fold refuses an event it doesn't know, naming both versions.
- **Open unions.** A minor version can add cases to these, so code that `switch`es over them needs a `default`, and each one's TSDoc says so:
  - `.`: `RunEvent`, and optional fields on an event; `RunProgress`; `RunMsg`; `StopReason`; `Turn`; and the reasons of `StartReply`, `CancelReply` and `DecideReply`;
  - `/evals`: `Divergence`, and fields on one; `CaseOutcome`; `StepFault` and `STEP_FAULTS`; `ReplayAssumption`; and `INVARIANTS` and `CLUSTER_INVARIANTS`, with `AgentRunInvariant` and `ClusterInvariant`.

  A Rehearsal history's entry kinds are Troupe's, open by its 0039, and the notes Steadfast writes to a history are not public. Removing a case, or changing what one means, is major.
- **`Outcome` stays closed.** A caller that acts on how a run ended, by paging someone or starting it again, must know it has covered every case, and a run has ended the same eight ways since milestone 1. A new outcome waits for 2.0. Its TSDoc says so.
- **Messages between nodes.** On a cluster, `RunMsg`, `RunProgress` and `RunReport` cross the wire, so in a rolling deploy one version sends them to another. Within a major version the messages for callers, `status`, `cancel`, `decide`, `start` and `watch`, gain optional fields only, and a run, a follower and its watchers skip a progress type they don't know. `RunMsg`'s internal cases, sent by a run to itself, its children and its timers, are exported so the type is complete and can change in any version, since they never leave the node.
- **Recordings and replay lines.** A recording is journals and agent specs ([0015](0015-a-recording-is-a-run-trees-journals-and-its-agents.md)), so a recording from any 1.x replays on any later 1.x, as its journals fold. A rehearsal's seed and its replay line are promised within one version only, as Troupe's are, since any fix changes what a seed's run does. A line carries the Steadfast version that printed it beside Troupe's, through Troupe's scenario version ([Troupe's 0055](https://github.com/Fours/troupe/blob/main/docs/decisions/0055-a-scenario-can-give-its-own-version.md)), so a line from another version that doesn't reproduce names both instead of blaming non-determinism. Lines from before 1.0 carry no Steadfast version, and still run.
- **Peers and Node.** Troupe's peer range only narrows in a major version, and so do the provider SDKs' ranges and the Node lines, 22.18 and later.
- **Defaults** can be tuned in a minor version, and the changelog names each change. A new default that breaks code relying on the old one is major.

### The review

Every export of every entry point was reviewed for its name, its TSDoc and whether it's ready to promise, with Audition's round one beside it. The API reports in `docs/api/` were the list, and each report's "Not exported" section showed what each entry point leans on elsewhere.

| Entry point | Names | Found |
| --- | --- | --- |
| `.` | 71 | Ready after the changes below. The unions above say they're open, and `Outcome` that it's closed. `RunEvent` gains `subRunClosed`. `RunMsg`'s TSDoc named only `status` and `cancel` as callers' messages, leaving out `decide`, `start` and `watch`. `startRun` on a run another `startRun` hosts still throws (the carried questions) |
| `/testkit` | 18 | Ready. A scripted call's default id now has its step in it (the carried questions) |
| `/anthropic` | 11 | Ready. The effort and server-tool unions are inputs, so a new value doesn't break a caller. Each adapter refuses a turn of a role it doesn't know, which a release that adds one changes with it |
| `/openai` | 9 | Ready, as `/anthropic` |
| `/evals` | 47 | Ready after the changes below. Its unions above say they're open. Five fields' TSDoc dated journals "before milestone 4", which a user can't map to a release: they say 0.2.0 now. Three more cited "milestone 4's design" or "open question 2" in place of the records that decided them. A replay line carries Steadfast's version |
| `/cluster` | 7 | Ready. It names Troupe's `Cluster`, so Troupe's `/cluster` types are part of this API, and Troupe's peer range is promised as above. A follower and the watchers skip a progress type they don't know |

Nothing was removed or renamed. Every name on the lists is one a user calls, or names what a call takes or returns. `RunState` is the fold, so its fields include what the run derives for itself, such as `unfinished`, `attempts` and `stepResults`. They're promised as its TSDoc describes them, and a minor version can add fields. Round one's mistakes were in what the TSDoc doesn't say, not in names, so none moved a name: T7 fixes each where the agent went wrong.

### The carried questions

The test was whether a change alters a default, a meaning or a journal's shape. A new option, event or field is additive once the unions above are open.

| Question | From | Settled |
| --- | --- | --- |
| Scripted call ids collide across steps: `callTool`'s default id was `<name>_1` | Milestone 4, 12 | **Before 1.0.** A testkit default, and the invariants rely on a call id being unique in its run. A default id is `<name>_<step>_<n>` now, filled in by the scripted model from the step it answers, so a response built by `callTool` still has `<name>_<n>` until it's served. Ids given by hand, and recordings, keep theirs |
| A cancelled sub-run's usage is lost to its parent's `treeUsage` | Milestone 2, 8 | **Before 1.0.** A finished run journals each closing sub-run's report as `subRunClosed`, with the usage of the sub-run's whole tree, and folds it into `treeUsage`, before it reports. See below |
| Retrying a tool's failure vs reporting it | Milestone 1, 7 | After 1.0: a tool option, defaulting to today's behaviour, where only `RetryableToolError` is retried |
| Approving with changes; who may decide | Milestone 2, 3 and 5 | After 1.0: an optional field on `approvalDecided`, and a tool option. A decision refused as not allowed is a new reason on `DecideReply`, which is open |
| Context management | Milestone 2, 6 | After 1.0, a milestone of its own. A new event, or a new kind of turn, is additive, since `RunEvent` and `Turn` are open |
| A streamed preview of declined text | Milestone 2, 9 | After 1.0: a new progress type, since `RunProgress` is open |
| A tool that finishes a run; nudges and a last turn | Milestone 4, 10 and 11 | After 1.0: tool and agent options. A tool that finishes a run ends it `completed`, so `Outcome` stays as it is |
| Troupe exporting `instances` and `pastTheMargin` | Milestone 5, 11 | Raised with Troupe in T4. Steadfast's API doesn't change either way |
| Telling watchers a run is moving | Milestone 5, T8 | After 1.0: a new progress type or watch message, which a follower and the watchers on an older version skip |
| Reaching a run another `startRun` hosts | Milestone 6, 9 | After 1.0, if anyone needs it. A second `startRun` on a hosted run keeps throwing, since returning the first handle would ignore its `input` and `onProgress` without a word, and change what `startRun` means. A lookup is additive. T7 makes the error say so |

**A closing sub-run's usage.** The spec's answer was a run that waits for its closing sub-runs' usage before it journals `runFinished`. A run can be ending because of a `cancel`, which isn't in the journal until `runFinished` is, so waiting first would need a new event to record that the run is ending, a new phase in the fold, the status, the run view and the invariants, and a cancel that takes up to the closing timeout to show. `subRunClosed` after `runFinished` keeps all of that as it was: the run ends when it ends, its outcome and the moment it ended are journaled at once, and the journal still has every token the tree spent, which is what [0001](0001-a-run-is-a-persistent-actor.md) asks. The run's report already waited for its tree to close, so it carries the usage too. A sub-run that doesn't report within the closing timeout isn't counted, and isn't closed again by a later spawn once it is. `readRun`'s `treeUsage` and the report's agree.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Every union closed, so a new case is a major version | Every milestone added some. Context management, approving with changes and a progress signal for declined text would each need a 2.0, and in practice the cases would stop being added and the information would go somewhere less typed |
| `Outcome` open, as the others | A caller acting on an ending, paging someone for `failed` or retrying `deadlineExceeded`, would need a `default` that guesses. A new way for a run to end is rare enough to wait for a major version |
| `RunMsg`'s internal cases removed from the export list | `RunMsg` names them, so its declaration needs them, and an `ActorDef<RunMsg>` is what `agent.run` returns. Exporting them under a written exemption keeps the type complete without promising their shape |
| Journals from 0.x promised too | The spec's open question 1 chose not to. Most will fold, since every field milestones 1 to 5 added is optional, and the 1.0.0 changelog suggests letting 0.x runs finish before upgrading |
| A replay line refused on another Steadfast version | Most lines still reproduce on a nearby version, and a refusal would make the planted bugs' recorded lines useless after any release. Naming both versions says what the user needs to know, as Troupe's 0039 found |
| Steadfast's own encoding of a line, wrapping Troupe's | Users replay with Troupe's `replay`, which takes Troupe's lines. Troupe's 0055 gives a scenario a version of its own instead, for any library on Rehearsal |
| A closing sub-run's usage journaled before `runFinished` | See above |

## Evidence

- **The export lists:** `test/package.test.ts` checks, from `dist/`, that each entry point exports exactly its list, and that this record's review table names every entry point with as many names as its list has.
- **The API reports** changed only where this record says: `RunEvent`'s `subRunClosed`, and TSDoc. `npm run check:package` passes on them.
- **Open unions:** `test/unions.test.ts` checks that each union above says in its TSDoc that a minor version can add to it, and that `Outcome` says it's closed. `test/evals/unknown-cases.test.ts` runs the example's rehearsal on one node and on three, at seeds 1 to 3, and checks every invariant gives the same result with history entries of a kind Troupe has never had mixed in, and that every invariant but `journalFolds` skips a run event of a type Steadfast has never had, while `journalFolds` reports it. A note of a kind they do read, mixed in the same way, fails it. `test/inspector/store.test.ts` checks that the run view skips a progress type it doesn't know, and shows a run up to an event of a type it doesn't know, saying why. Folding every event as before fails it.
- **Scripted call ids:** `test/evals/scripted-ids.test.ts` records a run that calls one tool in two steps, gets two ids, and passes `stableIdempotencyKeys` at seed 1 with no faults, which the same recording with 0.4's ids fails. `test/testkit/scripted-model.test.ts` checks the ids a scripted model fills in, the ones it keeps, and a filled id that collides with one given by hand.
- **A cancelled tree's usage:** `test/run/cancel-tree.test.ts` cancels a three-level tree whose model calls used 100, 20 and 3 tokens, and checks the root's journal ends with `subRunClosed` for 23, the analyst's for 3, and the report and `readRun` both say 123. A sub-run that dies once it has finished, and never reports, is left out after the closing timeout. A finished root spawned again closes nothing and counts nothing again. Not journaling `subRunClosed` fails six of the file's tests, and a fold that kept closing a closed sub-run fails the last. `test/run/fold-edges.test.ts` covers the fold's edges. A journal fixture, `tree-cancelled`, adds to [0027](0027-each-releases-journals-are-fixtures.md)'s thirteen: a root cancelled while its sub-run's model works, whose journal ends with `runFinished`, then `subRunClosed` for the sub-run's 50 tokens. `test/journals.test.ts` folds it to the state it was recorded with.
- **Replay lines:** `test/evals/rehearse.test.ts` checks that a line carries this version as its scenario's, that one from another Steadfast version that doesn't reproduce names both, and that one with none still runs.

## Consequences

- A `switch` over an open union needs a `default`. Steadfast's own do: the follower, the watchers, `startRun`'s host, the adapters' mappings, the run view, the example's narration and the demo's words.
- Each minor version's changelog lists new union cases and changed defaults, but doesn't mark them **Breaking**. **Breaking** means a major version from 1.0.0 on.
- A test that compares a response built by `callTool` with what a run journaled needs `id`, or the step-filled default. Most give ids by hand already.
- A run's journal can end with `subRunClosed` events after `runFinished`. Code that reads a run's ending should find `runFinished`, not take the last event.
- 1.0 says nothing about a cluster with nodes on two Steadfast versions beyond the messages above. No test runs one yet: it's a stretch goal of milestone 6.
