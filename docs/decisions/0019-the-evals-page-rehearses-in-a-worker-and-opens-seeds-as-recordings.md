# 0019. The evals page rehearses in a worker, plants its bugs from source, and opens a seed's runs as a recording

- **Status:** Accepted
- **Date:** 2026-11-30
- **Milestone:** 4

## Context

The site's third page, `/evals/`, rehearses incident 4211's recording seed after seed in the visitor's browser. It lets them plant a bug and watch it found and shrunk, opens a failing seed's run in milestone 3's run view at the moment it broke, and replays the recording against a changed tool. Troupe's `/rehearsal/` page does the first part for festival night ([Troupe's 0044](https://github.com/Fours/troupe/blob/main/docs/decisions/0044-rehearsal-page-runs-in-a-worker-and-draws-recorded-runs.md)). It runs its seeds in a worker for the frame budget, and draws its planted bugs' runs from histories recorded at build time, so the page doesn't ship them. Three things were open here: where the seeds run, whether the page may carry the planted bugs the spec's toggle needs, and how the run view opens a run that only exists in a seed's history.

## Decision

- **Seeds run in a dedicated module worker** (`demo/src/evals/worker.ts`), on the real code and Rehearsal, as Troupe's page does. The worker does one thing at a time, and the page's requests come before the next seed: shrink a seed, run a seed again for the run view, or replay against the changed tool. Seeds go at twenty a second by default, so a person can follow the strip, or flat out. Results are posted at most every 100 ms. The page only draws them, and its own chunk loads neither Rehearsal nor the worker's code.
- **The page plants bugs from source.** `demo/src/evals/domain/plants.ts` offers three of `src/internal/plants.ts`'s bugs, and the worker passes one to `rehearseRunWith`, by path. The package exports neither, so nobody can plant a bug through it. The plant names were already in the demo's bundle before this, since the run's own code checks `isPlanted`. Two plants are left out. `ignore-deadline` needs a case with a deadline that fires. `key-per-attempt` changes how nearly every seed's run ends, 284 of the first 300, so its strip would say only that.
- **A seed's runs open as a recording.** `demo/src/evals/domain/seed-run.ts` rebuilds the seed's run tree from the journal at the end of its history, with each event's timestamp taken from when the database applied it, and the recorded agents' specs. The run view's store reads it through `recordedAgents` and `foldRecording`, as it reads any recording (0015). The moment a run broke is the last event its journal held at the violation's time, in the run the violation names, or else the root.
- **The run view opens the seed's own run**, all its faults included, not the shrunk plan's. The shrunk plan is shown beside it as words, with the replay line.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Seeds on the main thread | Breaks the frame budget: with the rehearsal on the main thread as well, the frame test below fails with 11 long frames |
| Failing runs recorded at build time, as Troupe's page draws them | The spec asks a visitor to plant the bug and watch it found. A recorded run would show the result but not the hunt, and the page already ships the code that has the bugs |
| A `historyRecording` export in `/evals` | New public API for one page. `seed-run.ts` is about 90 lines of demo code over public types. If a user needs it, it can be added then |
| Opening the shrunk plan's run | Easier to follow, but it isn't the run the strip showed failing. The shrunk plan is listed beside it, and its line replays it |
| A toggle for one bug only | `forget-response` and `forget-approval` are found at seed 2 and shrink to one fault, so three bugs cost the page nothing and show different invariants |

## Evidence

**T6 (2026-11-30),** Apple M5 Pro, darwin 25.4.0, Node 26.12.1, Chromium from Playwright 1.65, Troupe 1.2.0:

- **The frame budget.** `e2e/frames.spec.ts` plants `retry-unsafe-tool` with seeds flat out, waits for seed 142's run to open, and scrolls the page down and back while seeds go on, and no animation frame takes 50 ms or more. With a second rehearsal running seeds on the page's main thread, the same test fails with 11 long frames.
- **Speed.** About 570 seeds a second flat out, headless. Seed 142 is found within a second of planting the bug.
- **The bundle.** The worker is 248 KB, and the page's own chunk is 17 KB, with no Rehearsal in it.
- **The hunt.** `test/demo/evals-rehearser.test.ts`: 20 clean seeds hold. `retry-unsafe-tool` breaks seed 142, which shrinks to one kill, and its line replays in Node to the same violation. Each of the three plants is found by its own invariant within 500 seeds and shrinks. Seed 142's run opens at event 10, the page's approval, with the page's result not yet in and the rest of the run there to scrub. The changed tool leaves the recording at step 2. Breaking the break point's time or turning shrinking off fails these.
- **The page.** `e2e/evals.spec.ts` and `e2e/evals-phone.spec.ts` cover the same paths in Chromium, at 1440 and 375 px, with nothing scrolling sideways and nothing leaving the site.

## Consequences

- A visitor's seed count is real work on the real code, and the bug they plant is found by the same invariants `npm test` runs.
- The page follows `/evals` and the core with no work of its own, since it bundles them from `src/`. A change to the plants' names or to what an invariant reports changes the page's words, which its tests check.
- `seed-run.ts` reads the history's `journal.append` entries, which are Rehearsal's history format. A change there breaks the page's timestamps first, and `evals-seed-run.test.ts` with it.
- Milestone 5's cluster scenarios would put a run's events on several nodes. The run view would open them the same way, since a recording names runs by agent and id, never by node.
