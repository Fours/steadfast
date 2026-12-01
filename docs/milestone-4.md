# Milestone 4: Evals on replay

Source: [roadmap](roadmap.md), Milestones → 4. Fault injection follows Troupe's milestone 5 (`../troupe/docs/milestone-5.md`) and its Rehearsal, which Troupe 1.0.0 exports as `@kylewillett/troupe/rehearsal`. The harness's scoring and comparisons follow log-triage's (`../log-triage/src/eval/`). Carries milestone 3's open question 3 (the agent's fingerprint) and T4's note on failed attempts' waits. Open questions 1 to 8 answered in spec review on 2026-11-29.

## Outcome

A run that happened once becomes a test that runs forever, for free. Record any run, scripted or on a real model, and Steadfast can:

- **replay it against a changed agent**, with no model calls, and say exactly where the change takes the run off its recording, and why: a tool that now returns something else, an input the new schema rejects, a tool that now needs approval, a budget the run would break
- **rehearse it under faults drawn from a seed**: rate limits, overloads, timeouts and cut-off streams on the model, crashes and hangs in tools, process kills, a slow or failing journal and drifting clocks. Each seed's run is checked against what must hold for an agent run, a failure is shrunk to the fewest faults that still break it, and one printed line replays it exactly
- **score a set of cases** with code, no LLM judge, compare two sets of results as paired differences with intervals, and say which cases regressed

The model is called only when a person asks for it, to record or re-record, never in a test.

**Demo at the end:**

```bash
npm run example:eval
```

replays the incident-triage cases against their recordings, then rehearses each under 200 seeds of faults, and prints a score table and "0 failures". Change `query_metrics` to round its values to two places (`-- --change round-metrics`), and run it again: case `4211-approved` "left its recording at step 2: query_metrics returned a different result", as do the other two, and the report says they need recording again. Plant a bug with `-- --plant retry-unsafe-tool`, which retries `page_oncall` after a kill: seed 142 fails `atMostOnceEffects`, shrunk to one kill while the page is going out, with a replay line that reproduces it. Then open `steadfast.kylewillett.com/evals/`, where the same rehearsal runs seed after seed in your browser, plant the bug with a toggle, and click the failing seed to see its run in the run view, scrubbed to the moment it broke. Last, log-triage's 48 incidents run on Steadfast: recorded once on Haiku for about 15 cents, and from then on every tool change is checked offline against all 48, under faults.

## Scope

In scope:

- **Recordings:** a run tree's journals and the agent they ran with, as one JSON value. `runStarted` journals a fingerprint of the agent, so a recording knows it holds the agent its run ran with, and a reader can say "changed since this run"
- **Replay against a changed agent**, on the testkit, with no model calls: answer from the recording while each request matches it, and report the first step that doesn't
- **Fault injection on Rehearsal:** a scenario built from a recording or a script, with Rehearsal's kills, disks and clocks, Steadfast's own faults on models and tools, and invariants for agent runs. This needs two things from Troupe (see "What Troupe needs")
- **Planted bugs** that the invariants must find, as Troupe's [0040](https://github.com/Fours/troupe/blob/main/docs/decisions/0040-planted-bugs-are-found-by-what-they-break.md) does, so the invariants are proven to catch what they're for
- **The eval harness:** cases, scorers, results as JSON, a Markdown report, `compare` with paired intervals, and live runs that re-record
- **The incident-triage example's evals**, `npm run example:eval`, on its cases and recordings
- **log-triage on Steadfast**, in log-triage's repo: its agent as a Steadfast agent, its 48 test incidents recorded on a real model by you, and its eval replaying and rehearsing them
- **An evals page** on the demo site, `/evals/`, and the write-up's new sections
- **0.2.0** on npm, with the `/evals` entry point, after your approval of the tag

Out of scope:

| Item | Where |
| --- | --- |
| An LLM judge. Scores are code, as log-triage's are, so two results differ only because the agent did. A judge can be a scorer someone writes, but Steadfast ships none | Not planned |
| Guessing what a model would say to a request it wasn't recorded with. A prompt change leaves every recording at step 1, and only a live run says what happens next | Not planned. Live runs re-record |
| Running live evals in CI. Tests never call a real model, and a key in CI is a cost nobody watches | Not planned. You run them |
| Context management (milestone 2's open question 6). The evals can measure it now, but its design is its own | Unassigned |
| Approving with changes, who may decide, a cancelled sub-run's usage, a streamed preview of declined text (milestone 2's open questions 3, 5, 8 and 9) | Unassigned |
| Inspecting a Node process's runs in a browser (milestone 3's open question 2) | Unassigned. `/evals/` opens recordings with no process at all |
| Rehearsing runs as sharded entities across many nodes | 5. This milestone's scenarios have one node |
| 1.0 | After milestone 5 |

Design for these without building them. In particular:

- A scenario's node count is a parameter, fixed at one here. Milestone 5's runs are sharded entities, and the same scenario with three nodes rehearses failover, with the same invariants.
- A recording names each run by agent and run id, never by node or actor, so a run recorded on a cluster records the same way.
- The harness takes agents from a factory given the model, persistence and clock, so it can build them on a Rehearsal node, on the testkit or on SQLite with a real model, with no change to a case.

## Design

### Recordings

A recording is everything needed to replay a run tree with no model and no live system, as one JSON value:

```ts
export interface Recording {
  /** The format's version, so a later Steadfast can read an old recording or refuse it plainly. */
  readonly format: 1;
  /** The root run's agent and id. */
  readonly root: { readonly agent: string; readonly runId: string };
  /** Every agent in the tree, as it was when the runs ran: name, model, system prompt, tool specs, budget. */
  readonly agents: readonly AgentSpec[];
  /** Every run in the tree: the root, then each sub-run as its parent delegated to it. */
  readonly runs: readonly RecordedRun[];
}

export interface RecordedRun {
  readonly agent: string;
  readonly runId: string;
  /** The run's journal, verbatim: every event with its seq and timestamp. */
  readonly events: readonly TimelineEvent[];
}
```

- **`record(agents, runId)`** reads the root's journal and every sub-run's, through `readRun`, and returns the recording. It's runtime-agnostic: the caller writes the JSON where it likes. The example gains `--record <file>`, so `npm run example -- --model anthropic --record recordings/4211-claude.json` records a real run.
- **The fingerprint.** `runStarted` gains `agentHash`, a hash of what the run's requests are built from: the system prompt, each tool's name, description and input schema, in order, and the model's name. It's a small, pure, non-cryptographic hash (64-bit FNV-1a over canonical JSON), since it only has to notice a change, and Web Crypto is async where the run needs it at once. Old journals have no hash, and a recording of one says its agent is unchecked. `record` refuses an agent whose hash doesn't match its journal, unless told to record it as unchecked, so a recording never claims a spec its run didn't use. Answers milestone 3's open question 3 (open question 4 here).
- **Failed attempts get a time.** `attemptFailed` gains `failedAt`, on the agent's clock, so a recording keeps how long a failed attempt took, and the run view can show the wait milestone 3's T4 couldn't. It's optional, so old journals still fold.
- **Opening a recording.** `foldRecording(recording, runId, upTo?)` gives the same `RunTimeline` as `readRun`, from the recording alone, with stand-in agents built from its specs. The run view's store takes it as its `read` function, as [0012](decisions/0012-the-run-view-reads-progress-and-journals.md) planned.
- **The journal stays the run** ([0001](decisions/0001-a-run-is-a-persistent-actor.md)). A recording is a copy of journals, never a second source of truth, and model responses in it are verbatim ([0010](decisions/0010-adapters-apply-their-providers-resend-rules.md)).

### Replay against a changed agent

`replay(recording, agents)` runs the current agents on Troupe's testkit, on in-memory persistence and virtual time, with every model replaced by a **replay model** that answers from the recording. It returns:

```ts
export type ReplayResult =
  | { readonly kind: 'matched'; readonly report: RunReport; readonly timeline: RunTimeline }
  | {
      readonly kind: 'diverged';
      /** The run and step that left the recording. */
      readonly runId: string;
      readonly step: number;
      /** Why, in a sentence and as data: what was recorded, and what happened now. */
      readonly reason: Divergence;
      /** The run as far as it matched. */
      readonly timeline: RunTimeline;
    };
```

- **The replay model** answers step n with the recorded response, and the recorded failed attempts before it, if the request matches the recorded request. Each request is compared part by part: the transcript first, then the system prompt, then the tool specs.
- **A transcript that differs** means something the run learned differs: a tool returned another result, a delegation's sub-run ended another way, an approval was decided another way. The recorded response no longer follows, so the replay stops there. That's never ignored.
- **A system prompt or tool specs that differ** stop it too, by default, since the model was never asked the new request. `assume: ['system', 'tools']` carries on as if the model would answer the same, which is what a change to a tool's body or a budget wants checked, when the description also changed (open question 2).
- **Other divergences,** found before any request: a recorded tool call whose input the new tool's `parse` rejects, a tool that's gone, a call that now needs approval or no longer does, and a budget the recorded run would break. Each has its own `Divergence` kind.
- **Tools really run**, with the recorded inputs, since what they return now is what's being checked. Tools with side effects are the case's business: the example's tools are in-memory.
- **Approvals are decided as recorded**: the same decision, by the same person, after the same wait in virtual time.
- **Exact replay is the same thing with nothing changed.** A replay of an unchanged agent must match, step for step, with the same journal but for timestamps. That's the first test, and it's how a recording is checked when it's made.

### Fault injection on Rehearsal

`rehearseRun(options)` builds a Rehearsal scenario that runs a case's agents on one simulated node, and draws faults from each seed ([Troupe's 0034](https://github.com/Fours/troupe/blob/main/docs/decisions/0034-a-run-is-a-seed-and-a-plan.md)):

- **The node.** Its `setup` builds the agents on the incarnation's system, with the simulated database's persistence and the incarnation's clock, and spawns the case's runs. On a later incarnation, after a kill, it spawns every run again, and each recovers from its journal, as a restarted process would. Runs are plain persistent actors here, not sharded entities: that's milestone 5.
- **The model** is the replay model, or a scripted one, paced on the node's scheduler: it waits the recorded time between a step's request and its response, and streams its text through it, so a kill can land mid-sentence.
- **Approvals** are decided as recorded, by a driver on the node that sends `decide` to the run after the recorded wait. A kill while it waits is a kill: the next incarnation's driver finds the wait in the journal and decides it then.
- **Rehearsal's faults:** `nodes` (kills and pauses), `disks` (slow appends, hangs, errors and lost replies on the journal) and `clocks` (drift and jumps). The network has nothing to do with one node.
- **Steadfast's faults,** drawn into the same plan, shrunk with it and carried in the same replay line (needs T1):
  - on the model: `rateLimited` with a `retry-after`, `overloaded`, a call that hangs until its timeout, and a stream cut off part way through. Each lasts a window of simulated time, and every call in the window fails
  - on tools: `RetryableToolError`, a hang past the tool's `timeoutMs`, and a crash after its effect but before it returns
  - only faults the run is meant to survive are drawn by default. A non-retryable model error ends a run `failed` by design, so it's opt-in
- **The invariants**, each a `check(history)` over the run's history, never the live system:
  - `endsAsRecorded`: every root run ends with its recorded outcome and text. Two endings are *expected*, counted apart like Rehearsal's `expected`: a step whose attempts ran out under the plan, which ends the run `failed` as its budget says, and a kill that cut off a tool that isn't idempotent, after which the model is told it may or may not have run ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)) and the recording no longer follows
  - `noRepeatedCalls`: no model call is made for a step whose response was already journaled when the call began
  - `atMostOnceEffects`: a tool that isn't idempotent has its effect at most once per call
  - `stableIdempotencyKeys`: every attempt at a call, in every incarnation, has the same idempotency key
  - `journalFolds`: every run's journal has no gaps and folds with `foldRun`, so `readRun` can always read it
  - `budgetsHold`: no run takes more steps than its budget, or more tokens than its budget plus one step, or finishes later than its deadline plus one step's timeout
  - `finishes`: once the faults end, every run finishes within a bound
  - `approvalsSurvive`: every approval the run asked for is decided exactly once, and a decision made before a kill is never asked again after it
- **What happened outside the journal.** `noRepeatedCalls`, `atMostOnceEffects` and `stableIdempotencyKeys` need to know when each model call began and each tool's effect happened, which no journal holds. The replay model and the tool wrappers record them as history entries of the scenario's own (needs T1).
- **Planted bugs.** An internal module, never exported, plants a bug in the run for a test, as Troupe's `plant` does. Each plant must be found by the invariant it's named for within 500 seeds: `retry-unsafe-tool` (recovery retries a tool that isn't idempotent), `key-per-attempt` (the idempotency key includes the attempt), `forget-response` (recovery derives the pending step from the wrong event, and calls the model again), `forget-approval` (the wait isn't rebuilt after a restart), and `ignore-deadline` (a recovered run reads its deadline from the new incarnation's start). If a plant isn't found, the invariant or the faults are too weak, and that's fixed before the task is done.
- **How many seeds.** CI rehearses each example case on 200 seeds and each plant on 500. `npm run rehearse -- --seeds 10000` runs more on demand. A run is about two minutes of simulated time, which Rehearsal runs in well under a second.

### What Troupe needs

Rehearsal draws, shrinks and replays only its own faults, and its history holds only its own entries. Steadfast's faults on models and tools have to be in the same plan, or a failure can't shrink to them or replay from one line, and its invariants need to see model calls and tool effects. Drawing them from the node's random would replay but never shrink, and a harness of Steadfast's own would copy Rehearsal's kills, disks and shrinking. So this is a gap to raise with Troupe, not to work around here (open question 1).

What Steadfast needs, for Troupe's own spec to design:

- **Faults of a scenario's own.** A scenario declares fault kinds: a name, which nodes they can land on, how often and how long, and a JSON payload drawn from the plan's stream. Rehearsal draws them into the plan beside its own, shrinks them the same way (removed, shortened, moved later), and carries them in the replay line. The scenario hears each one begin and end on the node it's on, as `setup` hears a new incarnation.
- **History entries of a scenario's own.** Code on a node can add an entry, with a kind of the scenario's choosing and a JSON payload, at simulation time, which invariants see in order with the rest. The history's entry kinds are already open to additions in a minor version ([Troupe's 0039](https://github.com/Fours/troupe/blob/main/docs/decisions/0039-what-1-0-promises.md)).
- **A scenario of one node with no shards.** It probably works now, since `setup` can return no entity types. T1 checks it, with a test in Troupe if it isn't one already.

Troupe's milestone 6 adds no runtime features, so this is a Troupe minor, 1.1.0, after it or beside it, which is Troupe's call. T1 raises it and waits for the release. T2, T3 and T5 don't need it. T4 can start on Rehearsal's own faults and invariants that read only the journal, and adds the rest when 1.1.0 is out. The peer range moves to `^1.1.0` only if `/evals` needs it: the main entry still runs on 1.0.0, and CI's lowest-Troupe job tests the floor either way.

### The eval harness

The harness runs cases and scores them. It's in `/evals`, runtime-agnostic, and writes nothing itself:

```ts
export interface EvalCase<Score extends Record<string, number | boolean>> {
  readonly name: string;
  /** Builds the case's agents, the root first, on the model, persistence and clock it's given. */
  readonly agents: (env: AgentEnv) => readonly Agent[];
  readonly input: string;
  /** The run it's replayed against, and rehearsed from. Missing for a case that's only run live. */
  readonly recording?: Recording;
  /** Scores a finished run, in code. */
  readonly score: (report: RunReport, timeline: RunTimeline) => Score;
}

evaluate(cases, { mode: 'replay' }); // offline: replay each recording, no model calls
evaluate(cases, { mode: 'live', model, persistence, concurrency }); // a real model, and new recordings
evaluate(cases, { mode: 'replay', rehearse: { seeds: { from: 1, count: 200 } } }); // and under faults
compare(before, after); // paired differences, with 95% intervals, and the cases that regressed
```

- **Results** are one JSON value: each case's outcome (matched, diverged and where, or its live report), its scores, its usage, its rehearsal (seeds run, failures and their replay lines), and the config: Steadfast's version, each agent's hash and the recording's. `report(results)` renders it as Markdown, with the misses first.
- **Live runs re-record.** A live case returns a new recording beside its scores. That's the loop: a prompt change leaves every recording at step 1, a live run scores the new prompt and records what it did, `compare` says whether it's better, and the new recordings replace the old ones in a commit of their own.
- **Comparisons are paired,** case by case, as log-triage's `compare` is: each metric's mean difference with a 95% bootstrap interval, drawn from a seeded random so a comparison is the same every time it's run. A case that passed a boolean score before and fails it now is a regression, listed by name.
- **A live run never stops on one case.** A case that errors is recorded with its error, and errors that would hit every case, such as a rejected key, stop the run after the cases in flight, as log-triage's do.
- **Runs durably.** A live eval is a Steadfast run tree per case on SQLite, so a killed eval resumes where it was, with no case paid for twice. That's Steadfast's own claim, tested on itself.

### log-triage on Steadfast

log-triage is an agent built to be measured, on a loop of its own. In its repo, as its own commits (open question 3):

- Its agent becomes a Steadfast agent on the Anthropic adapter, with the same tools, prompts and budgets, and the same `outcome`s. Its scorer is unchanged.
- **You record its 48 test incidents** on Haiku 5.5 at low effort, about $0.003 each. The recordings are committed.
- Its eval gains `--replay`, which checks a change against all 48 with no model calls, and `--rehearse`, which runs them under faults. Its scores from a live run on Steadfast are compared with its last run on its own loop, as a check that the port changed nothing it measures.
- log-triage depends on `@kylewillett/steadfast` from npm, so it comes after 0.2.0 is out.

### The evals page

A third page on the demo site, `/evals/`, as Troupe's `/rehearsal/` is ([Troupe's 0044](https://github.com/Fours/troupe/blob/main/docs/decisions/0044-rehearsal-page-runs-in-a-worker-and-draws-recorded-runs.md)):

- Incident 4211's recording is rehearsed in a Web Worker, seed after seed, with a strip of each seed's faults and whether it held.
- A toggle plants one of the planted bugs. The page finds it, shrinks it, and shows the replay line.
- Clicking a seed opens its run in milestone 3's run view, from the journal in its history, scrubbed to the moment the invariant broke.
- A "change the tool" button replays the recording against a changed `query_metrics`, and shows where it leaves the recording.
- Words first, as on the other pages. It works on a phone, one panel at a time.

The write-up gains a section, "Evals on replay", between watching a run and the providers, citing each new record.

### Layout and build

```
src/evals/              /evals: record, foldRecording, replay, rehearseRun, the invariants, evaluate, compare, report
src/internal/plants.ts  planted bugs, for tests. Never exported
examples/incident-triage/
  evals/                the example's cases, scorers and recordings, and `example:eval`
demo/evals/             the evals page, a fourth Vite entry
```

- `/evals` imports Troupe's `/rehearsal`. The main entry and `/testkit` load neither, which `test/package.test.ts` checks.
- `npm run rehearse` runs the example's cases and plants on more seeds, on demand, as Troupe's hunt does.
- `src/`'s 90% line threshold covers `src/evals/` too.

## Tasks

Do these in order, except T1, which runs in Troupe alongside T2 and T3. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. Troupe: faults and history entries of a scenario's own | Done | 087252c |
| T2. Recordings | Done | aad8d22 |
| T3. Replay against a changed agent | Done | d2ab2a3 |
| T4. Fault injection on Rehearsal, and planted bugs | Done | 09ee74a |
| T5. The eval harness, and the example's evals | Done | 1bbd7af |
| T6. The evals page and the write-up | Done | fc8fe6f |
| T7. 0.2.0 | Done | 4f596bb |
| T8. log-triage on Steadfast | Done | 9b69d84 |

### T1. Troupe: faults and history entries of a scenario's own

- Raise "What Troupe needs" with Troupe, as milestone 3 did for `/backstage/ui`: a section in Troupe's open work, designed and recorded there, in Troupe's own commits
- Once Troupe releases it, move Steadfast's Troupe dev dependency to that release, and note here what shape it took

**Done when:**

- [x] Troupe has released a version whose scenarios can declare faults of their own, which are drawn, shrunk and replayed with Rehearsal's, and add entries of their own to the history
- [x] A Troupe test runs a scenario of one node with no shards
- [x] Steadfast's dev dependency is on that release, and lint, typecheck and test pass on it

Notes from T1:

- Troupe 1.1.0 (2026-11-29, tag `v1.1.0` on Troupe's `d782f5a`, with provenance) adds it, recorded in [Troupe's 0049](https://github.com/Fours/troupe/blob/main/docs/decisions/0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md), Accepted. It was released from Troupe's `main`, beside its milestone 6, which adds no runtime features, so that milestone's release becomes 1.1.1 or 1.2.0. Its smoke test passed from npm on Node 22, 24 and 26.
- **Declaring faults:** `faults.own`, a map from a kind's name to `{ nodes, weight, lastingMs, draw }`. Every option is optional: `nodes` defaults to every host, `weight` to 1 (how many times as often as one built-in kind it's picked), `lastingMs` to the scenario's range, and `draw(chance)` gives a JSON payload from the plan stream. A name can't be a built-in kind's. Own kinds are drawn whenever they're declared, and `only` still names built-in kinds alone. A scenario with no own kinds draws exactly the plans it did on 1.0.0.
- **In a plan:** `{ at, own, node, ms, data }`, which shrinking removes, halves and moves later like any fault, never editing `data`, and which the replay line carries as it is. `checkPlan` checks each against the declared kinds and their nodes.
- **On the node:** `SetupContext.faults` is a `NodeFaults`, with `active()`, the own faults under way on the node now, in plan order, and `on(listener)`, which hears `(fault, 'begin' | 'end')` on the incarnation's clock, so a paused node hears it when it wakes and a killed one never does. A fault outlives a kill: the next incarnation finds it in `active()` and hears it end. A listener that throws is logged at `error`. So T4's model and tool wrappers read `active()` when a call is made, and listen for a hang's end.
- **History entries:** `SetupContext.note(name, data)` adds `{ kind: 'note', time, node, inc, name, data }`, a `NoteEntry`. It's one fixed `kind` with a free `name`, so a `switch` over `kind` still narrows. `data` is checked as JSON and copied, and a note from an ended incarnation is dropped. T4's `noRepeatedCalls`, `atMostOnceEffects` and `stableIdempotencyKeys` read them.
- **One node:** a node fault can now land on a scenario's only host. Before, a one-host scenario with `nodes: true` drew no kill, pause, leave, drift or cut at all, so T4's kills would never have been drawn. Troupe's `test/rehearsal/own.test.ts` runs a one-node scenario with no shards through kills and leaves.
- The history's last entry, `journal`, already holds every stored event, so T4's journal-only invariants need nothing new.
- The Troupe dev dependency is `^1.1.0`. The peer range stays `^1.0.0`, since the main entry doesn't need 1.1.0. T4 moves it, if `/evals` does, and CI's lowest-Troupe job tests the floor either way.

### T2. Recordings

Write [0015](decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md), Proposed.

- `agentHash` in `runStarted`, and `failedAt` in `attemptFailed`, both optional
- `record`, `foldRecording` and the `Recording` types in `/evals`
- `--record <file>` in the example, and the run view's store reading a recording

**Done when** tests cover:

- [x] A recording of a two-level run with an approval folds, with `foldRecording`, to the same timeline `readRun` gives, at every `seq`
- [x] `agentHash` changes when the system prompt, a tool's name, description or schema, their order, or the model's name changes, and not when a tool's body or the budget does
- [x] `record` refuses an agent whose hash doesn't match its journal, and a journal with no hash records as unchecked
- [x] A journal written before this milestone, with no `agentHash` or `failedAt`, still folds and records
- [x] A recording survives `JSON.stringify` and `JSON.parse` unchanged, and `foldRecording` refuses a `format` it doesn't know
- [x] The run view's store, given `foldRecording` as `read`, shows a recorded run with no live system

Notes from T2:

- [0015](decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md) is Proposed, with T2's evidence. It's cited for now in the write-up's "Watching a run", since `test/demo/records.test.ts` needs every record cited. T6 moves the citation to "Evals on replay".
- **`/evals` is an entry point now**, in `package.json`, `tsconfig.json`'s paths and `test/package.test.ts`'s lists, since the example imports `record` by name from `dist/`. It exports `agentHash`, `record`, `foldRecording`, `recordedAgents`, and the `Recording`, `RecordedRun`, `AgentSpec`, `RecordedTool` and `RecordOptions` types. T7 still adds the changelog, the README and the check that the main entry and `/testkit` load no Rehearsal. The demo's Vite alias for it waits for T6.
- **`recordedAgents(recording)`** is new to the design: stand-in agents built from the specs, which `foldRecording` folds through, and which the run view's store takes as its `agents`. Their models, tools and journals refuse to be used.
- **`record(agents, runId, { unchecked? })`** takes `agents[0]` as the root and finds sub-agents through its delegations, so a case's list can be passed as it is. Agents the tree doesn't reach aren't recorded. Every agent the tree can reach is, even one with no run yet, and so is a sub-run whose journal is still empty.
- **An `AgentSpec`** is name, model name, hash, `unchecked?`, system prompt, budget and tools. Each tool keeps its name, description, input schema, idempotence, timeout, `needsApproval` (`true`, `false` or `'byInput'`), `approvalTimeoutMs` and `delegatesTo` by name.
- **The hash** is 16 hex digits with no algorithm prefix, computed once per agent. `foldRecording` is synchronous, and the store's `read` wraps it in a promise.
- `failedAt` is in `TimelineAttempt` too. The run view doesn't show a failed attempt's wait yet: that's for T6's run view on a seed's journal.
- `npm run example -- --record <file>` writes the tree's recording once the run finishes, and `example:check` checks that the file folds to a completed run.

### T3. Replay against a changed agent

Write [0016](decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md), Proposed.

- The replay model, `replay`, and the `Divergence` kinds
- Approvals decided as recorded

**Done when** tests cover:

- [x] Replaying an unchanged agent matches at every step, with the same journal but for timestamps, for a scripted run with sub-runs, approvals and failed attempts
- [x] Each change is found at the right step with the right kind: a tool's result, a tool's schema rejecting a recorded input, a tool removed, approval now needed and no longer needed, a budget the run would break, the system prompt, and a tool's description
- [x] With `assume: ['system', 'tools']`, a changed system prompt or description replays to the end, and a changed tool result still stops it
- [x] A changed sub-agent is found in the sub-run, and reported with the step in the parent that delegated to it
- [x] Replay makes no call to any model but the replay model, checked with a model that throws

Notes from T3:

- [0016](decisions/0016-replay-answers-from-the-recording-until-a-request-departs.md) is Proposed, with T3's evidence, and cited in the write-up's "Watching a run" beside 0015 for now. T6 moves both citations to "Evals on replay".
- **`ModelCallOptions` gains `runId` and `step`**, which the run always passes. They're optional, so code that calls a model directly needn't. The replay model answers by them, and T4's call notes can too.
- **`replay(recording, agents, { assume? })`** takes `agents[0]` as the root, as `record` does. `assume` takes `'model'` as well as `'system'` and `'tools'`, since a different model's name is a request no recorded response answers. Both results carry `assumed` and `recording`, the replayed tree recorded with the current agents, beyond the spec's sketch. `diverged` also has `via`: the runs above the one that left, root first, with the step in each that delegated.
- **Twelve `Divergence` kinds**, each with data and a `message` that reads after "left its recording at step 2: ". They are `toolResult`, `inputRejected`, `toolRemoved`, `approvalNeeded`, `approvalNotNeeded`, `budget`, `system`, `tools` (description, input, added, removed or order), `model`, `pastRecording`, `ending` and `transcript`.
- **Where each is found.** A request's differences, and how the new agent would treat the recorded response, are found in the replay model before it answers, so no tool runs that the recording didn't. A changed tool result is reported at the request that departs, as the Outcome's demo says (step 2 for `query_metrics`), with the call in the data. A delegation's different result is traced into its sub-run. Endings are compared when the root finishes, deepest run first.
- **Removing a tool or changing its schema changes the specs the model is told about**, so without `assume: ['tools']` the replay stops at step 1 with `tools`. With it, the replay reaches the call and reports `toolRemoved`. A `parse` change isn't in the specs, so it's found at the call.
- **Pacing.** Virtual time starts at the recorded root's `startedAt`. Each answer and failed attempt comes no sooner than its recorded time from the root's start, so deadlines and approval waits keep their recorded order. Tools take what they take now. T4 adds streaming through the wait.
- **A person's cancels** are replayed at the recorded time. A sub-run cancelled by its parent's end is left to its parent. A run that ended on the model's failure has it thrown again.
- **A recording whose root hasn't finished** is refused at once.
- A tool's failed attempts that don't recur aren't divergences, since the model never saw them. So "the same journal" holds only for tools that behave the same each time.

### T4. Fault injection on Rehearsal, and planted bugs

Write [0017](decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md), Proposed.

- `rehearseRun`: the one-node scenario, the paced replay model, the approvals driver, and Steadfast's fault kinds on T1's release
- The invariants, and the planted bugs in `src/internal/plants.ts`
- `npm run rehearse`

**Done when:**

- [x] The example's recorded cases hold on 200 seeds each, with every fault kind drawn at least once across them
- [x] Each planted bug is found within 500 seeds by the invariant named for it, and its shrunk plan replays from its line and breaks the same invariant
- [x] A seed's run replayed from its line gives the same history, byte for byte, and `determinismEvery` finds no difference over 200 seeds
- [x] A kill during `page_oncall` ends as expected, counted apart, and every other kill ends as recorded
- [x] A rate limit's wait is at least its `retry-after`, and a model or tool fault is retried with backoff and never journaled as the step's result
- [x] Each invariant fails on a hand-made history that breaks it, in a unit test of its own

Notes from T4:

- [0017](decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md) is Proposed, with T4's evidence, and cited in the write-up's "Watching a run" beside 0015 and 0016 until T6 moves them.
- **Troupe needed two more things,** which Troupe 1.2.0 added (tag `v1.2.0`, released from Troupe's `main` with its milestone 6) as [Troupe's 0050](https://github.com/Fours/troupe/blob/main/docs/decisions/0050-setup-gets-its-clock-and-an-invariant-can-expect-a-violation.md):
  - `SetupContext.scheduler`, the incarnation's clock, since setup had no way to give agents a clock or let the replay model wait
  - `Violation.expected`, so `endsAsRecorded` counts its expected endings apart in `Run.expected`, as Rehearsal counts lease overlaps
  
  The Troupe dev dependency and the peer range are both `^1.2.0` now, since `/evals` needs it, so CI's lowest-Troupe job tests 1.2.0.
- **`rehearseRun({ recording, agents, assume?, faults?, finishWithinMs? })`**, `STEP_FAULTS` and `INVARIANTS` are in `/evals`. It takes `agents` as `replay` does. Scenarios come from a recording only, as agreed when T4 was planned: a script is recorded first. `faults` has Rehearsal's three groups or `only`, `steps` for Steadfast's own kinds, `unsurvivable`, and Rehearsal's rates.
- **The example's recorded cases moved here from T5:** `examples/incident-triage/evals/cases.ts` records 4211 approved, denied and left to time out on the testkit, with model calls and tools that take time. `npm run example:record` writes them to `recordings/`, and `test/incident/recordings.test.ts` checks the committed files are current and replay to a match. T5 adds their scorers. `incidentAgents` takes a `deadlineMs`, which `ignore-deadline`'s hunt uses.
- **Pacing:** each answer waits the recorded time from the run's event before it, and recorded failed attempts aren't replayed, since the plan's faults take their place. Tools act at once and hold their result for the call's recorded time.
- **Expected endings** are a cut-off call to a tool that isn't idempotent, by a kill or a hang (both end in an interrupted result, per 0003), and a step whose attempts ran out.
- **What the rehearsal found:** `startRun` spawned the root run with Troupe's default supervision, so one failed journal write stopped it for good. It now restarts with the backoff sub-runs have, tested in `test/start-run.test.ts`. The approvals driver's own journal reads also needed retrying.
- **Planted bugs** are hunted with every other invariant in `ignore`, since `key-per-attempt` changes the page's result and would otherwise be "found" by `endsAsRecorded` first. Each is found at seed 1 to 142, and shrunk to one or three faults.
- **Seeds in CI (open question 8):** 200 per case and 500 per bug run in `npm test` and take seconds, so they stay there. `npm run rehearse` runs more.
- **Open question 9:** a crash after the effect of a tool that isn't idempotent is reported to the model, so the recording no longer follows. That's why `toolCrash` lands on idempotent tools only by default, and the question stays open.

### T5. The eval harness, and the example's evals

Write [0018](decisions/0018-evals-score-with-code-and-compare-paired.md), Proposed.

- `evaluate`, `compare` and `report` in `/evals`
- `examples/incident-triage/evals/`: cases for the incident approved, denied, and timing out, their scorers and recordings, and `npm run example:eval`, checked in CI like `example:check`

**Done when** tests cover:

- [x] Replay mode scores each case from its recording with no model calls, and a diverged case is reported with its step and reason, not scored as a miss
- [x] Live mode, on a scripted model, records each case, and the new recording replays to a match
- [x] A live eval killed part way resumes on SQLite with no case's model calls repeated
- [x] A case that throws is recorded with its error, the rest still run, and an error that would hit every case stops the eval after the cases in flight
- [x] `compare` gives the same intervals on every run of it, lists a case that went from pass to fail as a regression, and a difference whose interval spans zero isn't called one
- [x] `npm run example:eval` prints the demo's report, and the changed `query_metrics` and the planted bug in the demo each change it as the demo says

Notes from T5:

- [0018](decisions/0018-evals-score-with-code-and-compare-paired.md) is Proposed, with T5's evidence, and cited in the write-up's "Watching a run" beside 0015 to 0017 until T6 moves them.
- **`evaluate`, `compare` and `report` are in `/evals`**, with their types. `compare` is in `src/evals/paired.ts`, since `compare.ts` already held replay's divergence checks. `src/version.ts` holds Steadfast's version for the results, and `test/version.test.ts` holds it to `package.json`'s, so T7's bump changes both.
- **`AgentEnv.model` is a function of the agent's name**, `env.model('triage')`, since a tree can need one model per agent. Live mode's `model` is a `Model` for every agent, or `(caseName, agentName) => Model`. In replay mode it's a stand-in named as the recording's agent's model was, which refuses to be called.
- **Live mode takes `{ id, system, scheduler, model, persistence, concurrency?, stopOn? }`**, beyond the spec's sketch. Troupe's `ActorSystem` doesn't expose its scheduler, so it's passed for the agents' clock and the approvals' timers. Case `c`'s run is `<id>-<c>`, so the same id resumes.
- **`EvalCase` gains `approve(asked)`**, beyond the sketch, since a live run's approvals need someone to decide them. Undefined leaves a call to time out. On resume, a wait the journal holds is decided from the time it has left.
- **Errors that stop a live eval** are, by default, a non-retryable `ModelError` whose cause has status 401, 403 or 404, seen by wrapping each model. `stopOn` replaces the rule. Cases in flight when one is seen finish, and those after are `notRun`. A case cut off by it ended `failed`, which is final under its id, so a rerun needs a new id. 0018 notes it for T8 to weigh.
- **`rehearse` in replay mode** takes `{ seeds, faults?, maxFailures? }`, with `maxFailures` 1 by default since each failure is shrunk. The example's script plants a bug through `evaluateWith`, loaded from `dist/` by path as `npm run rehearse` does, with every invariant on: `retry-unsafe-tool` is found by `atMostOnceEffects` at seed 142, as T4's hunt found it. `ignore-deadline` needs its own case, so `example:eval` doesn't take it.
- **The example's cases** are in `examples/incident-triage/evals/eval-cases.ts`, which the demo can share: scored on `completed`, `namesCause`, `pageAsDecided` and `steps`. `incidentTools` gains `roundMetrics` for the demo's change, since the cases' `query_metrics` calls read the 5xx rate and the database's connections, which have no latencies to round. CI runs `npm run example:eval` after `example:check`.
- **The report** lists divergences as "to record again", apart from failures, since a changed agent isn't a broken one. `npm run example:eval` exits 1 on any miss.
- **Out of scope, as the spec says:** an LLM judge, and pricing. Usage is in tokens, and a case can score cost itself.
- Tests drive a live eval on the testkit with a helper that, once no timer is left, yields a turn of the event loop before giving up, since reading a finished run's journal and recording it settles there rather than on the kit's dispatcher. No time passes.

### T6. The evals page and the write-up

Accept 0015 to 0018 with their evidence.

- `demo/evals/`, the rehearsal in a worker, the plant toggle, the changed tool, and the run view on a seed's journal
- The write-up's "Evals on replay" section, and the site bar's link to `/evals/`

**Done when:**

- [x] The page rehearses incident 4211 seed after seed in Chromium, with the page responsive throughout, as milestone 3's frame budget measures it
- [x] A planted bug is found, shrunk and shown with its replay line, and the run view opens the failing seed's run at the moment it broke
- [x] The changed tool shows where the replay leaves the recording
- [x] The write-up cites 0015 to 0018, which `test/demo/records.test.ts` checks, and the page works at 375 px with nothing scrolling sideways
- [x] Playwright covers the page, and the deployed site passes the suite
- [x] Someone non-technical can say what the page shows without help (you check this)

Notes from T6 (open questions answered in planning, 2026-11-30):

- **[0015](decisions/0015-a-recording-is-a-run-trees-journals-and-its-agents.md) to [0018](decisions/0018-evals-score-with-code-and-compare-paired.md) are Accepted**, each with T6's evidence beside its task's. **[0019](decisions/0019-the-evals-page-rehearses-in-a-worker-and-opens-seeds-as-recordings.md)** is new and Accepted: the page's worker, its plants, and how a seed's run opens.
- **The page** is `demo/evals/`, a third Vite entry. `demo/src/evals/domain/` holds what it runs and shows, with no React: `rehearser.ts` (seeds, hunts, a seed opened, the changed tool), `seed-run.ts` (a seed's history as a recording for the run view), `faults.ts` and `words.ts` (faults and invariants in plain words), `plants.ts`, `messages.ts` and `page.ts` (the page's state, from the worker's messages). The worker is `demo/src/evals/worker.ts`, which reads 4211-approved's recording as JSON, and the page is `App.tsx` on `useEvals.ts`.
- **Seeds** go at twenty a second by default, or flat out, about 570 a second in headless Chromium. The strip shows the latest 24 seeds, each with its faults drawn where they happened and coloured by what they land on. The first 20 failing seeds are listed. Picking a seed runs it again and opens its own run.
- **The plants** offered are `retry-unsafe-tool` (found at seed 142), `forget-response` and `forget-approval` (each found at seed 2). `ignore-deadline` needs its own case. `key-per-attempt` makes 284 of the first 300 seeds end differently from the recording, since the tools' results carry their keys, so its strip would say only that. With a bug planted, the page hunts the first seed that breaks the bug's own invariant, and shrinks with the others ignored, as T4's hunts do. The plant names were already in the demo's bundle, since `src/run/actor.ts` checks `isPlanted`.
- **The first failing seed** is shrunk and opened on its own, so a visitor who plants a bug sees it found without knowing where to click. The run view opens the seed's own run, scrubbed to the last event it had journaled when it broke: for seed 142, event 10, the page's approval. The shrunk plan is listed beside it, with `npm run rehearse -- --plant retry-unsafe-tool --replay '<line>'`, which replays it.
- **The layout.** Wider than 60rem, the seeds sit beside one pane at a time, picked with tabs: **Run**, **Change a tool** and **What's checked**. Narrower, the seeds are a tab too. The found card sits above the strip.
- **The write-up** gains "Evals on replay" between watching a run and the providers, with the paragraph that was in "Watching a run" moved and grown, citing 0015 to 0019 and Troupe's 0040, 0044 and 0049. The summary says it in plain words and links the page. "What's next" swaps evals for log-triage. The site bar links all three pages.
- **The build** names a `run-view` chunk the demo and the evals page share: the package, the run view, the incident and the demo's stylesheet. The write-up still loads only its own chunk and the site's. The worker is 248 KB, and the page's own chunk 17 KB.
- **Tests:** `test/demo/evals-rehearser.test.ts`, `evals-seed-run.test.ts` and `evals-page.test.ts`, and `e2e/evals.spec.ts`, `e2e/evals-phone.spec.ts`, a second test in `e2e/frames.spec.ts`, and `/evals/` in `e2e/site.spec.ts`. Seeds on the main thread as well fail the frame test with 11 long frames, and breaking the break point's time or turning shrinking off fails the unit tests.
- **Deployed, 2026-11-30,** with `npm run deploy`. `/evals/` serves `no-cache`, and all 29 Playwright tests pass with `E2E_BASE_URL=https://steadfast.kylewillett.com/`. On the first run against it, `/how-it-works/`'s PostHog check failed once under load. It passed on its own and in the next full run.
- **What happened, in order (2026-11-30, after T6).** A first look at seed 142's run found no second `page_oncall` in it, which is right: the journal holds what the run learned, and the first page's result was never written down, since the kill came first. The second page was visible only in the history's notes, which the invariants read. The Run tab now opens with a list of what happened in the run that broke: each event written down, each model call and each tool doing its work, and the process killed, shut down or started again. The run's own happening at the violation's time is marked as where it broke: seed 142's second page, `forget-response`'s second call for step 4, and `forget-approval`'s result with no decision. A written event scrubs the run view to it. `demo/src/evals/domain/happenings.ts` builds it in the worker, tested in `test/demo/evals-happenings.test.ts` and `e2e/evals.spec.ts`. Leaving out the tools' effects, or marking the last happening before the violation instead of the one at it, fails the unit tests.
- **The last box**, someone non-technical saying what the page shows without help, was checked by you on 2026-11-30, on the live page with the timeline.

### T7. 0.2.0

- `/evals` in the export lists, the changelog, and `check:package`
- The README's "Evals on replay" section, with a quick start that the smoke test runs

**Done when:**

- [x] `test/package.test.ts` lists `/evals`'s exports, and checks that the main entry and `/testkit` load no Rehearsal
- [x] `check:package` and the smoke test pass from a tarball on Node 22, 24 and 26, with the new quick start
- [x] CI passes on the lowest Troupe in the peer range and on the locked one
- [x] After your approval in chat, `v0.2.0` is tagged and published with provenance, and the quick start works from npm

Notes from T7 (open questions answered in planning, 2026-11-30):

- **The API review removed nothing from `/evals`.** Its 11 values and 34 types stay as T2 to T5 made them. The evals page uses `recordedAgents` and `INVARIANTS` by name, `agentHash` says whether an agent changed since a recording's run, and `STEP_FAULTS` lists the kinds `faults.steps` takes.
- **Only `/evals` loads Rehearsal.** `test/package.test.ts` resolves each entry point in its own Node process and finds nothing under Troupe's `dist/rehearsal/` for the main entry, `/testkit` or the adapters, and something for `/evals`, so the check looks where Rehearsal really is.
- **The README's "Evals on replay"** sits after "Testing agents". Its quick start records the first quick start's run on its scripted model, replays and rehearses it on 100 seeds, then changes what `read_log` returns and replays again. It runs as it is, in about 0.2 s, and the section cites 0015 to 0018 and links the evals page. The status line says 0.2.0 and milestones 3 and 4.
- **The smoke test runs both quick starts.** The evals reports carry Steadfast's version, so rather than the whole output, `smoke.sh` checks for three whole lines: the matched case's row with `100 seeds, 0 failures`, the miss at step 2, and `1 to record again, 0 failures`.
- **0.2.0's changelog** lists `/evals`, the journals' optional `agentHash` and `failedAt`, `ModelCallOptions`'s `runId` and `step`, `startRun`'s fix, and the peer range's rise to `^1.2.0`, which is the one breaking change.
- **The lowest Troupe in the range is the locked one,** 1.2.0, so CI's `troupe-lowest` job runs on the same Troupe as `check` until a newer 1.x is locked. The job stays, so the floor is tested when they differ.
- **The demo site** isn't redeployed: nothing it serves changed.
- **Released, 2026-11-30.** After your approval in chat, `v0.2.0` was tagged on `4f596bb`, whose CI passed every job. `release.yml` ran all of CI again and published with a signed provenance statement, and npm shows 0.2.0 as `latest` with SLSA provenance. `npm run smoke -- 0.2.0` passed both quick starts from npm on Node 22, 24 and 26.

### T8. log-triage on Steadfast

In log-triage's repo, as its own commits, on 0.2.0 from npm.

- Its agent on Steadfast, its recordings, and `--replay` and `--rehearse` on its eval

**Done when:**

- [x] log-triage's agent runs on Steadfast with its own tests passing, and no call to the SDK but the adapter's
- [x] Its 48 test incidents are recorded on Haiku 5.5 (by you, with your key), and replay to a match
- [x] A live run on Steadfast scores within the spread log-triage measured between identical runs of its own loop
- [x] `--rehearse` runs all 48 under 200 seeds each with no failures, and log-triage's README says how

Notes from T8 (open questions answered in planning, 2026-12-01):

- **The port found two gaps in 0.2.0, fixed in 0.3.0 before anything was recorded.** Every tool output went to the model as JSON, so log-triage's log excerpts would have read as one escaped string, and the Anthropic adapter had no prompt caching, and folded cache reads and writes into `inputTokens`, so log-triage couldn't price a run. Both change what log-triage measures, which the port must not. 0.3.0 sends a string output as its text on both adapters, adds `anthropicModel`'s `cache` option, and adds `Usage`'s optional `cacheReadTokens` and `cacheWriteTokens`. The journal doesn't change, so 0.2.0's recordings still replay. log-triage depends on 0.3.0, not 0.2.0 as the task first said. 0.3.0 was tagged on `64be8c5` after your approval in chat, and published with provenance on 2026-12-01.
- **The port is log-triage's `5a5b374`**: its agent on Steadfast, a recording per incident on every live eval, `--replay` and `--rehearse`. Offline, its 48 v2 test incidents, scripted from Haiku's earlier tool calls, replayed to a match and held on 200 seeds each, in 28 s. The live recording on Haiku is yours to run.
- **Two more differences are accepted, not fixed,** and the live run measures whether they matter. They're open questions 10 and 11. `submit_triage` can't finish a run, so its result asks the model to end its turn, which costs one short, cached step. And a run ends on a text reply with no nudge, and on a budget with no last turn to submit in, and there's no `maxToolCalls`. In log-triage's 384 investigations on v2, no budget ever bound.
- **Recorded, 2026-12-01.** You ran Haiku 5.5 at low effort on the v2 test set on Steadfast, log-triage's `456fdc3`. It cost $0.22, and all 48 submitted. Against the mean of the three runs on log-triage's own loop: top-1 95.8% (−0.7 points, allowed 8.3), evidence precision 87.0% (+3.3, allowed 3.4), evidence recall 83.2% (−2.1, allowed 5.5). All three are within the spread. Precision is near its edge, and the paired bootstrap against the third run calls its gain real, +4.6 points [+0.4, +9.0]. In Phase 7 that same bootstrap called two identical runs different, so log-triage reads it as noise.
- **What the port costs.** A run costs 18% more per incident, $0.0047 against $0.0039 (paired, +$0.0006 to +$0.0009), and takes 1.7 to 3.3 s longer. Every incident took exactly one turn after its triage was accepted, and those 48 closing turns cost 12% of the run, since each one re-reads the cached transcript. A tool that finishes a run (open question 10) would remove them. Nothing else moved: tool calls per incident were 8.4, against 8.1 to 8.5, and no budget bound.
- **Replay and rehearsal.** All 48 recordings (2.6 MB, committed) replay to a match with no model calls, in 3 s, each scoring as its live run did. Rehearsed under 200 seeds each, all 9,600 runs held, in 46 s. The report's three misses are Haiku's own wrong answers. log-triage's README has "On Steadfast (Phase 8)", with how to run both, the measurements, and what moving changed.
- **The write-up** gains a paragraph on log-triage in "Evals on replay". "What's next" drops the move, keeps many runs across nodes, and adds the tool that could finish a run. Deployed on 2026-12-01 with `npm run deploy`, after your go-ahead in chat. All 29 Playwright tests pass with `E2E_BASE_URL=https://steadfast.kylewillett.com/`.
- **The set is v2's test set,** on Haiku 5.5 at low effort with prompt v3. The spread it's held to is that of the three identical runs of log-triage's own loop on 2026-11-15: a live run on Steadfast is within it when its top-1, evidence precision and evidence recall each differ from the three runs' mean by no more than the largest difference between two of them, 8.3, 3.4 and 5.5 points. Cost and latency are reported beside them.

## Definition of done

- [x] T1 to T8 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `coverage` and `build` all pass, locally and in CI, and so do the Playwright job, `check:package` and `example:eval`.
- [x] Line coverage is at least 90% for `src/`.
- [x] There are no runtime dependencies besides the Troupe peer, and both adapters' SDKs are optional peers.
- [x] `src/` builds with no Node types and imports no Node built-ins, `/evals` included.
- [x] No test calls a real model. Every recording of a real model was made by you.
- [x] `@kylewillett/steadfast` 0.2.0 is on npm with provenance, and `/evals/` is live.
- [x] Records 0015 to 0018 are Accepted, each with its evidence.

## Decision records

This milestone adds these, as Proposed, and accepts them once their tests pass. Read [0001](decisions/0001-a-run-is-a-persistent-actor.md), [0003](decisions/0003-unfinished-steps-retry-only-when-safe.md), [0010](decisions/0010-adapters-apply-their-providers-resend-rules.md) and [0012](decisions/0012-the-run-view-reads-progress-and-journals.md) first, and Troupe's 0033, 0034, 0039, 0040 and 0044, since these build on them.

| # | Decision | Task |
| --- | --- | --- |
| 0015 | A recording is a run tree's journals and the agents they ran with, checked by a hash journaled in `runStarted` | T2, Accepted in T6 |
| 0016 | Replay answers from the recording until a request departs from it, says where and why, and never guesses what a model would say | T3, Accepted in T6 |
| 0017 | Faults on models and tools are drawn, shrunk and replayed by Rehearsal with its own, and invariants for agent runs read only the history | T4, Accepted in T6 |
| 0018 | Evals score with code, compare results as paired differences, and call a real model only when a person runs them | T5, Accepted in T6 |

If the design changes during implementation, update the record in the same commit.

## Open questions

1. **How Steadfast's faults reach Rehearsal.** Options:
   - (a) Troupe adds faults and history entries of a scenario's own, as "What Troupe needs" says. Failures shrink to Steadfast's faults and replay from one line, and anyone rehearsing actors that call the outside world can use it. It waits on a Troupe minor, after or beside Troupe's milestone 6.
   - (b) No change to Troupe: Steadfast draws its faults from each node's random. Runs replay exactly from the seed, but shrinking removes only Rehearsal's faults, so a failure caused by a rate limit is reported with every rate limit the seed drew, and the invariants can't see model calls or tool effects.
   - (c) A harness of Steadfast's own on the testkit, with its own plans, shrinking and replay lines. Nothing waits on Troupe, but it copies Rehearsal's kills, disks and shrinking, which AGENTS.md rules out.

   Recommendation: (a). It's the same kind of gap milestone 3's T1 closed, and T4 can start on (a)'s subset, Rehearsal's own faults and journal-only invariants, while it's built.

   *Answer (spec review, 2026-11-29): (a). Troupe adds faults and history entries of a scenario's own. T4 starts on Rehearsal's own faults and journal-only invariants while it's built.*

2. **What replay assumes by default.** A changed system prompt or tool description means the model was asked something it never saw. Options: stop there by default, with `assume` to carry on, as above; or carry on by default and only warn. Recommendation: stop by default. "Replayed to the end" should never mean "replayed a request the model wasn't asked" unless someone said so, and the report says which assumptions a result made.

   *Answer (spec review, 2026-11-29): stop by default, with `assume` to carry on, and the report says which assumptions a result made.*

3. **How the evals tie in with log-triage.** The roadmap says the harness "ties in with the log-triage project's harness". Options:
   - (a) log-triage moves onto Steadfast from npm, in its own repo, as T8 says. Steadfast gets its first user outside its own examples, and log-triage gains durability, recordings and fault injection. It costs a port of log-triage's loop, and a dependency on 0.2.0.
   - (b) Steadfast copies log-triage's agent and incidents into `examples/`, so it's all in one repo. Nothing waits on a release, but log-triage's 48 incidents and generator come too, and log-triage itself doesn't change.
   - (c) Only the shapes are shared: Steadfast's results and comparisons follow log-triage's, and log-triage adopts them later, or never.

   Recommendation: (a). It's the stronger portfolio story, "Troupe's first user is Steadfast, and Steadfast's is log-triage", and it tests the npm package the way a user would.

   *Answer (spec review, 2026-11-29): (a). log-triage moves onto Steadfast from npm, in its own repo, after 0.2.0.*

4. **The agent's fingerprint** (milestone 3's open question 3). Options: a hash in `runStarted`, with the full specs in the recording, as above; the full system prompt and tool specs in `runStarted`; or nothing, with recordings taking the agent as it is when recorded. Recommendation: the hash. It's a few bytes per run, lets the run view say "changed since this run" for any journal, and keeps recordings honest, while the full specs, which can be long, live only in recordings.

   *Answer (spec review, 2026-11-29): a hash in `runStarted`, with the full specs only in recordings.*

5. **Proving OpenAI takes its encrypted reasoning items back** (milestone 2's T-notes and [0011](decisions/0011-the-second-adapter-is-openai-responses.md)). A recording of a real OpenAI run, with reasoning and `store: false`, would prove it. Options: you record one with `npm run example -- --model openai --record`, if you have a key, and 0011 gains it as evidence; or it stays unproven. Recommendation: record one if you have a key. It costs cents, and nothing else in this milestone needs OpenAI.

   *Answer (spec review, 2026-11-29): it stays unproven for now, since there's no OpenAI key. No task in this milestone needs one. If a key turns up, one recording with `--model openai --record` is all 0011 needs as evidence.*

6. **The evals page.** Options: `/evals/` on the site, as above; or the terminal only, with `example:eval` and the README. Recommendation: the page. The roadmap says each milestone ends in something a reviewer can run and see, and a reviewer won't clone the repo, while Troupe's `/rehearsal/` shows the page is a worker and a few panels on what's built.

   *Answer (spec review, 2026-11-29): the evals page, `/evals/`, on the site.*

7. **The version.** Recommendation: 0.2.0. `/evals` is new, and the new journal fields are optional, so nothing breaks, but under 0.x a new entry point is a minor, and log-triage needs a release to depend on.

   *Answer (spec review, 2026-11-29): 0.2.0.*

8. **Seeds in CI.** 200 per case and 500 per plant is about 3,000 runs, each well under a second, so it could add minutes to CI. Options: those numbers in CI; or the cases in CI and the plants on demand. Recommendation: those numbers, if T4 measures them adding under two minutes, and otherwise the plants move to `npm run rehearse` and a workflow run on demand, as Troupe's mutation testing is.

   *Answer (spec review, 2026-11-29): 200 seeds per case and 500 per plant in CI, if T4 measures them adding under two minutes. Otherwise the plants move to `npm run rehearse` and a workflow run on demand.*

9. **Carried from milestones 1 and 2.** Retrying a tool's failure vs reporting it (milestone 1's open question 7), and milestone 2's 3, 5, 6, 8 and 9, are still open. Two touch this milestone: a tool crash after its effect, which T4 injects, is where retry-vs-report bites, and context management (6) is now measurable. Neither blocks it. T4 and T5 note what they show, for whichever milestone takes them.

10. **A tool that finishes a run** (from T8). log-triage's `submit_triage` ends its investigation, as many agents' last tool does, and on Steadfast its result can only ask the model to stop, which costs a step. Options: a tool option, such as `finishes: true`, whose successful result finishes the run `completed` with its output; or leave it to the model. Unanswered: T8's live run says what it costs.
11. **Nudges and a last turn** (from T8). log-triage's loop asked a model that answered in text to carry on, twice at most, and when a budget was nearly spent gave it one last turn to submit, with a tool-call budget too. Steadfast ends a run on a text reply, and on a budget without a last turn. Options: budgets that warn the model before they end the run, and a way for an agent to say a text reply isn't an answer; or neither, since no budget bound in 384 of log-triage's runs. Unassigned.
12. **Scripted call ids collide across steps** (from T8). `callTool`'s default id is `<name>_1`, so a scripted run that calls one tool in two steps has two calls with one id. The README says a call id is unique within its run, and the rehearsal's invariants rely on it: such a recording fails `stableIdempotencyKeys` at seed 1, with no faults. Real providers' ids are unique, so recordings of real runs aren't affected. Options: default ids unique per run, such as `<name>_<step>_<n>`, or invariants that key a call by its step too. Unassigned. log-triage's tests give scripted calls their own ids.
