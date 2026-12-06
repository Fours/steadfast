# Design decisions

Each file here records one design choice: the choice itself, the alternatives, and the evidence for it. Write them for a reader, not just as notes to yourself. They're told as one story in the public write-up, [How Steadfast works](https://steadfast.kylewillett.com/how-it-works/), on the demo site, where every claim links to its record. A new record needs a place in that story: `test/demo/records.test.ts` fails until the page cites it.

## How to add one

1. Copy `template.md` to `NNNN-short-title.md`, using the next free number.
2. Set the status:
   - **Proposed** means it's planned but not proven yet.
   - **Accepted** means it's backed by evidence or built.
   - **Superseded by NNNN** means a later record replaced it. Don't delete old records, and don't rewrite their history.
3. Add a row to the index below.
4. Put raw benchmark output in `data/`, named after the record, and link it from the Evidence section. Every set of numbers states the machine, the runtime and its version, and the exact command, so it can be rerun.

When you change a decision, update its record in the same commit as the code.

Troupe's records are in `../troupe/docs/decisions/`. Cite them as "Troupe's 0011" when a choice here rests on one there.

## Index

| # | Decision | Status | Milestone |
| --- | --- | --- | --- |
| [0001](0001-a-run-is-a-persistent-actor.md) | A run is a persistent Troupe actor, and its journal is the run | Accepted | 1 |
| [0002](0002-steps-run-in-supervised-children.md) | Model and tool calls run in supervised child actors, and the run only persists their results | Accepted | 1 |
| [0003](0003-unfinished-steps-retry-only-when-safe.md) | An unfinished step is retried on recovery when it's safe to repeat, and reported to the model when it isn't | Accepted | 1 |
| [0004](0004-built-on-troupe-with-no-other-dependencies.md) | Built on Troupe, with no other runtime dependencies: providers are adapters over structurally typed clients | Accepted | 1 |
| [0005](0005-model-responses-are-journaled-verbatim.md) | Model responses are journaled verbatim, so runs replay without the model and providers get their own blocks back | Superseded by 0010 | 1 |
| [0006](0006-a-sub-agent-is-a-child-run-that-resumes.md) | A sub-agent is a child run, with its own journal, so an interrupted one resumes rather than retrying or reporting "may have run" | Accepted | 2 |
| [0007](0007-approvals-are-durable-waits-in-the-journal.md) | Approvals are durable waits: the request and the decision are journaled events, and the wait is derived from state | Accepted | 2 |
| [0008](0008-cancellation-is-journaled-in-every-run.md) | Cancellation is journaled in every run of the tree, and a finished run closes its unfinished sub-runs on recovery | Accepted | 2 |
| [0009](0009-progress-is-told-to-a-ref.md) | Progress is told to a ref captured by the run's definition: journaled events with their `seq`, and streamed text at most once | Accepted | 2 |
| [0010](0010-adapters-apply-their-providers-resend-rules.md) | Adapters apply their provider's rules for resending a response, and the journal stays verbatim | Accepted | 2 |
| [0011](0011-the-second-adapter-is-openai-responses.md) | The second adapter is OpenAI's Responses API, because it differs from Anthropic's where `Model` could have been shaped by it | Accepted | 2 |
| [0012](0012-the-run-view-reads-progress-and-journals.md) | The run view is built from progress and journals alone, only watches, and sits beside Backstage | Accepted | 3 |
| [0013](0013-the-demo-runs-the-package-in-the-browser.md) | The demo runs the real package in the browser, on scripted models paced on virtual time, with no backend and no key | Accepted | 3 |
| [0014](0014-publish-from-ci-with-provenance.md) | Releases are published from CI with trusted publishing and provenance, from 0.1.0, with Troupe's peer range tested at both ends | Accepted | 3 |
| [0015](0015-a-recording-is-a-run-trees-journals-and-its-agents.md) | A recording is a run tree's journals and the agents they ran with, checked by a hash journaled in `runStarted` | Accepted | 4 |
| [0016](0016-replay-answers-from-the-recording-until-a-request-departs.md) | Replay answers from the recording until a request departs from it, says where and why, and never guesses what a model would say | Accepted | 4 |
| [0017](0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md) | Faults on models and tools are drawn, shrunk and replayed by Rehearsal with its own, and invariants for agent runs read only the history | Accepted | 4 |
| [0018](0018-evals-score-with-code-and-compare-paired.md) | Evals score with code, compare results as paired differences, and call a real model only when a person runs them | Accepted | 4 |
| [0019](0019-the-evals-page-rehearses-in-a-worker-and-opens-seeds-as-recordings.md) | The evals page rehearses in a worker, plants its bugs from source, and opens a seed's runs as a recording | Accepted | 4 |
| [0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md) | A run on a cluster is a remembered sharded entity named by its run id, started by a message, with its sub-runs as its children | Accepted | 5 |
| [0021](0021-callers-follow-a-run-by-a-watch-they-renew.md) | Callers follow a run by a watch they renew, so its next incarnation finds them, and gaps are filled from the journal | Accepted | 5 |
| [0022](0022-a-run-being-handed-off-finishes-its-calls-in-flight.md) | A run being handed off finishes its calls in flight, up to a bound, before it moves | Accepted | 5 |
| [0023](0023-runs-are-rehearsed-on-three-nodes.md) | Runs are rehearsed on three nodes, with milestone 4's invariants over every run and new ones for the cluster | Accepted | 5 |
| [0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md) | What failover costs, measured with real processes on Postgres | Accepted | 5 |
| [0025](0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal.md) | The cluster page runs its nodes in the page, counts calls as the example's tables do, and marks each run's incarnations from its journal | Accepted | 5 |
| [0026](0026-the-api-is-a-committed-report.md) | The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit | Accepted | 6 |
| [0027](0027-each-releases-journals-are-fixtures.md) | From 1.0.0, each release's journals are fixtures, and every later 1.x folds and resumes them | Accepted | 6 |
| [0028](0028-what-1-0-promises.md) | What 1.0 promises: the export lists, the journal, open unions, and a replay line within its version | Accepted | 6 |
| [0029](0029-mutation-testing-on-demand.md) | Mutation testing covers the run's fold and the invariants, and runs on demand, not on every push | Accepted | 6 |
| [0030](0030-audition.md) | Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong | Accepted | 6 |
| [0031](0031-a-run-compacts-its-own-transcript.md) | A run compacts its own transcript in a supervised step, journals the summary, and sends nothing from before it | Accepted | 7 |
| [0032](0032-provider-side-context-management-is-an-adapter-option.md) | Provider-side context management is an adapter option, and its blocks are journaled and resent as they came | Accepted | 7 |
| [0033](0033-what-compaction-costs-and-keeps.md) | What compaction costs and keeps, measured on a recorded long case and a live one | Accepted | 7 |
| [0034](0034-replay-and-the-rehearsal-treat-a-compaction-as-a-model-call-of-its-own.md) | Replay and the rehearsal treat a compaction as a model call of its own | Accepted | 7 |
