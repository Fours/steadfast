# 0015. A recording is a run tree's journals and the agents they ran with, checked by a hash journaled in `runStarted`

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 4

## Context

Milestone 4 turns a run that happened once into a test that runs forever: replayed against a changed agent, and rehearsed under faults, with no model calls. That needs the run in a form that travels: out of the database it ran on, into a repo, a CI job or a browser tab. Each run's journal already holds everything the run learned ([0001](0001-a-run-is-a-persistent-actor.md)), but not what it was asked. `TimelineStep.request` is derived from the agent passed to `readRun`, as it is now ([0012](0012-the-run-view-reads-progress-and-journals.md)), so nothing says whether that's the agent the run ran with. Milestone 3's open question 3 left that for here.

## Decision

A **recording** is one JSON value:

- `format: 1`, so a later Steadfast can read an old recording or refuse it plainly
- `root`, the root run's agent and id
- `agents`, a spec of every agent in the tree, root first and then depth first through its delegations: name, model name, hash, system prompt, budget, and each tool's name, description, input schema, idempotence, timeout, whether it needs approval (`true`, `false` or `'byInput'` for a function, whose answers are journaled), approval timeout, and the agent it delegates to, by name
- `runs`, every run in the tree, the root first and each sub-run after the step that delegated to it, as its agent's name, its run id and its journal verbatim: each event with its `seq` and timestamp

Runs are named by agent and run id, never by node or actor, so a run recorded on a cluster in milestone 5 records the same way.

**The fingerprint.** `runStarted` gains `agentHash`: 64-bit FNV-1a over the canonical JSON (keys sorted, at every depth) of the model's name, the system prompt, and each tool's name, description and input schema, in order. That's exactly what the model is told, so a tool's body, its idempotence and timeout, the budget and the clock aren't in it. It's 16 hex digits, with no prefix for the algorithm: a change to the algorithm would supersede this record, and old journals would read as changed. It's non-cryptographic, since it only has to notice a change, and synchronous, since the run needs it in the command that starts it and Web Crypto's digest is async. It's hashed over UTF-8 bytes, encoded by hand, since `TextEncoder` isn't in every runtime's language.

**`attemptFailed` gains `failedAt`**, on the agent's clock, when the run heard of the failure, so a recording keeps how long a failed attempt took. Both new fields are optional, so a journal from before milestone 4 still folds.

**`record(agents, runId, { unchecked? })`** reads each run of the tree through `readRun`. `agents[0]` is the root's agent, and sub-agents are found through its delegations, as the run finds them, so a case's whole list can be passed as it is. It refuses an agent whose hash doesn't match a run's `runStarted`, unless told `unchecked`, so a recording never claims a spec its run didn't use. An agent whose run journaled no hash, or one recorded with `unchecked`, has `unchecked: true` in its spec. It writes nothing: the caller puts the JSON where it likes, as the example's `--record <file>` does.

**`foldRecording(recording, runId, upTo?)`** gives the same `RunTimeline` as `readRun`, from the recording alone. It folds with `foldRun` through **stand-in agents**, `recordedAgents(recording)`: real agents built from the specs, so every request and sub-run is derived as it was from the live ones, whose models, tools and journals refuse to be used. The run view's store takes them as its agents, and `foldRecording` in a promise as its `read`, as 0012 planned.

**The journal stays the run.** A recording is a copy of journals, never a second source of truth, and its model responses are verbatim ([0010](0010-adapters-apply-their-providers-resend-rules.md)). The full specs, which can be long, live only in recordings, and a journal carries 16 hex digits per run.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The full system prompt and tool specs in `runStarted` | Every run would journal its prompt and schemas again, which can run to kilobytes, for something a recording can carry once |
| No fingerprint: a recording takes the agent as it is when it's recorded | A recording made after a prompt change would claim the run was asked something it never was, and replay would then match a request that never happened |
| A cryptographic hash through Web Crypto | Async, so `runStarted` couldn't be journaled in the command that starts the run. Nothing here needs resistance to collisions found on purpose |
| Hash everything about the agent, budget and tool settings included | A budget change would read as a different agent, though the model was asked the same. Replay finds a budget the recorded run would break on its own (milestone 4's T3) |
| `foldRecording` builds no agents, and folds through a fold of its own | It would drift from `readRun` and from recovery the first time either changed, as 0012 found for the store |
| `record(root, runId)`, taking only the root | Fits a single call, but the eval harness holds each case's agents as a list, root first, and would have to pick the root out every time |

## Evidence

Proved in milestone 4's T2, and accepted in T6.

**T2 (2026-11-29):**

- `test/evals/recording.test.ts`: incident 4211, a two-level tree with an approval decided after a wait and a rate-limited model call, records and folds with `foldRecording` to exactly what `readRun` gives, for both runs, at every `seq`. The recording survives `JSON.stringify` and `JSON.parse` unchanged, and a `format` of 2 is refused. `record` refuses a triage agent whose system prompt changed after its run, and with `unchecked` records it marked unchecked. A journal appended by hand with no `agentHash` and no `failedAt` still folds, and records as unchecked.
- `test/evals/fingerprint.test.ts`: `agentHash` changes with the system prompt, a tool's name, description or schema, the tools' order, a tool added, and the model's name, and not with a tool's body, idempotence or timeout, the budget, the clock, or the order of a schema's keys. FNV-1a matches its published test vectors.
- `test/inspector/recording.test.ts`: the run view's store, given `recordedAgents` and `foldRecording` and nothing else, shows the recorded tree, each run's events and state as recorded, and scrubs it.
- `npm run example:check`: `--record` writes the example's tree, and the file folds to a completed run for both agents.

**T6 (2026-11-30):**

- The evals page opens a rehearsed seed's runs as a recording, rebuilt from the seed's journal with the recorded agents' specs, through `recordedAgents` and `foldRecording` and nothing new in the package. `test/demo/evals-seed-run.test.ts` folds a history written from incident 4211's recording to exactly the recording's own timeline, and `e2e/evals.spec.ts` shows seed 142's two runs in the run view and scrubs them.

## Consequences

- A reader can say "changed since this run" for any journal written from milestone 4 on, by comparing `agentHash` with the agent's. The run view doesn't yet.
- Old journals have no hash, so their recordings say their agents are unchecked, and replay can't tell whether a request differs because the agent changed or because it was never checked.
- A recording is cached by identity for its stand-ins, so one changed after it's first folded keeps folding as it was. Recordings are values, never edited in place.
- The hash covers only what the model is told. A change to a tool's body is invisible to it by design, which is what replay (T3) checks, by running the tool.
- A change to what goes into a request, such as a new field on `ToolSpec`, changes every agent's hash, and supersedes this record.
