# 0034. Replay and the rehearsal treat a compaction as a model call of its own

- **Status:** Accepted
- **Date:** 2026-12-05
- **Milestone:** 7

## Context

[0031](0031-a-run-compacts-its-own-transcript.md) made compaction a model call in a supervised child, `compact-<step>`, before the step's own call, and journaled it as `transcriptCompacted`. Replay ([0016](0016-replay-answers-from-the-recording-until-a-request-departs.md)) answers each model call by run and step from the recording, and the rehearsal ([0017](0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md), [0023](0023-runs-are-rehearsed-on-three-nodes.md)) answers the same way under faults, then checks what must hold on the history. Neither can work with compaction as it stands.

- **A summary and its step share a run and a step.** Both calls carry the same `runId` and `step`, so a replay model would answer the summary with the step's response. A model could look for the summary prompt in the last turn, but that matches on wording, which T4 may change, and a summarizer may be another model.
- **Where a run compacts isn't in its request.** `compactAt` is on the agent, and the model is never told it. An agent that would now compact elsewhere sends the same request up to the step where it would, so replay finds the change only as a transcript that differs a step later, and reports it as the wrong kind of change.
- **No invariant says a run compacts only between steps.** 0031's rule against compacting with a tool round open, or with a paused response to resume, was checked by unit tests, not by the rehearsal's histories, where kills and faults land mid-summary.

## Decision

**The run says when a call is a summary.** `ModelCallOptions` gains `compacting?: true`, which the run sets on a summary's call and on nothing else. It's optional, so a model that ignores it works as before. Replay, the rehearsal and scripted test models read it to answer a summary from the summary, not from the step.

**A recording keeps each agent's context.** `AgentSpec` gains `context?: { compactAt, summarizer? }`, with the summarizer's model name. Like the budget, it stays out of `agentHash`, since the model isn't told it. `foldRecording`'s stand-in agents carry it, so a timeline knows a compaction was in flight when its journal ends during one. `RunTimeline` gains `compactions`: each one's step, request, failed attempts, response, summary and the number of turns it replaced.

**Replay answers a summary as it answers a step.**

- The request is compared in the same order as a step's. A changed summarizer is a `model` divergence, "the summarizer is now X, not Y", which `assume: ['model']` carries on past.
- Recorded failed attempts are thrown again, counted under `<step>:compaction`, and a summary that failed outright fails again with the recorded message.
- **A new divergence, `compaction`, when the run compacts where its recording didn't, or doesn't where it did.** It's checked at each call: whether the call is a summary is compared with the recorded compactions. It says where each one is: "the recording compacted before step 2, and the run now doesn't", "the run now compacts before step 4, and the recording compacted before step 5", or "the run now compacts before step 2, and the recording didn't compact there", with `recorded` and `now` as numbers. `Divergence` is open under [0028](0028-what-1-0-promises.md), so this is an addition.
- **`assume: ['compaction']` rebuilds each agent with the recording's `compactAt`,** or with no context where the recording had none, so the run compacts where the recording did and the rest is still checked. `assumed` lists it only when some agent's own context differs. `ReplayAssumption` is open too.

**The rehearsal answers summaries from the recording, and its faults land on them.** Step faults are drawn per model call, so a rate limit, a hang or a cut-off answer can land on a summary as on any call, and a kill can cut one off. The `modelCall` note gains `compacting: true` on a summary's call only, so a history without compaction is the same, byte for byte, and the history hashes don't change.

**A new invariant, `compactsCleanly`,** in `INVARIANTS`, which is open:

- **From the journal.** Each `transcriptCompacted` came while the run was waiting on the model, with no tool round open, no paused response, and the run not finished. Its step is the next one, it replaced every turn there was, and the transcript after it is the input and the summary.
- **From the notes.** No summary was asked for with a tool round open, or after it was written. A call from a node that woke from a pause after its run had moved is expected, as `noRepeatedCalls` already allows.
- **The other invariants know a summary.** `noRepeatedCalls` doesn't count a summary as its step's call, `endsAsRecorded` expects a summary's attempts running out, and `budgetsHold` counts the summary's tokens. On three nodes, `drainsCleanly` keys a summary apart from its step's call.
- **A planted bug, `compact-mid-round`,** compacts as soon as a step's tools start, which `compactsCleanly` finds. The demo's evals page doesn't offer it, since incident 4211's recording never compacts.

**The rehearsal's dispatcher decides approvals it never heard asked for.** On three nodes, the dispatcher decides a copy's approval when its handle hears `approvalRequested`. Progress is told at most once, so a partition and a reset can lose it. The run then waits for good, as it would for a person who never looked, and fails `finishes`. Seed 973 of the compacting case found this, and it isn't about compaction: any case with an approval can hit it. Now, from a span after the faults end, the dispatcher decides each recorded approval it hasn't heard of, every 10 s, until the copy reports. A decision for a call that isn't waiting is dropped, so it's sent again when the call is.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Tell a summary by the prompt in its last turn | Matches on wording, which T4 may change. Every user's model that needs to know would have to copy the check |
| Give a summary its own step number | Steps count the model's turns on the task, and `maxSteps` limits them ([0031](0031-a-run-compacts-its-own-transcript.md)). Every step after the first compaction would differ from 1.0's |
| Put `compactAt` in `agentHash` | A changed hash says the model was told something else, and it wasn't. Two runs that differ only in when they compact send the same requests until the step where one does, which the `compaction` divergence names |
| Report a moved compaction as the transcript change it leads to | It's found a step late, as a `transcript` divergence, which points at a tool result or a delegation, not at the agent's context |
| Have `assume: ['compaction']` skip the summary and answer the step | The transcript the step was recorded with is the summary's, so every later request would differ |
| Fix the lost approval in the run, by telling progress again | Troupe's progress is told once, by design, and a real caller that missed it asks `status`. The dispatcher plays a person, who would look again |

## Evidence

- **Replay**, in `test/evals/replay-compaction.test.ts`, on a recorded tree, `test/evals/compacting-case.ts`. The root compacts before steps 2, 3 and 5, after a delegation and an approval, and its sub-run compacts before its step 2.
  - The tree replays to the same journals with no model call. So does a recording whose first summary called a tool, a failed attempt counted apart from the step, and one whose first summary was refused outright, which ends in the same failure.
  - Each change is found where it is, as `compaction`: a higher `compactAt` at step 2, a lower one at step 4, naming step 5, no context at step 2, a sub-agent's context in its sub-run, via the root's step 2, and an agent that compacts when its recording never did.
  - `assume: ['compaction']` replays each of them to the recorded journals. A changed summarizer is a `model` divergence, and `assume: ['model']` carries on past it with no call to the new summarizer.
- **The rehearsal**, in `test/evals/compaction-rehearsal.test.ts`. Seeds 1 to 1,000 pass every invariant on one node and on three, the file taking about 75 s in all with `npm run test:histories`, which CI's histories job runs. `npm test` runs one node's 1,000 and three nodes' first 25.
  - Across seeds 1 to 200 on one node, a summary fails an attempt and is retried, a kill cuts one off and another incarnation asks for it again, and every seed that completes compacts before steps 2, 3 and 5.
  - Seed 973 on three nodes finishes. Without the dispatcher's fallback, it fails `finishes` and `reportsReach`.
  - The example's history hashes, seeds 1 to 1,000 on one node and three, are unchanged.
- **The invariant.** `compact-mid-round` fails `compactsCleanly` in `test/evals/plants.test.ts`, with the shrunk plan replaying from its line. `test/evals/compaction-invariants-edges.test.ts` covers each check on hand-made histories: a compaction after the run finished, with a tool round open, after a paused response, at the wrong step, with the wrong count of turns replaced, or with the wrong transcript after it; a summary asked for during a tool round, or after it was written, in its ms or later, or for a later step once an earlier summary was written; one asked again by a node that woke from a pause after its run moved, which is expected; and the summary's tokens and attempts in `budgetsHold` and `endsAsRecorded`. `drainsCleanly` tells a summary from its step's call in `test/evals/cluster-invariants-edges.test.ts`.
- **Journals.** `scripts/journal-runs.ts` gains `investigator`, an agent with a context, and two runs: `compacted`, finished after a compaction, and `mid-compaction`, stopped while its summary was being written. They're recorded into `test/fixtures/journals/unreleased/`. `test/journals.test.ts` folds both, and resumes `mid-compaction`: it asks for the summary again first, with the transcript it had plus the prompt, then takes the next step. Every 1.0.0 fixture still folds and resumes.
- **Mutation testing** on the invariants: see [0029](0029-mutation-testing-on-demand.md), after milestone 7's T2.

Breaking each of these fails the tests:

| Broken | Tests that fail |
| --- | --- |
| The run doesn't set `compacting` | Every test of the compacting case, since it can't be recorded |
| Replay answers a summary as its step's call | 11 of replay's 15 |
| `assume: ['compaction']` keeps the agent's own `compactAt` | 5 |
| The rehearsal answers a summary as its step's call | 4 of the rehearsal's and the plants' |
| A recording drops each agent's context | 7 |
| `compactsCleanly` misses an open tool round in the journal | 1, the edge test (the plant is still found by its notes) |
| `compactsCleanly` ignores the notes | 3 |
| `drainsCleanly` keys a summary as its step's call | 1 |
| No fallback for approvals the dispatcher never heard of | 1, seed 973 |

## Consequences

- A recording made with compaction replays and rehearses like any other, and a change to `compactAt` is found and named, so T4's eval can compare a case with and without compaction by replaying it with `assume: ['compaction']` or recording it again.
- A user's own model can tell a summary from a step without reading the prompt. A scripted model that ignores the flag answers a summary with its next scripted entry, as before.
- The API reports' lines for `INVARIANTS` and `ReplayAssumption` change, each gaining a case, as an open union may in a minor version. 1.1.0's changelog lists them, with `Divergence`'s new case.
- Recordings made before this have no `context` in their agents. They never compacted, so they replay as they did.
- The dispatcher's fallback changes the three-node rehearsal of every case with an approval, but only for a copy whose request was lost, which before this failed `finishes`. The example's history hashes didn't change.
