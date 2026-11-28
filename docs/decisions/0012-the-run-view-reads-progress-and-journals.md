# 0012. The run view is built from progress and journals alone, only watches, and sits beside Backstage

- **Status:** Accepted
- **Date:** 2026-11-28
- **Milestone:** 3

## Context

Milestone 3 puts a run view on the demo site: the agent tree, each step's request and response, and a timeline you can scrub. It has to work for a run in the page today, and later for a run on another node (milestone 5) or a recorded run with no live system at all (milestone 4). Troupe's Backstage already shows the actors, mailboxes and restarts underneath, and only watches ([Troupe's 0021](https://github.com/Fours/troupe/blob/main/docs/decisions/0021-backstage-only-watches.md)). Progress is best-effort, like any `tell`, so a view built on it has to cope with lost messages ([0009](0009-progress-is-told-to-a-ref.md)).

## Decision

The run view reads what any app gets, and nothing private from Steadfast or Troupe: `RunProgress`, and the journal through `readRun`.

- **Each step says what it was asked.** `TimelineStep.request` is the `ModelRequest` the step's model call was given: the agent's system prompt and tools, and the transcript just before the call. It's derived, never journaled, so `system` and `tools` are the agent's as it is now, and the view says so under the request. The step a run is waiting on the model for is a step too, before anything about it is journaled, so the view can show a call in flight with its request and its streamed text.
- **One fold.** `foldRun(agent, runId, events)` is `readRun`'s fold over events a caller already has. `readRun` is a journal read and then `foldRun`, and the store folds the events it hears as progress through the same function, so the two can't disagree.
- **A store outside React** (`inspector/src/store/`) turns progress into a view model. It takes the agents, and reads runs through one injected `read(agent, runId, upTo?)`, so a later server can carry both as JSON. It's told about root runs with `add(agent, runId)`, since progress names a run but not its agent, and finds sub-runs from their parents' delegations, as `readRun` names them.
- **Events are kept by `seq`,** and the view shows only the unbroken run from `seq` 1, so it never shows a run with an event missing, or one twice. It reads the journal when it can tell it's behind:
  - a `journaled` or `resumed` with a `seq` past what it has reads up to that `seq`
  - a run that's running but waiting on nothing reads to its end, since the final response and `runFinished` are one write
  - a sub-run whose delegation's result is in, but whose own end isn't, reads to its end
  - progress from a sub-run it hasn't heard of means its parent's delegation was lost, so the parent reads to its end

  The same reason never reads twice with the same events, and a failed read isn't retried until there's more to read.
- **Previews** are kept per step: the highest attempt's text, appended in order. An attempt the journal says failed is over, whatever arrives from it late. The journaled response replaces the preview, and `resumed` clears a run's previews, since a new incarnation streams its attempts afresh.
- **Scrubbing** folds the events the store already has, and reads with `upTo` only for a run it hasn't heard. Each result is cached, since history doesn't change.
- **No times of its own.** The view's times are the events' own (`startedAt`, `requestedAt`, `decidedAt`), on the agents' clock, virtual in the demo. Journal timestamps are left out, since `journaled` progress has none, and a view built from progress must equal one built from the journal.
- **Stream ids** are matched against each agent's `persistenceId`, longest name first, preferring a run the store already knows, since `run-<agent>-<runId>` can't be split when names contain `-`.
- **It only watches,** as Backstage does. The demo's buttons belong to the demo. **It sits beside Backstage** rather than copying it: Backstage shows the step children, mailboxes and restarts, and the selection is linked both ways (milestone 3's open question 1).
- **The link is made from what Backstage tells any inspector.** A run's actor is persistent, and its persistence id is the run's stream id. An actor index (`inspector/src/store/actors.ts`) follows Backstage's frames: each `hello`'s actors with their persistence ids, then `recovered`, `persisted` and `stopped` events. A new `hello` starts it over, so a new system needs nothing else. Selecting a run selects the actor whose stream is the run's. Picking an actor selects the run of the nearest persistent actor at or above it, so a step child names its run, and the page passes the picked path back to Backstage, which owns no selection of its own (Troupe's 0045).
- **It redraws at most once per animation frame.** The store takes every message at once, outside React, and the view subscribes through `useSyncExternalStore` with a listener that runs once a frame.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The store calls `read` on every new event, and uses progress only as a trigger | No new export, but it reads the whole journal for every event, so a run gets slower to watch as it grows, and a server would carry the whole run each time |
| The store copies `onEvent` and the step grouping | It would drift from `readRun`, and from recovery, the first time either changed |
| Journal timestamps in the view, with `journaled` progress carrying the time | The run doesn't know the journal's timestamp, only its own clock's, and adding one changes `RunProgress` for one view |
| Journal the request with each step | Doubles what's journaled, since the transcript is already the fold of the events. Whether to fingerprint the system prompt and tools in `runStarted` is milestone 4's question |
| Build the run view into Backstage as a panel | An extension API for Troupe to design and keep, for one user so far (milestone 3's open question 1, option b) |

## Evidence

To be proved in T2 and accepted in T4, once the run view is on the demo page.

**T2 (2026-11-28):**

- `test/read-run.test.ts`: each step's `request` equals what the model was given, recorded around a faulty model, at every `upTo`, including a step after tool results that's retried after a rate limit, and a step after a `paused` response. The step in flight is there before any event about it. `foldRun` equals `readRun` at every `upTo` of a run with retries, a rate limit and a crash.
- `test/inspector/store.test.ts`:
  - After every progress message of a two-level run, the store's view equals one built from `read` alone, and each run's state and steps equal `readRun`'s.
  - With each `journaled` message lost in turn, the store reads the run, ends with the same view, and never shows a run with an event missing or twice.
  - After a crash and a resume, a store that joins late reads up to `resumed`'s `seq`, once, and one that heard the first incarnation reads nothing.
  - Previews build up in order, a new attempt clears the old one, a late piece from a failed attempt is ignored, and the response replaces the preview.
  - Scrubbing equals `readRun` with `upTo` at every `seq`, reading each `seq` at most once, and not at all for a run it has heard.
  - Stream ids map to agents named `log` and `log-analyst`.

**T4 (2026-11-28):** the run view is on the demo page, beside Backstage.

- `e2e/run-view.spec.ts`, in Chromium against the built site: the tree, the selected run's steps and its timeline update live, with the model's text streaming before its answer is journaled, and the analyst under the step that started it. Scrubbing by click, arrow keys and drag shows the run as it was after each event, marks the step and call the event changed, and "Live" comes back. Selecting a run selects its actor in Backstage, and picking a run's actor, or a step child under it, selects the run. After "Kill the process", both views follow the new system with no reload, and the run carries on from its journal.
- `e2e/frames.spec.ts`, a project of its own after the others: a rate limit during a rush of text at 4× gives no animation frame over 50 ms.
- `e2e/phone.spec.ts`: at 375 px, one panel at a time behind tabs, and nothing scrolls sideways.
- `test/inspector/actors.test.ts`: on a real Backstage source over the demo, each run's stream maps to its actor and any actor under it maps back, through a kill and its new `hello`. `test/inspector/words.test.ts`: a run's status reads as what it's doing through a rate limit, an outage, an approval and its end, and each event says what it changed.

## Consequences

- The run view needs no live system: milestone 4's recorded runs can open in it with `read` over a recording, and milestone 5's runs on other nodes with `read` over a server.
- `foldRun` is a new public export, for the API review in T5 to keep or rename.
- `readRun` now shows the step in flight. A reader that counted steps to count answered model calls should count responses instead.
- A store keeps every event of every run it shows. That's fine for the demo's runs of tens of events. A long-lived page watching many runs would need to let finished ones go.
- A lost last event of a root run that ends some other way, such as a `runFinished` for a cancel, isn't noticed until the next message about that run, or until it's selected after a reload.
