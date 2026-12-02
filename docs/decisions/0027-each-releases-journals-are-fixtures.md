# 0027. From 1.0.0, each release's journals are fixtures, and every later 1.x folds and resumes them

- **Status:** Accepted
- **Date:** 2026-12-02
- **Milestone:** 6

## Context

A run's journal outlives the version that wrote it. A deploy of a new version recovers every unfinished run from journals the old one wrote, and `readRun`, recordings and the run view read finished ones for as long as they're kept. Since milestone 1, each event type has gained fields, each one optional and documented as "Missing in a journal from before milestone N". But no test read a journal that another version had actually written. So a change to the fold, or to how a run resumes, could break every journal already on disk and pass every test. Troupe's actors are the same in this respect, and Troupe holds its own journals to fixtures for the same reason.

The spec's open question 1 settled what's promised: journals from 1.0.0 on. 0.x journals are read as well as they happen to be. A journal from a newer version than the reader is refused, rather than read with the events it doesn't know skipped, since skipping them would resume a run in the wrong place.

## Decision

- **A script records a release's journals.** `scripts/record-journals.ts` runs the runs in `scripts/journal-runs.ts` on Troupe's testkit, with the in-memory journal on virtual time. It runs them against a build of Steadfast: `dist/`, or a version installed from npm in a clean temp folder, with the Troupe its peer range picks. Each run's fixture is one JSON file in `test/fixtures/journals/<version>/`. It holds:
  - every stream's events, with their sequence numbers, tags, Troupe event versions and timestamps
  - any snapshots
  - the versions of Steadfast and Troupe that recorded it
  - the state that version's `readRun` printed for each stream

  Run on virtual time, a recording is the same every time it's made. The script refuses to write over a release's folder. It never runs in CI.
- **The runs.** There are twelve, each named for what its journal holds:
  - `finished`
  - `mid-model`
  - `mid-tool`, idempotent, and `mid-tool-not-idempotent`
  - `tree`, a delegation to a sub-agent, and `tree-mid-sub-run`
  - `approval-pending` and `approval-decided`
  - `cancelled`
  - `budget`, a token limit passed
  - `failed-attempts`, a failed attempt at both a model call and a tool call
  - `snapshot`: ten steps of ten calls, with a snapshot at event 100

  An unfinished run stops as a kill leaves it, with a model call or a tool still running and no `runFinished`. A thirteenth fixture, `snapshot-older`, is `snapshot`'s journal with a hand-made snapshot of version 1, whose state says the run finished.
- **One set of definitions.** The agents, their tools and the runs' names are in `scripts/journal-runs.ts`. The script and the test pass in the build's modules, so `dist/`, an npm version and `src/` all run the same definitions. A run's id is its name. So the agents' names and tools are part of what every fixture is read with, and new runs add to them rather than changing them.
- **The test.** `test/journals.test.ts` loads every folder's fixtures into a fresh journal and checks two things. First, `readRun` folds each stream to the state its version printed. Second, each unfinished run, spawned on the current build with a scripted model, does all of the following:
  - it keeps every event it had
  - its next model call starts from the transcript it had, plus the step's tool results if it was waiting on tools, and is the next step
  - a sub-run stopped mid-way resumes at its own step
  - only the tools that were safe to run again, or had never started, run: a tool that isn't idempotent is reported to the model as interrupted ([0003](0003-unfinished-steps-retry-only-when-safe.md))
  - a pending approval waits, and goes through when decided after the restart
  - it finishes
- **Snapshots of another version are skipped.** Troupe's recovery already ignores a snapshot whose version isn't the actor's. The test shows it on both fixtures. Recovery starts from `snapshot`'s snapshot when its version is the reader's, and `snapshot-older`'s is skipped and the run folds from its events. So a 1.x that changes `RunState`'s shape, and bumps the snapshot version as `actor.ts` says to, still reads an older 1.x's journal.
- **A version in `runStarted`.** A new run journals the Steadfast version that started it, `VERSION`, as an optional `version` field, and `RunState` carries it. `test/version.test.ts` holds it to `package.json`'s. Since `RunState` changed shape, the snapshot version is 5.
- **The fold refuses an event it doesn't know.** `onEvent`'s `switch` has a `default` that throws. The error names the event's type, the reader's version, and the version that started the run, or says the journal didn't record one. It doesn't break Troupe's rule that `onEvent` mustn't throw for an event it has accepted, since this version never accepted it. `readRun` rejects with the error and `foldRun` throws it. A run's recovery fails with it, so the run is restarted with backoff, failing each time, and never resumes in the wrong place. It's a plain `Error`. The wording of errors isn't promised, and an error class can be added in a minor version if a caller needs to tell this one apart.
- **Before 1.0.0** the fixtures are `unreleased/`, recorded from `dist/`, which proves the script and the test. They're recorded again whenever what a run journals changes. T8 replaces the folder with `1.0.0/`, recorded from npm. From then on, each release adds its own folder as part of its release task, and a folder is never changed, which AGENTS.md says.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Promise 0.x journals too (open question 1's (a)) | Answered in spec review: 0.x isn't promised. In fact, 0.4.0's journals fold and resume on this build (see Evidence), but no fixture holds them to it. |
| Skip an event the reader doesn't know (open question 1's (c)) | The fold would resume the run at the wrong step, and a durable runtime mustn't do that. A rollback with newer runs in flight should fail loudly. |
| Name only the reader's version in the error, leaving `RunState` alone | Recovery can't see the journal except through the state, so it couldn't name the version that wrote it, which the spec asks for. One optional field and a snapshot bump cost less than an error that leaves out half the story. |
| Hand-written fixtures | They'd hold what someone thought a version wrote, not what it did. Recorded from npm, a release's folder is that release's journals. |
| The agents defined twice, once in the script and once in the test | The two could drift, and a fixture would then be read by agents that differ from the ones that wrote it. One module, given the build's modules, can't drift. |

## Evidence

- **The script records every run, from `dist/` and from npm.** `npm run journals:record` wrote thirteen fixtures to `test/fixtures/journals/unreleased/`. A second run wrote byte-identical files. `node scripts/record-journals.ts 0.4.0 --out <scratch>` installed 0.4.0 and Troupe 1.4.0 from npm in a temp folder and recorded the same thirteen runs. Those journals have no `version` in `runStarted`, as 0.4.0 doesn't write one.
- **Every fixture folds and every unfinished run resumes.** `test/journals.test.ts` runs 57 tests on `unreleased/`. With 0.4.0's folder copied in beside it, all of its fixtures folded to the states 0.4.0 printed, and all of its unfinished runs resumed and finished on this build: 109 tests, 75 run. Its `snapshot` fixture's version-4 snapshot was skipped. The folder wasn't committed, since 0.x isn't promised.
- **The tests fail when what they check breaks.** Each of these, made temporarily, failed a test:
  - dropping `onEvent`'s `default` failed the three unknown-event tests and the recovery test
  - running a tool that isn't idempotent again on resume failed `mid-tool-not-idempotent`'s resume
  - setting the run's snapshot version to 1, so recovery used `snapshot-older`'s bad snapshot, failed its resume
  - dropping `runStarted`'s limits from the fold failed the fold of `budget`, `tree` and `tree-mid-sub-run`
  - leaving `version` out of `runStarted` failed `test/version.test.ts`
- **A newer journal is refused.** A journal whose `runStarted` says 1.1.0, followed by an event of type `contextCompacted`, makes `readRun` reject and `foldRun` throw, naming 1.1.0 and this version. Its run fails recovery, journals nothing more and never calls the model.

## Consequences

- A change to the fold or to recovery that reads an older journal differently fails CI, against the journals a release actually wrote.
- `runStarted` and `RunState` gain an optional `version`. Snapshots of version 4 are skipped once, and those runs fold from their events.
- The example's recordings were recorded again, since their `runStarted`s now carry the version. They replay as before. A release that changes `VERSION` records them again too, and `test/incident/recordings.test.ts` says so.
- A rollback to an older 1.x, with runs in flight that a newer one started, fails those runs' recovery loudly until the newer version is back. The 1.0 promise, 0028, says a journal from a newer version isn't promised.
- Each release's task grows a step: run `npm run journals:record -- <version>` once it's on npm, and commit the folder.
