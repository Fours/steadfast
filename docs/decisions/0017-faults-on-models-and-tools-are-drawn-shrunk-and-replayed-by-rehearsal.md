# 0017. Faults on models and tools are drawn, shrunk and replayed by Rehearsal with its own, and invariants for agent runs read only the history

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 4

## Context

A recording ([0015](0015-a-recording-is-a-run-trees-journals-and-its-agents.md)) replays a run with no model ([0016](0016-replay-answers-from-the-recording-until-a-request-departs.md)), but only as it happened. What a durable agent runtime claims is what happens when things go wrong: a process killed mid-call, a journal that's slow or down, a provider that rate limits, a tool that hangs or crashes after it acted. Troupe's Rehearsal ([Troupe's 0034](https://github.com/Fours/troupe/blob/main/docs/decisions/0034-a-run-is-a-seed-and-a-plan.md)) draws faults from a seed, shrinks a failure to the fewest that still break it, and replays it from one line. But it faults only what Troupe simulates. Milestone 4's open question 1 asked how Steadfast's own faults reach it. Its answer, faults and notes of a scenario's own, came in Troupe 1.1.0 ([Troupe's 0049](https://github.com/Fours/troupe/blob/main/docs/decisions/0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md)). Building on it showed two more gaps, which Troupe's [0050](https://github.com/Fours/troupe/blob/main/docs/decisions/0050-setup-gets-its-clock-and-an-invariant-can-expect-a-violation.md) closes: setup had no clock, and an invariant couldn't say an ending is a stated limit rather than a bug.

## Decision

**`rehearseRun({ recording, agents, assume?, faults?, finishWithinMs? })`** returns a Rehearsal `Scenario` of one node with no shards. A scenario's node count is fixed at one until milestone 5.

- **The node.** On each incarnation, setup rebuilds the agents on the simulated database's persistence and the incarnation's clock (`SetupContext.scheduler`), and calls `startRun` for the root. On a later incarnation, after a kill, the root recovers from its journal, and its sub-runs through it, as a restarted process's would. The agents are `replay`'s: `agents[0]` is the root's, and sub-agents are found through its delegations.
- **The model is the replay model** ([0016](0016-replay-answers-from-the-recording-until-a-request-departs.md)), sharing its checks. It answers each run's step with the recorded response once the request matches. It waits the recorded time from the run's event before the response to the response, streaming the text a word at a time through the wait, so a kill can land mid-sentence. Recorded failed attempts aren't replayed: the plan's faults take their place. A request that departs from the recording fails the call with a non-retryable `ModelError` that names the reason. That ends the run `failed`, and the invariants say whether that ending is expected.
- **Tools really run,** wrapped. A tool runs at once, and its result is held for the call's recorded time, so the effect happens before the reply comes back, as a slow API's does. A kill in that window leaves an effect with no journaled result.
- **Approvals are decided as recorded** by a driver on the node. It hears each request as it's journaled, and on recovery reads each run's journal for waits already under way. It decides each wait at the recorded time after the request, on the agent's clock, by the recorded person. A decision that gets no answer is sent again, like a person clicking again. So is a journal read that fails or never answers, since a read from outside an actor has no timeout. A person's cancel isn't replayed yet, so a recording with one is refused.
- **Faults.** Rehearsal's `nodes` (kills, pauses, graceful restarts), `disks` (slow, hung, failing and lost appends, and the node cut off from them) and `clocks` (drift and jumps) are on by default. Beside them are Steadfast's own kinds, declared as `faults.own`:
  - on the model: `rateLimited` with a `retry-after` from 0.5 to 5 s, `overloaded`, `modelHang` until a client timeout from 5 to 30 s, and `streamCut` part way through
  - on tools: `toolError` (a `RetryableToolError` before the tool acts), `toolHang` past its `timeoutMs`, and `toolCrash` after the tool acted

  Each lasts a window, and every call that starts in it has it. Only faults a run is meant to survive are drawn by default. `faults.unsurvivable` adds `modelError`, a refusal that ends the run, and crashes of tools that aren't idempotent, which the run reports to the model rather than retrying.
- **Notes.** The replay model notes `modelCall` with the run and step as each call begins. The tool wrapper notes `toolCall` with the call and its idempotency key as each attempt begins, and `toolEffect` once the tool has acted.
- **Invariants.** `INVARIANTS` names eight, each a `check(history)` over the journal at the run's end, the database's applied appends, which give when each event was written, and the notes:
  - `endsAsRecorded`: the root ends with its recorded outcome and text. The ending is `expected` (Troupe's 0050), counted apart and never failing a seed, when a call to a tool that isn't idempotent was cut off by a kill or a hang. Then the model is told the call may or may not have run ([0003](0003-unfinished-steps-retry-only-when-safe.md)), and the recording no longer follows. It's also expected when a step's attempts ran out under the plan.
  - `noRepeatedCalls`: no model call begins for a step whose response was written before it.
  - `atMostOnceEffects`: a tool that isn't idempotent acts at most once per call.
  - `stableIdempotencyKeys`: every attempt at a call, in every incarnation, has the same key.
  - `journalFolds`: every run's journal starts with `runStarted`, has no gaps, and folds with `foldRun`.
  - `budgetsHold`: no run takes more steps than its budget, or more tokens than its budget plus its largest step. None finishes later than 5 s after its deadline, or after the end of the faults under way at its deadline, if that's later.
  - `finishes`: every run has finished within `finishWithinMs` of the end of the faults, unless the run was cut short before then.
  - `approvalsSurvive`: each call is asked about once, decided at most once, and never finishes undecided.
- **Timing.** Faults land on the recorded tree's span plus 5 s. The quiet tail is `finishWithinMs`, by default the span plus a minute.
- **Planted bugs**, in `src/internal/plants.ts`, are planted on a rebuilt agent through `rehearseRunWith`, never exported. Each is read by the line it changes: `retry-unsafe-tool`, `key-per-attempt`, `forget-response`, `forget-approval` and `ignore-deadline`. As in Troupe's 0040, a bug is found by what it breaks. Its hunt passes every other invariant in `ignore`, so a seed fails only on the bug's own. The same seed and shrunk plan, without the bug, must keep it. `ignore-deadline` brings its own case: the example's deadline is fifteen minutes, so its hunt uses a two-minute deadline with nobody deciding the page.
- **A root run restarts like a sub-run.** `startRun` spawns the run with the same restart-with-backoff that sub-runs have always had. Before, it had Troupe's default, which stops an actor for good on a failure, so one failed journal write stopped a root for good. The rehearsal found this on its first 200 seeds.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Steadfast's faults drawn from the node's random | Runs replay, but a failure can't shrink to the fault that caused it (milestone 4's open question 1) |
| A harness of Steadfast's own on the testkit | It would copy Rehearsal's kills, disks and shrinking, which AGENTS.md rules out |
| A script as well as a recording, as the spec sketched | Any script can be recorded first, and one model path is simpler. The recording is the case |
| Replay the recorded failed attempts too | They'd add faults the plan doesn't hold, which shrinking can't remove. The plan's faults stand in for them |
| Pace answers from the root's start, as `replay` does | A kill shifts everything after it. Measured from each call's start, a restarted run takes the recorded time from where it is |
| Tools act after their recorded time, at the end of the call | A kill would almost never land between an effect and its journaled result, which is where at-most-once is tested |
| Count expected endings with an invariant passed in `ignore` | Every caller must remember the option, or a documented limit fails seeds. Troupe's 0050 lets an invariant say it |
| `atMostOnceEffects` counting a tool's starts | A kill before a tool acts makes a retry harmless. What 0003 promises is about effects |
| Find each planted bug with every invariant on | A bug can break the run another way first, as `key-per-attempt` changes the page's result. Then it's "found" by an invariant that isn't its own |

## Evidence

Proved in milestone 4's T4, and accepted in T6.

**T4 (2026-11-29),** Apple M5 Pro, darwin 25.4.0, Node 26.12.1, on Troupe 1.2.0, which has 0050:

- `test/evals/rehearse.test.ts`, on the example's three recorded cases (`examples/incident-triage/evals/recordings/`), made on the testkit with model calls of 0.4 s plus 8 ms per output token and tools of 0.25 to 1.5 s:
  - Each case holds on seeds 1 to 200, with `determinismEvery: 10` finding no difference. Across them, every one of the 17 survivable kinds is drawn: kill, pause, leave, slow, hang, error, lost replies, cut, drift and jump, and Steadfast's seven.
  - A seed's run replayed from its line gives the same history byte for byte.
  - A kill 40 ms into `page_oncall` ends as expected, counted apart, with one effect. Kills every 250 ms across the approved run, over 400 of them, end as recorded, except those between the decision being written and the page's result being written, which end as expected.
  - A rate limit's retry comes at least its `retry-after` later, and the step's journaled response is the recorded one. A tool error is retried with backoff that grows, each failure is journaled as `attemptFailed`, and the result is the recorded one. Overloads, hangs, cut streams, tool hangs and crashes are retried, and the run ends as recorded. A `modelError` ends the run unexpectedly, and only with `unsurvivable`.
  - After a kill during the approval's wait, the driver decides it though its first journal read loses its reply.
- `test/evals/invariants.test.ts`: each invariant fails on a clean history edited to break it, and the clean one passes them all.
- `test/evals/plants.test.ts`: each planted bug is found within 500 seeds by its own invariant. Its line reproduces it, and without the bug the same plan keeps the invariant. With `npm run rehearse -- --plant all --seeds 500`:

  | Bug | Found at seed | By | Faults, then shrunk |
  | --- | --- | --- | --- |
  | `retry-unsafe-tool` | 142 | `atMostOnceEffects` | 10, then 1: a kill 1.4 s into the page |
  | `key-per-attempt` | 11 | `stableIdempotencyKeys` | 10, then 3: a restart, a model hang and a tool crash |
  | `forget-response` | 2 | `noRepeatedCalls` | 12, then 1: a restart while the page waits |
  | `forget-approval` | 2 | `approvalsSurvive` | 12, then 1: a restart while the page waits |
  | `ignore-deadline` | 1 | `budgetsHold` | 12, then 1: a restart just before the deadline |

- `npm run rehearse`: 200 seeds of each case in 360, 261 and 503 ms. The 500-seed plant hunts take under 0.4 s each, so all of it adds seconds to `npm test`, well under question 8's two minutes.
- **What the rehearsal found.** On its first run over incident 4211, 23 of 200 seeds never finished. Each shrank to one or two faults: a failed journal append stopped the root run for good, since `startRun` spawned it with Troupe's default supervision. `test/start-run.test.ts` now fails a write once and checks the run restarts and finishes. Two more failures, 5 in 500 and then 2 in 2,000 seeds, were in the approvals driver: a journal read after a restart that failed, and one whose reply was lost. Each is now read again. After the fixes, 5,000 seeds of 4211 passed.
- Breaking each invariant fails its unit test and its planted bug's hunt. Taking out the fix for `retry-unsafe-tool`, the root's restart, the tools' pacing, the `retry-after`, or the driver's read timeout fails `rehearse.test.ts`.

**T6 (2026-11-30):**

- The evals page rehearses incident 4211 in Chromium, about 570 seeds a second flat out, headless, on the Apple M5 Pro above. With `retry-unsafe-tool` planted it finds seed 142 on `atMostOnceEffects`, shrinks it from 10 faults to one kill in 65 runs, and shows the replay line, which `test/demo/evals-rehearser.test.ts` replays in Node to the same violation. `forget-response` and `forget-approval` are found at seed 2.

## Consequences

- Every recorded case is rehearsed under faults on every `npm test`, and a change that breaks what a durable run promises fails a seed and prints the line that replays it.
- A rehearsal can only follow a recording while the run stays on it. A fault that changes what the model sees, such as a cut-off page, ends the run where the recording stops, as expected. Only a script or a live model could say what happens after.
- A tool with side effects runs for real in a rehearsal, many times over. The example's are in memory, and a case's tools are its own business, as in `replay`.
- `/evals` needs Troupe's 0050, so the peer range is `^1.2.0`, the release that has it.
- Milestone 1's open question 7, retrying a tool's failure or reporting it, now has a measurement: a tool that isn't idempotent and crashes after acting is reported to the model, and the recording no longer follows. That's why `toolCrash` lands only on idempotent tools by default.
