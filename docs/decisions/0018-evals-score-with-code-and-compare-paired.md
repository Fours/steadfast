# 0018. Evals score with code, compare results as paired differences, and call a real model only when a person runs them

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 4

## Context

A recording replays a run with no model ([0016](0016-replay-answers-from-the-recording-until-a-request-departs.md)) and rehearses it under faults ([0017](0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md)). An eval needs those things for a set of cases, and has to answer three questions: did each case do what it should, did a change make things better or worse, and which cases need recording again? log-triage (`../log-triage/src/eval/`) already answers the first two for one agent, with scores in code and paired bootstrap comparisons. Steadfast needs the same for any agent, offline in tests and live when a person asks. A live eval also has to survive being killed without paying for a case twice, which is Steadfast's own claim.

## Decision

**`evaluate(cases, options)`**, `compare(before, after)` and `report(results)` are in `/evals`. They're runtime-agnostic and write nothing: results are one JSON value, for the caller to keep.

- **A case** is a name, an `agents(env)` factory, an input, an optional recording, a `score(report, timeline)` function, and an optional `approve(asked)` for live runs. The factory is given `{ model(agentName), persistence, clock }`, so the same case builds its agents for a replay, a rehearsal, the testkit, or SQLite with a real model. `model` takes the agent's name because a tree can need one model per agent, as the example's scripted ones do.
- **Scores are code.** Each is a number or a boolean, by name, and a boolean is a pass or a fail. Steadfast ships no LLM judge, so two results differ only because the agent did. A score that isn't a finite number or a boolean is recorded as the case's error.
- **Replay mode** (`mode: 'replay'`) replays each case's recording against its agents as they are now. A matched case is scored. A case that leaves its recording is reported with its run, step, `via` and `Divergence`, and isn't scored, since a score of a run that didn't happen would be a guess. The report says it needs recording again. With `rehearse: { seeds, faults?, maxFailures? }`, each matched case is rehearsed with `rehearseRun`, and each failure carries its invariant, shrunk plan and replay line. `maxFailures` defaults to 1, since each failure is shrunk.
- **Live mode** (`mode: 'live'`) runs each case as a run tree of its own, `<id>-<case name>`, on the system, scheduler, model and persistence it's given, up to `concurrency` at once. The scheduler is passed because Troupe's `ActorSystem` doesn't expose its own. It's the agents' clock and the timer approvals are decided on. Running again with the same `id` and persistence resumes: a finished case reports again from its journal with no model call, and one cut off carries on from its last event. A waiting approval found on resume is decided from the time it has left. Every finished case comes back with a new recording, made with `record`. That's the loop: a prompt change leaves every recording at step 1, a live run scores the new prompt and records what it did, `compare` says whether it's better, and the new recordings go in a commit of their own.
- **A case never stops the rest.** One whose factory, run, recording or scorer throws is recorded with its error. An error that would hit every case stops the eval from taking new cases, and the cases in flight finish, as log-triage's do. By default that's a non-retryable `ModelError` whose cause has status 401, 403 or 404 (a refused key, a key with no access, a model that isn't there), which the harness sees by wrapping each model. `stopOn(error)` replaces the rule. Cases that didn't start are `notRun`.
- **`compare` is paired,** case by case, by name, over the cases both results scored. Each metric shared with the same type gets its mean before and after, and a mean difference with a 95% percentile-bootstrap interval of 4,000 resamples, as log-triage takes. A boolean counts as 1 or 0. The resamples are drawn from mulberry32 seeded by the metric's name, so a comparison is the same on every run and on every machine. A difference is `significant` only when its interval leaves out zero. A case that passed a boolean score before and fails it now is a regression, named with its metric. Cases scored in only one result are listed as unpaired.
- **`report`** renders Markdown: the misses first (divergences, errors, rehearsal failures with their shrunk plans and replay lines, failed booleans, cases not run), then a score table, then a last line that counts failures, `0 failures` when there are none. Divergences are counted apart, "3 to record again", since a changed agent isn't a broken one.
- **Results carry their config:** Steadfast's version (`src/version.ts`, which a test holds to `package.json`'s), the mode, the eval's id, the assumptions and seeds. Each case carries each agent's hash now and as recorded.
- **The model is called only when a person runs a live eval.** Replay mode builds the agents on stand-in models named as the recording's were, which refuse to be called. Tests use scripted models, and CI never holds a key.

## Alternatives considered

| Option | Why not |
| --- | --- |
| An LLM judge for open-ended answers | Two results could differ because the judge did. A judge can be a scorer someone writes, but scores Steadfast ships are code |
| Score a diverged case as a miss | It reports a run that never happened as a failure, and makes a changed tool look like a worse agent. It's a recording to remake |
| Compare two results' intervals side by side | With a few dozen cases the intervals overlap for any real change. Paired differences are far tighter, as log-triage measured |
| Seed the bootstrap from the system's random | A comparison would change each time it's printed. src/ never reads it anyway |
| Live runs on an in-memory journal, written out at the end | A killed eval loses every case in flight, and pays for them again. A run tree per case on the given persistence resumes |
| A run id from the clock, so every live eval is new | A killed eval couldn't resume. The caller picks a new id for a new eval |
| Retry a case that failed on a stopping error when the eval resumes | Its run finished `failed`, and a finished run is final ([0001](0001-a-run-is-a-persistent-actor.md)). Those cases run again under a new id |
| Rehearse with planted bugs' hunts ignoring other invariants, as T4's do | The eval reports what a person would see. `retry-unsafe-tool` is found by `atMostOnceEffects` with every invariant on |

## Evidence

Proved in milestone 4's T5, and accepted in T6.

**T5 (2026-11-29),** Apple M5 Pro, darwin 25.4.0, Node 26.12.1, Troupe 1.2.0:

- `test/evals/evaluate.test.ts`:
  - Replay mode scores the example's three cases from their recordings, with every agent's model counted and none called. With `query_metrics` rounding its values, each case is `diverged` at step 2 with `toolResult` on `query_metrics`, unscored, and the report ends "3 to record again, 0 failures".
  - Live mode on scripted models runs the three cases three at a time. Each is scored, records anew, and the new recording replays to a match against the example's agents. Each of the 24 model calls is made once.
  - On SQLite, an eval is killed after case 2's page is asked for, before anyone decides it. The eval resumes on the same file in a new testkit. Case 1 makes no call, case 2 makes only its step-5 call, after the decision the journal held is made on resume, and no run's step is called twice. All three cases finish and pass.
  - A case whose factory throws, and one whose scorer throws, are recorded with their errors while the others finish. A 401 with `concurrency: 2` stops the eval: the case in flight finishes, and the third isn't run. A 400 on one case doesn't stop it. A `stopOn` of the caller's own is followed.
- `test/evals/paired.test.ts`: `compare` gives identical results on repeated runs, names a pass-to-fail case as a regression, doesn't call a difference that's half up and half down significant, and does call a consistent one. Cases pair by name, and unscored ones are listed apart.
- `test/incident/evals.test.ts` and `npm run example:eval`: the three cases replay to a match and hold on 200 seeds each, 600 in about 2 s, and the report ends "0 failures". `--change round-metrics` gives three divergences at step 2. `--plant retry-unsafe-tool` fails seed 142 on `atMostOnceEffects`, shrunk from 10 faults to one kill while the page is going out, with its replay line.
- Breaking each of these fails a test: a live run id that isn't stable across runs (resume, and new recordings replaying), a bootstrap seed that changes per call, the regression rule, the significance rule, the stop on an error every case hits, and scoring a diverged case.

**T6 (2026-11-30):**

- Accepted on T5's evidence. `npm run example:eval` runs in CI on every push, offline, and the evals page shows its offline half, replay and rehearsal, with no model.

## Consequences

- An agent with recordings gets offline regression tests for free, and fault injection on the same cases with one option.
- A change that alters a tool's output, a schema or a prompt shows up as cases to record again, not as worse scores. Recording again costs a live run, by a person, on purpose.
- Results hold new recordings in full, so a live eval's results file is as big as its recordings. A caller that keeps many can strip them.
- Cases cut off by a stopping error are final under their eval's id. Fixing the key and resuming won't retry them, so a rerun needs a new id. log-triage's port (T8) shows whether that's worth changing.
- There's no pricing. Usage is in tokens, and a caller who knows the prices can score cost as a number.
