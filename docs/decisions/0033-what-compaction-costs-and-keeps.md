# 0033. What compaction costs and keeps, measured on a recorded long case and a live one

- **Status:** Accepted
- **Date:** 2026-12-06
- **Milestone:** 7

## Context

[0031](0031-a-run-compacts-its-own-transcript.md) gave a run its own compaction, but left three things to numbers: whether its summary prompt keeps what a task needs, what compaction costs and saves, and whether `compactAt` should get a recommended value. Milestone 7's open question 11 settled that compaction is off unless `compactAt` is set, so a recommended value would go in the TSDoc, not in the default. Scripted models can show that a run compacts, resumes and replays, but they write whatever summary the script says, so only a real model can show whether a summary loses the task. Open question 9 chose one live comparison on Claude Haiku 5.5, three runs with compaction and three without, with the spend approved in chat first.

## Decision

**The summary prompt stays as 0031 wrote it.** Every summary Haiku wrote kept what the run needed to carry on: the task as given, each log read and the lines that mattered from it, verbatim, the log names that came back empty, a working hypothesis marked as one, the open questions, and the next step. A cause found before a compaction reached the run's report, and the next step a summary named was the one the run took. Nothing in the numbers asks for another wording, or for Anthropic's compaction on demand to write the summary instead ([0032](0032-provider-side-context-management-is-an-adapter-option.md)).

**Compaction stays off unless `compactAt` is set, and the TSDoc recommends no number.** Each compaction is a model call sent the whole transcript, so it costs more than it saves unless many steps follow it. On the scripted long case, where the analyst reads fourteen logs, two compactions saved 38% of the tree's tokens. On the live runs, whose analysts compacted after about six logs and read a few more after it, it cost 46% more tokens and 45% more money. Where it pays depends on how long a run goes on after it compacts, which a number can't say for every agent. T5's TSDoc says what a compaction costs and when it pays, and to set `compactAt` from the model's window rather than low.

**What the live runs suggest, and don't prove.** Two of the three runs that compacted followed the cause to `platform-config` and named `pc-7731`. None of the three that didn't compact did: each reported after two to six logs, and none read `rates-cache`'s log, where the trail to the push starts. Each summary ends with its open questions and its next step, and the runs carried on from them. Three runs each can't separate that from chance (the interval runs from 0 to 1), so it's an observation for a later eval, not a reason to compact.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Scripted models only | They show compaction happens and holds under faults, but their summaries are written by the script, so they can't show whether a summary keeps what the task needs, which is what decides the prompt |
| An LLM judge of each summary's quality | [0018](0018-evals-score-with-code-and-compare-paired.md) scores in code. Whether the run still names the cause, after its summaries, is the score that matters, and code can check it |
| More runs, or a bigger model | Three runs each answers whether the prompt holds on a model that's cheap enough to run it often. More runs could settle whether compacting runs go deeper, which is a question for another eval |
| A recommended `compactAt`, such as a share of the model's window | The live runs show compaction costing more where few steps follow it, and the scripted case shows it saving where many do. A share of the window says nothing about how many steps follow |
| Several scripted long cases, for intervals offline | Scripted runs answer the same every time, so more cases would give intervals over cases written to differ, not over a model's variance. The live runs give real intervals |

## Evidence

**The recorded long case.** `long-investigation` in the incident-triage example is incident 4318: a few checkouts in a hundred fail, and the cause is a config push three hours before the errors, which cut `rates-cache` to 512mb. The log analyst reads fourteen logs of forty lines each, and finds the cause at the twelfth. The scripted models count a token for every four characters of the request they answer, so a transcript that grows costs more each step. With `compactAt: 4_000`, the analyst compacts twice, before its 8th step and its 15th. `npm run example:eval -- --case long-investigation`, replayed from its two recordings with no model calls:

| | without | with | difference |
| --- | ---: | ---: | ---: |
| Completed, named the cause, paged once | pass | pass | none |
| Triage steps | 5 | 5 | 0 |
| Tree tokens, input and output | 81,854 | 50,628 | −31,226 (−38%) |
| Analyst's model steps | 15 | 15 | 0 |
| Analyst's compactions | 0 | 2 | +2 |
| Analyst's largest request, input tokens | 9,952 | 5,352 | −46% |

One pair from deterministic models, so each difference is exact. The compacted case replays to a match and holds on 200 seeds of the rehearsal in `npm run example:eval`, which CI runs. `test/incident/long-case.test.ts` checks the recordings are current, that compaction comes at the step usage first reaches `compactAt`, that each summary carries every log read before it, and the comparison above.

**The live comparison.**

- **Setup:** MacBook Pro, Node 26.12.1, `npm run example:eval -- --case long-investigation --live --json live.json`, 2026-12-06. Both agents on `claude-haiku-5-5` through `anthropicModel` at its default effort, the tools as recorded, the page approved after 30 s. Three runs without compaction, then three with the analyst at `compactAt: 4_000`, three at a time. Run 2 cost $0.039 in all, and run 1 about $0.05.
- **Run 1** had the adapter's `cache` off, and nothing in the logs pointed to `platform-config`, where the push's id is. No run named the cause, with compaction or without, so it couldn't show whether a summary keeps it. Compaction cost 7,831 more tokens a run (95% interval −4,296 to +19,301, not significant). Its summaries kept every quoted line and ended on who made the 06:40 change. For run 2, `rates-cache`'s reload line names `platform-config`, and the adapter caches.
- **Run 2**, means of three, paired by run:

| | without | with | difference, 95% interval |
| --- | ---: | ---: | --- |
| Completed, paged once | 3 of 3 | 3 of 3 | none |
| Named the cause, `pc-7731` | 0 of 3 | 2 of 3 | +0.67, 0 to +1, not significant |
| Triage steps | 4.67 | 4.33 | −0.33, −1 to 0, not significant |
| Tree tokens, cache reads and writes counted in full | 32,135 | 46,768 | +14,633, +4,802 to +19,869 |
| Cost at Haiku 5.5's prices, cache reads at a tenth | $0.0053 | $0.0077 | +$0.0024 |
| Analyst's model steps | 3.67 | 5.67 | +2 |
| Analyst's compactions | 0 | 1 (2, 0 and 1) | |
| Analyst's largest request, input tokens | 5,272 | 5,710 | |

  The two runs that compacted named the cause. One carried `pc-7731` from its second summary into its report, and the other's first summary named `platform-config` as the next log to read, which the run then read. The compacting run that never reached `compactAt` didn't read `rates-cache`'s log either.

- **Raw data:** [run 1](data/0033-live-2026-12-06-run-1.json) and [run 2](data/0033-live-2026-12-06-run-2.json): each case's scores, usage and answer, the analysts' facts with every summary, and the comparison.

## Consequences

- The summary prompt and the turn a summary becomes are settled, so 1.1.0's journals can carry them ([0027](0027-each-releases-journals-are-fixtures.md)).
- An agent that sets `compactAt` low, on runs that end soon after, pays for summaries it didn't need. The TSDoc says so, and `npm run example:eval -- --case long-investigation --live` measures a change on a real model for a few cents.
- Whether compacting makes a model investigate further is open. An eval with more runs, and cases where the trail is longer, could settle it.
- The live comparison runs without the adapter's own compaction, which a run can use instead ([0032](0032-provider-side-context-management-is-an-adapter-option.md)). Comparing the two is left for when a provider's compaction is out of beta.
