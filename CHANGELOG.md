# Changelog

This project follows [Semantic Versioning](https://semver.org/). Before 1.0.0, a minor version can break the API, and the API will move in milestones 4 and 5. Each design choice behind these entries has a record in [docs/decisions](https://github.com/Fours/steadfast/tree/main/docs/decisions).

## 0.3.0 (2026-12-01)

What log-triage, Steadfast's first user outside its own examples, needed to move onto it unchanged. Under 0.x this is a minor, since a tool that returns a string now sends the model different text.

- **A tool's output that's a string goes to the model as its text,** on both adapters. Before, every output was sent as JSON, so a tool returning log lines sent one escaped string, with its newlines as `\n`. Other outputs still go as JSON, and the journal is unchanged: recordings made on 0.2.0 still replay.
- **`anthropicModel`'s `cache` option** sends a top-level `cache_control: { type: 'ephemeral' }` with each request, so each call in a run reads the transcript the call before it wrote. Default `false`.
- **`Usage` gains optional `cacheReadTokens` and `cacheWriteTokens`**, counted inside `inputTokens`, so a cost can price them apart while budgets stay as they were. The Anthropic adapter reports both when the API does, and the OpenAI adapter reports `cacheReadTokens` from `input_tokens_details.cached_tokens`. A run's `usage` and `treeUsage` carry them once any response has.

## 0.2.0 (2026-11-30)

Milestone 4: evals on replay. A run that happened once becomes a test that runs forever, with no model calls. The new entry point is `/evals`. Everything else is additive, but the Troupe peer range rises, which breaks an install on an older Troupe.

- **`@kylewillett/steadfast/evals`**, runtime-agnostic like the core. It's the only entry point that loads Troupe's Rehearsal, which `test/package.test.ts` checks.
  - **Recordings.** `record(agents, runId)` returns a run tree's journals, verbatim, and the specs of the agents they ran with, as one JSON value. `foldRecording` reads a recorded run as `readRun` does, and `recordedAgents` gives stand-in agents built from a recording's specs. `agentHash` is an agent's fingerprint ([0015](https://github.com/Fours/steadfast/blob/main/docs/decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md)).
  - **Replay against a changed agent.** `replay(recording, agents, { assume? })` answers each model call from the recording while its request matches, runs the tools for real, decides approvals as recorded, and reports the first step that departs, as one of twelve `Divergence` kinds with a sentence that says why. A changed system prompt, tool spec or model stops it unless `assume` says to carry on ([0016](https://github.com/Fours/steadfast/blob/main/docs/decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md)).
  - **Fault injection.** `rehearseRun({ recording, agents, faults? })` is a Rehearsal scenario on one node. Each seed draws Rehearsal's kills, journal faults and clock faults, and Steadfast's own `STEP_FAULTS` on models and tools, and checks the history against `INVARIANTS`: `endsAsRecorded`, `noRepeatedCalls`, `atMostOnceEffects`, `stableIdempotencyKeys`, `journalFolds`, `budgetsHold`, `finishes` and `approvalsSurvive`. A failure shrinks to the fewest faults that still break it, with a replay line ([0017](https://github.com/Fours/steadfast/blob/main/docs/decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md)).
  - **The eval harness.** `evaluate(cases, options)` replays and rehearses cases offline, or runs them live on a real model as durable run trees that resume and re-record. Scores are code. `compare(before, after)` gives paired differences with seeded 95% bootstrap intervals and the cases that regressed, and `report(results)` renders Markdown, misses first ([0018](https://github.com/Fours/steadfast/blob/main/docs/decisions/0018-evals-score-with-code-and-compare-paired.md)).
- **Journals carry more, optionally.** `runStarted` journals `agentHash`, and `attemptFailed` journals `failedAt`, which `readRun`'s attempts show. Journals from 0.1 have neither, and still fold.
- **`ModelCallOptions` gains `runId` and `step`**, which a run always passes, so a model can tell which run and step it's answering. Both are optional for code that calls a model directly.
- **Fixed:** `startRun` restarts its run from the journal, with backoff, when a journal write fails, as sub-runs already did. Before, one failed write stopped the run for good. The rehearsal found it.
- **Troupe** `^1.2.0` is the peer range, for the faults and history entries of a scenario's own that `/evals` needs (Troupe's 1.1.0 and 1.2.0). CI tests the range's lowest version as well as the locked one.
- The README has an "Evals on replay" section, whose quick start the smoke test runs from the tarball on Node 22, 24 and 26.

## 0.1.1 (2026-11-29)

- The package's `homepage` is the demo site, <https://steadfast.kylewillett.com/>, where the README's links to the demo and to the design write-up, "How Steadfast works", now lead. No code changed.

## 0.1.0 (2026-11-28)

The first release: milestones 1 and 2, and what milestone 3's run view reads. Durable agent runs on Troupe actors, in one process, with adapters for Claude and OpenAI. No runtime dependencies: Troupe is the one required peer, and each provider's SDK is an optional peer for its adapter.

- **Runs are actors.** `agent()` defines an agent, and `agent.run(runId, options)` is the actor for one run: an event-sourced Troupe actor whose journal is the run, with every model call and tool call in a supervised child ([0001](https://github.com/Fours/steadfast/blob/main/docs/decisions/0001-a-run-is-a-persistent-actor.md), [0002](https://github.com/Fours/steadfast/blob/main/docs/decisions/0002-steps-run-in-supervised-children.md)).
- **Tools.** `tool()`, with an input schema, an optional Standard Schema `parse`, a timeout, an abort signal and an idempotency key that's the same on every attempt. `RetryableToolError` asks for a retry with backoff.
- **Recovery.** A run spawned again resumes from its journal at the step it was on. An interrupted idempotent tool runs again with the same key, and the model is told about any other that may or may not have run ([0003](https://github.com/Fours/steadfast/blob/main/docs/decisions/0003-unfinished-steps-retry-only-when-safe.md)).
- **Failures and budgets.** Model and tool calls retry with backoff, and wait at least a provider's `retry-after`. Budgets limit steps, tokens, a deadline, attempts per step and depth, and `limits` tightens them for one run.
- **Sub-agents.** `delegate()` makes a tool that hands a task to another agent's run, which resumes rather than retrying, and shares the tree's token budget and deadline ([0006](https://github.com/Fours/steadfast/blob/main/docs/decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md)).
- **Approvals.** `needsApproval` makes a call wait for a person's `decide`, durably, with an optional timeout. The wait is in the journal, so it survives a restart ([0007](https://github.com/Fours/steadfast/blob/main/docs/decisions/0007-approvals-are-durable-waits-in-the-journal.md)).
- **Cancellation.** `cancel` finishes a run `cancelled`, and every run under it journals that too ([0008](https://github.com/Fours/steadfast/blob/main/docs/decisions/0008-cancellation-is-journaled-in-every-run.md)).
- **Progress.** `progressTo` is told each event as it's journaled, in every run of the tree, the model's text as it's written, and where a run resumed ([0009](https://github.com/Fours/steadfast/blob/main/docs/decisions/0009-progress-is-told-to-a-ref.md)).
- **`startRun()`**, for plain async code: a handle with `done`, `cancel` and `decide`.
- **`readRun()`**: a run's state, events and steps from its journal, at any sequence number, with no model calls. Each step has the `request` its model call was given, and the step a run is waiting on the model for is shown. `foldRun()` folds events a caller already has, as `readRun` does.
- **`@kylewillett/steadfast/anthropic`:** `anthropicModel()`, for Claude's Messages API, with streaming and the refusal fallback on by default. Responses are journaled verbatim, and Anthropic's resend rules apply on the way back ([0010](https://github.com/Fours/steadfast/blob/main/docs/decisions/0010-adapters-apply-their-providers-resend-rules.md)).
- **`@kylewillett/steadfast/openai`:** `openaiModel()`, for OpenAI's Responses API, with streaming, and nothing stored at OpenAI ([0011](https://github.com/Fours/steadfast/blob/main/docs/decisions/0011-the-second-adapter-is-openai-responses.md)).
- **`@kylewillett/steadfast/testkit`:** `scriptedModel`, `faultyModel`, the responses `say`, `callTool`, `callTools` and `pause`, and the errors `rateLimited`, `overloaded`, `timedOut` and `badRequest`, for tests on Troupe's virtual time.
- **Troupe** `^1.0.0` is the peer range, and CI tests its lowest version as well as the locked one ([0014](https://github.com/Fours/steadfast/blob/main/docs/decisions/0014-publish-from-ci-with-provenance.md)).
- The API review before this release removed nothing. Each entry point's exact exports are checked by `test/package.test.ts`, and every export and member has TSDoc.
- Published from CI with npm's trusted publishing and provenance ([0014](https://github.com/Fours/steadfast/blob/main/docs/decisions/0014-publish-from-ci-with-provenance.md)).
