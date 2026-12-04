# 0031. A run compacts its own transcript in a supervised step, journals the summary, and sends nothing from before it

- **Status:** Accepted
- **Date:** 2026-12-04
- **Milestone:** 7

## Context

A run's transcript only grows: every response and every batch of tool results is a turn, sent with every later call. A long investigation outgrows its model's context window, and before it does, every call pays for the whole history again. Milestone 2's open question 6 asked what Steadfast should do about it, and [0028](0028-what-1-0-promises.md) put the answer after 1.0, in a minor version, so it has to be additive: nothing a run without it does may change.

Three rules from earlier records constrain the answer. The journal is the run ([0001](0001-a-run-is-a-persistent-actor.md)), so whatever a run goes on with must be an event before it acts on it. A model call is a side effect, so it runs in a supervised child ([0002](0002-steps-run-in-supervised-children.md)). A response's content goes back as it came ([0010](0010-adapters-apply-their-providers-resend-rules.md)), so Steadfast can't trim old turns, or strip their thinking, to make room: on current Claude models an edit to earlier turns makes every later thinking block invalid.

## Decision

An agent opts in with `context: { compactAt, summarizer? }`. There's no default, so an agent that sets nothing never compacts (the spec's open question 11).

- **When.** Before each model call, the run reads the last response in its transcript, and if its journaled `inputTokens` plus `outputTokens` reach `compactAt`, it compacts first (open question 3). The count comes from the journal, so a resumed run, `readRun` and a replay compact at the same step, and nothing is estimated from text. A run compacts only when it's waiting on the model: never with a tool call or an approval open, and never straight after a `paused` response, which the provider resumes from.
- **How.** A model call in a supervised child, `compact-<step>`, asked with the agent's own system prompt, tools and transcript, then one user turn asking for a summary that keeps the task, what's been found and where, what failed, the decisions and why, the open questions and the next step, and calls no tool. The request is a prefix of the call before it plus one turn, so a cached provider reads the transcript from its cache. `summarizer` can name another model (open question 4), which is sent the same request, so it must read the agent model's responses.
- **What's journaled.** `transcriptCompacted { step, summary, response, replaced }`, with the response verbatim. The fold replaces the transcript with one user turn: the run's input, then the summary, marked as one (open question 2). `Turn` gains no role, so every adapter, and a user's own model, handles it unchanged. `RunState` gains an optional `compactions`, missing until the first, and the run's snapshots move to version 6, so a 1.0 reader never loads a snapshot with a compacted transcript in it.
- **Attempts.** A response that calls a tool, stops other than by ending its turn, or is empty is a failed attempt, retried with backoff as a retryable error is. A failed attempt is journaled as `attemptFailed` with `target: { kind: 'model' }` and `compacting: true`, and counted under `<step>:compaction`, apart from the step's own call. `StepTarget` isn't one of 0028's open unions, so a new kind there could break code that reads any target but `model` as a tool's. A compaction that fails `maxAttemptsPerStep` times, or with an error that can't be retried, fails the run, and its text names the compaction.
- **Budgets.** The summary's tokens count toward `usage`, `treeUsage` and `maxTokens`, and running out ends the run in the summary's own write. It isn't a step for `maxSteps` (open question 7).
- **Progress.** `RunProgress` gains `compacting`, told when the summarizing call starts, so a UI can say why the run is quiet. A follower or watcher on an older version skips it, as 0028 requires. `status` reports the run as waiting on the model, since `Pending` isn't open either.
- **Recovery.** Nothing is journaled until the summary is, so a crash during compaction leaves the run waiting on the model with the same transcript, and it compacts again on recovery. A model call is safe to repeat, and no tool runs again.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Keep the last few turns verbatim after the summary | The kept turns' thinking was made with the history before them, so on current Claude models it's an edit to history, and Steadfast would have to strip thinking from journaled responses, which 0010 forbids (open question 5) |
| Clear old tool results in Steadfast's own transcript | The same edit to history. The Anthropic adapter's server-side context editing does it where it isn't one (0032, in T3) |
| Count the transcript with a provider's token-count endpoint | A network call before every model call, so a step of its own, and a different count per provider |
| A `summary` role in `Turn` | Every adapter, and every user's own model, would meet a role it doesn't know. A user turn works everywhere, and the event says it was a summary |
| A `compaction` kind of `StepTarget`, or a `compactionFailed` event | The first adds a case to a union 1.0 didn't promise as open. The second is an event type only for failures, when `attemptFailed` with an optional field says the same, and a 1.0 reader that meets it reads a model attempt at the step, which is close to the truth |
| Count the summarizing call as a step | A run near its `maxSteps` would lose a turn on the task to housekeeping. `maxTokens` still bounds it |

## Evidence

`test/run/compaction.test.ts`, on scripted models and Troupe's testkit:

- A run compacts before step 4, not before step 3, whose last response was one token short of `compactAt`. The summarizing call's request is the agent's system prompt, tools and seven turns, then the prompt. The event says it replaced seven turns, `compacting` is told before it's journaled, the report's usage counts the summary, and `readRun` shows step 4 asked with the compacted transcript. A run that compacts twice makes its second summary from a transcript starting with the first.
- The next request's transcript is exactly one user turn: the input, then the summary.
- With two tools in a step, the second finished and the first held, nothing is asked until the first finishes, and the summary is asked with both results in call order. A step waiting on an approval compacts only after the decision and the tool's result. A paused response is resumed first.
- A process killed as the summary is written, after a step with an idempotent tool and one that isn't, compacts again with the same request, finishes, and runs each tool once. One killed with the summarizing call in flight does the same.
- A summary that reaches `maxTokens` ends the run `tokensExceeded` in its own write. With `maxSteps: 3`, a run that compacts and then takes steps 2 and 3 completes. A 529, a summary that calls a tool, a paused one and an empty one are four attempts counted under `2:compaction`, none on step 2's timeline, and the tool the summary called never runs. With `maxAttemptsPerStep: 2`, a failed compaction attempt and a failed step attempt don't add up to two. Two summaries that call tools fail the run with "The compaction before step 2 failed 2 times…", in the last attempt's write, and a 400 fails it at once with its message.
- An agent without `context` never compacts, however much its responses use, and its state has no `compactions`. Every 1.0.0 fixture still folds and resumes (`test/journals.test.ts`), and the example's recordings and the rehearsal's history hashes are unchanged.

`test/run/fold-edges.test.ts` covers `compactionDue`, `summaryProblem`, `summaryTurn` and the fold's case at their edges, and `test/agent.test.ts` the option's checks.

Breaking each of these fails the tests: compacting only above `compactAt` (14 fail), a summary turn without the input (1), not compacting on recovery (2), counting compaction attempts under the step's key (3), not checking `maxTokens` after the summary (1), taking a summary that calls a tool (2), and compacting with a tool round open, in both `compactionDue` and the run (15).

## Consequences

- A long run can go on past its model's window, at the cost of one summarizing call each time, and of what the summary leaves out. Milestone 7's T4 measures that cost on a recorded long case and a live one (0033), and settles the prompt.
- The summary turn's wording is built by the fold from the journaled summary, so once a release has written a compacted journal, changing it changes what a resumed run of that journal sends. It can change freely until 1.1.0.
- A journal with `transcriptCompacted` is refused by 1.0.0, naming both versions, as 0027 says. One whose compaction failed every attempt has only `attemptFailed`s with a field 1.0.0 doesn't know, and 1.0.0 reads them as the step's model attempts.
- `summarizer` must read the agent's transcript, provider content included, so a cheaper model from another provider isn't an option. A model from the same provider is.
- Replay, the rehearsal's faults and an invariant for compaction are T2's.
