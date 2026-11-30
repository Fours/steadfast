# 0016. Replay answers from the recording until a request departs from it, says where and why, and never guesses what a model would say

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 4

## Context

A recording ([0015](0015-a-recording-is-a-run-trees-journals-and-its-agents.md)) holds every model response a run tree got. Most changes to an agent are to things the model never sees: a tool's body, a budget, whether a call needs approval. The recording can check those for free, with no model call, as long as the replay knows when a recorded response no longer follows from what the run asks. A replay that carried on past that point would be checking a run that never happened. Milestone 4's open question 2 asked what replay assumes by default.

## Decision

**`replay(recording, agents, { assume? })`** runs the current agents on a Troupe testkit of its own, on in-memory persistence. Virtual time starts at the recorded root's `startedAt`, and each agent's clock reads it. `agents[0]` is the root's agent, and sub-agents are found through its delegations, as `record` finds them. Each agent is rebuilt with its model replaced by a **replay model**, and its delegations re-made to point at the rebuilt sub-agents. Its tools really run, with the recorded inputs, since what they return now is what's being checked.

**The replay model answers by run and step.** `ModelCallOptions` gains `runId` and `step`. They're optional, so code that calls a model directly needn't pass them, and the run always passes them. Without them a model can't tell two runs of one agent apart, such as two sub-runs given the same task, and a replay couldn't say which run departed. Rehearsal's notes of model calls (T4) need them too.

**At each call the replay model checks, in order:**

1. **The request:** the transcript, then the system prompt, then the tool specs, then the model's name, each against the recorded request. The recorded request is the one `foldRecording` derives through the recorded specs. If the transcript differs, something the run learned differs: a tool's result, a delegation's, or an approval's. That always stops the replay. A delegation's differing result is traced into its sub-run, and reported there, where it went another way. A changed system prompt, tool specs or model stop the replay unless `assume` names them (`'system'`, `'tools'`, `'model'`). The result lists the assumptions it needed.
2. **How the new agent would treat the recorded response**, using the run's own `checkApprovals` and `checkInput`, before the response is given, so nothing runs that the recording didn't: a tool that's gone, a recorded input the tool's `parse` now rejects, and a call that now needs approval or no longer does.
3. **The recorded failed attempts**, thrown again as retryable `ModelError`s with their recorded messages, and then the recorded response, verbatim.

Each answer comes no sooner than its recorded time, measured from the root's start. So deadlines and approval waits keep the order they had. A step the recording never reached is a divergence. A step the run ended during, with no response, waits until the run stops it, unless the run ended on the model's failure, which is thrown again as it was.

**Endings are compared too.** When the root finishes, each run's outcome and text are compared with the recorded ones, deepest run first, since a sub-run that ended another way is why its parent did. A run that now stops on its steps, tokens or deadline where the recording didn't is a `budget` divergence.

**Approvals and cancels are decided as recorded.** A person's decision is sent after the recorded wait, by the recorded person, with the recorded note. A timeout is left to the run's own timer. A run a person cancelled is cancelled at the recorded time. A sub-run cancelled by its parent's end is left to its parent.

**The result** is `matched`, with the root's report and timeline, or `diverged`, with the run and step that left, the runs above it with the step in each that delegated (`via`), and the reason. The reason is data, one of twelve kinds, and a sentence that reads after "left its recording at step 2: ". Both results carry the assumptions they needed, and the replayed tree as a recording, made with the current agents.

**Exact replay is the same thing with nothing changed.** An unchanged agent's replay matches step for step, with the same journal but for its times.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Carry on past a changed system prompt or description by default, and only warn | "Replayed to the end" would sometimes mean "replayed a request the model was never asked", and a warning in a long report is easy to miss. `assume` makes the claim explicit |
| Find the run a call is for by its transcript, with no change to `ModelCallOptions` | Two sub-runs of one agent with the same task are the same transcript at step 1, and a transcript that departs matches no run at all, so the replay couldn't say which run left |
| Compare journals event by event as they're written | Calls in one step can finish in another order with the same transcript, and a tool's failed attempts that don't recur would be reported, though the model never saw them. And a call that no longer needs approval would run before its journal said so |
| Report a changed tool result at the step the tool ran in | The replay stops where a recorded response no longer follows, which is the next request. The call's id and tool are in the data |
| Answer at once, with no pacing | A recorded run that waited on a person close to its deadline would replay as if the person had answered in time, and diverge where nothing changed |
| A guess at what the model would say to a request it wasn't recorded with | Out of scope: only a live run says what happens next (milestone 4's scope) |

## Evidence

Proved in milestone 4's T3, and accepted in T6.

**T3 (2026-11-29):**

- `test/evals/replay.test.ts`, on incident 4211's recording: a tree with a sub-run, an approval decided after a wait, and a rate-limited model call.
  - An unchanged replay matches. Both runs' journals equal the recorded ones once times are taken out, and the agents' own models, which throw, are never called.
  - Each change is found at its step, with its kind:
    - `query_metrics` returning other values: `toolResult` at step 2
    - `read_log`'s `parse` rejecting `lines: 20`: `inputRejected` in the analyst's sub-run at step 1, via triage's step 2, before the tool runs
    - `query_metrics` removed: `tools` at step 1, and `toolRemoved` with `assume: ['tools']`
    - approval now needed on `query_metrics`: `approvalNeeded` at step 1
    - approval no longer needed on `page_oncall`: `approvalNotNeeded` at step 4, with no page sent
    - `maxSteps: 3`: `budget` at step 3
    - the system prompt: `system` at step 1
    - a description: `tools` at step 1
    - the model's name: `model` at step 1, unless assumed
    - the analyst's system prompt: `system` in its sub-run
    - the analyst's `maxSteps: 2`: `budget` in its sub-run at step 2, found from triage's next request
  - With `assume: ['system', 'tools']`, a changed prompt and description replay to the end, and a changed result still stops the replay.
  - One-agent recordings replay a step-budget stop as `pastRecording` when the budget grows, and replay a model failure, a person's cancel at its recorded time, and a deadline that passed during an approval.
- `test/evals/compare.test.ts`: the comparisons' every case.

**T6 (2026-11-30):**

- The evals page replays incident 4211's recording in the browser against `query_metrics` rounding its values, and shows the triage agent leaving its recording at step 2 with both results (`test/demo/evals-rehearser.test.ts`, `e2e/evals.spec.ts`).

## Consequences

- A change to a tool's body, a budget or an approval is checked against every recording offline, with no model call. A change to what the model is told stops at step 1 unless it's assumed, so a prompt change always needs a live run to re-record (milestone 4's T5).
- A tool's failed attempts that don't happen again in replay aren't divergences, since the model never saw them. So "the same journal" holds only for tools that behave the same each time.
- Tools really run. A tool with side effects is the caller's business in a replay, as it is in a case.
- Pacing replays the recorded model times, and tools take what they take now. A run's deadline is faithful to the recording only as far as its tools are.
- A recording of a run tree that hasn't finished can't be replayed: `replay` throws at once.
- T4's rehearsal reuses the replay model on Rehearsal's scheduler, paced the same way, and adds streaming through the wait.
