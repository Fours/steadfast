# 0013. The demo runs the real package in the browser, on scripted models paced on virtual time, with no backend and no key

- **Status:** Accepted
- **Date:** 2026-11-28
- **Milestone:** 3

## Context

Milestone 3's demo site has to let a visitor watch an agent work, break it (rate limits, a tool outage, a killed process) and see it carry on. A real model would need a key, which a page can't keep, and it couldn't be crashed on cue or replayed. A backend would hide the point, which is that the core runs on any JavaScript runtime ([0004](0004-built-on-troupe-with-no-other-dependencies.md)). Troupe's demo faced the same choice and drives a `ManualScheduler` from the page's animation frames ([Troupe's 0022](https://github.com/Fours/troupe/blob/main/docs/decisions/0022-demo-drives-virtual-time.md)).

## Decision

The page runs `@kylewillett/steadfast` itself, built from this checkout's `src/`, on Troupe's `inMemoryPersistence`, a `ManualScheduler` and `seededRandom`. Nothing leaves the page.

- **The incident is shared.** The example's tools, script and narrator live in `examples/incident-triage/incident/`, with nothing from Node, and the example and the demo build the same two agents from it with `incidentAgents`. The tools take a `before(name, signal)` hook, which the demo uses to pace them and to take them down. The narrator tells each event two ways: in plain words for the page, and as the terse lines the example prints, which the page shows a click away.
- **Virtual time, driven by the page.** A `DrivenClock`, copied from Troupe's demo, moves the scheduler on by each animation frame's real time times the speed (paused, ¼×, 1× or 4×), one due time at a time, letting the system settle at each. The agents' clock and the journal's timestamps are a fixed start plus virtual time. Pausing pauses the system, not just the page.
- **Scripted models, answered by step and paced.** The demo's model answers each call from the incident's script by the request's step (one more than the responses in its transcript), not by how many calls it has had, so a run resumed after a kill gets the answer for the step it's on. It waits on the scheduler before its first word (3 s) and between words (450 ms), so text streams at 1×, freezes on pause, and a kill cuts it off mid-sentence. Tools take 1 to 2 s. The incident runs about a minute and a half at 1×.
- **A kill is a process switch.** Each system runs in a "process": its view of the shared storage, and its waits on the clock. "Kill the process" kills it at once, from wherever it's called: from then on its journal writes and reads fail, its waits reject, its models and tools fail before acting, and the page hears no more of its progress. The system is terminated in the clock's next turn, and a new process starts 2 s of virtual time later, on the same storage, calling `startRun` for every incident that hadn't finished. Sub-runs resume through their parents ([0006](0006-a-sub-agent-is-a-child-run-that-resumes.md)).
- **Approval cards come from the journal.** A card appears on `approvalRequested`, and again on `resumed`, from `readRun` up to its `seq`, as the example does it. Decisions are sent to the live process with `by: 'visitor'`.
- **The faults are the demo's, not the package's.** A rate limit is a `ModelError` with `retryAfterMs: 5_000`, which Troupe's `minDelayFor` turns into the step's backoff. An outage throws `RetryableToolError` from the next two read-only tool calls, so the tool child restarts with backoff. Both live outside every process, so one armed before a kill still fires after it.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A real model, with the visitor's key | A key in a page is a key leaked, and a real model can't be crashed on cue or replayed |
| A backend running the agents | Hides that the core runs in the browser (0004), and costs a server for a demo |
| Real time | Can't be paused, and the story would depend on how fast the visitor's machine is |
| The testkit's `scriptedModel`, sliced by the steps answered, as the example does | It answers by call number, so after a kill mid-call it would need to know what was journaled. Answering by step needs nothing |
| A kill that only calls `terminate()` | Between the press and the next clock turn, a timer in the dying system could still fire a model call or send a page. The switch makes the kill as sudden as SIGKILL |
| Asking Troupe to export `DrivenClock` first | It's demo code, not part of either package. Copied, with a note in milestone 3's open questions |

## Evidence

T3's tests, in `test/demo/` and `test/incident/`:

- `kill.test.ts`: a kill after every one of the incident's 20 journal writes, and one every 1.7 s of virtual time through the run (mid-sentence, inside a tool, during a backoff), each ends the tree as it would have ended with no kill, times aside, and asks the model nothing it had journaled an answer to. The one exception is a kill between the page's approval and its result: the page may or may not have gone out, so the model is told so and nothing is sent again ([0003](0003-unfinished-steps-retry-only-when-safe.md)). A kill while the approval waits brings the same card back with no new model call, and a decision sent to the new process is honoured.
- `time.test.ts`: two runs with the same seed and the same presses at the same virtual times give identical journals, timestamps included. Paused, no time passes and no text arrives; ¼× and 4× pass a quarter and four times the virtual time.
- `buttons.test.ts`: the rate limit's restart waits at least its 5 s `retry-after`, the outage restarts the tool with backoff twice and the third call works, and cancel finishes both runs `cancelled`.
- `process.test.ts`: a killed process can't write, read or wait, and keeps a write that was already under way.
- `e2e/smoke.spec.ts`: the built page runs the incident in Chromium through a kill and an approval, with no request leaving the site.

T4's, with the run view on the same domain:

- `e2e/run-view.spec.ts`: every button on the built page (rate limit, tool outage, kill, cancel, a new incident), and the approval card coming back after a kill and finishing the run when approved, with nothing leaving the site.
- `test/inspector/actors.test.ts`: Backstage follows each new process through `demoClient`, whose new source sends a `hello` before the new system's runs spawn.
- `e2e/frames.spec.ts`: the page keeps every frame under 50 ms at 4×, with the domain, the run view and Backstage all drawing.

## Consequences

- The demo exercises the real package, so a bug the visitor can find is a bug in Steadfast, not in a mock.
- The script and the narrator are shared with the example, so the example's check guards the demo's story too. Changing the script's steps changes both.
- The demo's domain may not read real time or draw unseeded chance, which lint enforces. Only the page's frames read the real clock.
- The step a model answers is read from its transcript, so the demo can't show two different answers for one step, such as a model that changes its mind after a retry.
