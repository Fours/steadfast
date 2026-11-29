# Milestone 3: Run inspector, demo site, first npm release

Source: [roadmap](roadmap.md), Milestones → 3. The demo, release and deploy patterns follow Troupe's milestone 3 (`../troupe/docs/milestone-3.md`), which followed rate-limiter's milestone 5. Open questions 1 to 7 answered in spec review on 2026-11-28.

## Outcome

A visitor opens `steadfast.kylewillett.com` and watches a real Steadfast agent work in their browser, with no backend and no API key. On one page they can:

- start an incident and watch the triage agent work: each model call, each tool call, and the log analyst it hands log reading to, with the model's text appearing as it's written
- rate-limit the model, or take a tool down, and watch that step back off and retry while the run carries on
- kill the whole process mid-run, and watch every run in the tree come back from its journal at the step it was on
- approve or deny the page to the on-call engineer, before or after a kill, and see the wait survive it
- pick any run and scrub its timeline back through time, seeing each step's request and response as it was then
- see the same system as Troupe sees it, in Backstage beside the run view: the run actors, their step children, and each restart with its backoff

`@kylewillett/steadfast` 0.1.0 is on npm, published from CI with provenance. The site carries a write-up, "How Steadfast works", built from `docs/decisions/`.

**Demo at the end:** open the site. Incident 4211: checkout is returning 502s. Press "Start" and the triage agent checks metrics, then hands the logs to the log analyst, which appears in the tree under the step that started it. Press "Rate limit" and the next model call is answered with a 429 and `retry-after: 5`. The step waits 5 s and carries on, and Backstage shows its model-call child restarting. Press "Kill the process" while the analyst is reading logs: the page says the process is down, then starts it again, and both runs resume from their journals with no model call repeated. When the agent wants to page payments, a card asks "Approve page_oncall to payments?". Kill the process again while it waits, and the same card comes back with no new model call. Approve it, and the run finishes. Click the analyst's run and drag its timeline back to its second step to see what the model was asked and what it said. Then read "How Steadfast works", and `npm install @kylewillett/steadfast`.

## Scope

In scope:

- **What the run view reads.** `readRun` gains each step's request. A store, outside React, turns progress and `readRun` into the run view's model, and fills any gap in progress from the journal, as [0009](decisions/0009-progress-is-told-to-a-ref.md) promised.
- **The run view** (React, Vite, plain CSS): the agent tree, each step's request and response, its attempts, tool calls, approvals and sub-runs, and a timeline you can scrub
- **Backstage beside it**, on Troupe's public entry points, with the selection linked both ways. This needs Troupe to export its UI (see "What Troupe needs")
- **The demo:** incident 4211 in the browser, on scripted models, in-memory persistence and virtual time, with buttons for faults, kills, approvals and cancellation
- **The first npm release**, 0.1.0, from CI with trusted publishing and provenance, after an API review
- **The write-up**, "How Steadfast works", a page on the demo site, with the roadmap's comparison table checked and dated
- **The demo site** at `steadfast.kylewillett.com`, deployed the portfolio's way, with PostHog, and linked from the portfolio and the README

Out of scope:

| Item | Where |
| --- | --- |
| Inspecting a Node process's runs in a browser, as `serveBackstage` does for actors | Unassigned (open question 2). `--show` and `readRun` cover Node for now |
| Sending messages from the run view: approving, cancelling, retrying. It only watches, like Backstage ([Troupe's 0021](https://github.com/Fours/troupe/blob/main/docs/decisions/0021-backstage-only-watches.md)) | The demo's buttons belong to the demo. Later, if ever |
| A real model on the demo site, with a visitor's own key | Not planned: a key in a page is a key leaked, and the scripted run is the one that can be crashed on cue |
| A hosted backend for the demo | Not planned: the core runs in the browser, which is the point ([0004](decisions/0004-built-on-troupe-with-no-other-dependencies.md)) |
| Recorded runs as fixtures, fault injection from a seed, the eval harness | 4 |
| Runs as sharded entities across nodes | 5 |
| A benchmark. A step's model call takes seconds, so the runtime's own cost is noise beside it, and Troupe's benchmark already measures the journal | Not planned. The write-up cites Troupe's numbers |
| 1.0. The API moves again in milestones 4 and 5 | After milestone 5 |
| Context management, approving with changes, who may decide (milestone 2's open questions 3, 5 and 6) | Unassigned |

Design for these without building them. In particular:

- The store reads runs through one injected function, `read(agent, runId, upTo)`, and takes progress as plain values. A later server can carry both as JSON, and the store won't change.
- The run view never holds a ref or an actor. Everything it shows comes from progress and journals, so it works the same for a run on another node in milestone 5.
- Selecting a run by its stream id, not its actor, means milestone 4's recorded runs can open in the same view with no live system at all.

## Design

### What the run view reads

The run view is built from what any app gets: `RunProgress` and `readRun` ([0012](decisions/0012-the-run-view-reads-progress-and-journals.md)). It needs nothing private from Steadfast or Troupe.

**Each step's request.** `TimelineStep` gains `request`, the `ModelRequest` the step's model call was given:

```ts
export interface TimelineStep {
  // ...milestone 2's fields
  /**
   * What the step's model call was asked: the agent's system prompt and tools, and the transcript
   * as it was when the call started. Derived, never journaled: `system` and `tools` come from the
   * agent passed to `readRun`, as it is now.
   */
  readonly request: ModelRequest;
}
```

- `transcript` is the state's transcript just before the step's model call, which the fold already has. A `paused` step's next call is a step of its own, with the paused response in its transcript. Every attempt at a step's call shares its request, since retries resend it unchanged.
- `system` and `tools` are the agent's now, not necessarily when the run ran. The run view says so under the request. Open question 3 is whether `runStarted` should journal a fingerprint of them, so a reader can tell when they've changed.
- The request is provider-neutral. What the adapter sent on the wire isn't shown, since only the adapter knows it. The response's `raw` is shown verbatim, as journaled.

**The store** lives in `inspector/src/store/`, plain TypeScript with no React, and is a pure function from inputs to a view model, as Backstage's is:

```ts
interface RunViewInputs {
  /** The agents whose runs it shows: roots and every agent they delegate to. */
  agents: readonly Agent[];
  /** Reads a run back. The demo passes readRun. */
  read(agent: Agent, runId: string, upTo?: number): Promise<RunTimeline>;
}

// Fed with:
store.progress(p: RunProgress): void   // every run in the tree, through one onProgress
store.select(runId: string, seq?: number): void   // seq for scrubbing, none for live
```

- **It fills gaps.** On `resumed`, it reads the run up to `seq`, then applies `journaled` events after it. A `journaled` event whose `seq` isn't one past the last it has means progress was lost, so it reads the run again. So it never shows a run that's missing an event, and never shows one twice ([0009](decisions/0009-progress-is-told-to-a-ref.md)).
- **It previews text.** `text` progress builds the current attempt's preview, which the response replaces when it's journaled. A new `attempt` clears the old preview.
- **Runs it hasn't heard of** come from the tree: when a parent journals a delegation, the store finds its sub-run as `readRun` names it, and reads it when it's selected.
- **Scrubbing** reads the selected run with `upTo`, and caches each result, since history doesn't change. The view marks what changed from the event before.
- **A run's stream id names its agent only with the agents' names.** `run-<agent>-<runId>` can't be split when names contain `-`, as milestone 2's T4 found, so the store matches a Backstage selection against the agents it was given, longest name first.
- Its time is the journal's and progress's, never a clock of its own, so the same inputs give the same view, and pausing the demo freezes it.

### The run view

A React app with plain CSS, in `inspector/`, written against the store. In this milestone only the demo site uses it. It ships in no package.

- **The tree.** Every run the page knows of: roots, and sub-runs indented under the step that delegated to them. Each shows its agent, its status in words (thinking, calling tools, waiting for a person, backing off, finished and how), its steps so far, and its tree usage. Finished runs stay, greyed.
- **The steps**, for the selected run, newest last:
  - the model call: its failed attempts, each with its error and how long it waited; the streamed preview while it's live; then the response's text, tool calls, stop reason and usage
  - the request, folded: the system prompt, the transcript turn by turn, and the tools by name
  - the raw response, folded, as journaled
  - each tool call: its input, its approval (asked when, decided by whom, or still waiting), its attempts, its result or "may or may not have run" ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)), and for a delegation, a link to its sub-run
- **The timeline**, for the selected run: its events in `seq` order, with their tags and times. Dragging the scrubber or using the arrow keys picks an event, and the steps show the run as it was after it. "Live" comes back to now.
- **Backstage beside it.** The page shows Troupe's Backstage for the same system. Selecting a run selects its actor, when it's live, and selecting an actor whose stream is a run selects that run. Backstage shows what the run view doesn't: the step children, mailboxes, and each restart with its backoff.
- **It keeps up.** Progress goes to the store outside React, and the view redraws at most once per animation frame.
- **Words first.** Each panel says in a sentence what it shows. The technical detail, such as raw JSON, is one click away. It works from the keyboard, and reads well in light and dark.

### What Troupe needs

Troupe's Backstage UI isn't part of its package's API: it ships only as built files, for `serveBackstage`, and Troupe's own demo imports it from Troupe's `backstage/src/`. Steadfast depends on Troupe's public entry points only, so it can't put Backstage on its page. This is a gap to raise with Troupe, not to work around here (open question 1).

What Steadfast needs, for Troupe's own spec to design:

- **Backstage's UI for a page to embed**, from a public entry point: mounted in an element the page gives it, on any `BackstageClient`, with the selection controlled by the page (`selected`, `onSelect`) and the words under each panel set by the page (`explain`), as Troupe's demo uses it now.
- **A new client when the system is replaced**, since the demo's "Kill the process" starts a new system, as Troupe's demo's "Restart the system" does.
- **Nothing more for anyone who doesn't use it.** The main entry and `/backstage` don't load it, and it adds no dependency a Troupe user who doesn't embed the UI would install. Whether it ships React components with React as an optional peer, or a mount function with React bundled, is Troupe's call, in a record of its own.

T1 raises this with Troupe and waits for a release. T2 and T3 don't need it. If it isn't out by T4, T4 builds the run view alone and adds Backstage once it is.

### The demo: incident 4211

The demo runs the example's incident, grown to be worth watching (open question 4). It's plain TypeScript in `demo/src/domain/`, with no React, and it uses the repo's own `src/` through the package name.

- **The incident is shared.** The example's tools, scripts and narrator move to `examples/incident-triage/incident/`, which imports nothing from Node, and both the example and the demo build their agents from it. The example keeps SQLite and real time. The demo uses `inMemoryPersistence()` and virtual time.
- **Time** runs on Troupe's `ManualScheduler`, advanced from `requestAnimationFrame` by the elapsed time times the speed: paused, ¼×, 1× or 4×. Pausing pauses the system, not just the page ([0013](decisions/0013-the-demo-runs-the-package-in-the-browser.md), after [Troupe's 0022](https://github.com/Fours/troupe/blob/main/docs/decisions/0022-demo-drives-virtual-time.md)). Each frame advances one due time at a time, letting promises settle at each, since Troupe's T4 found larger steps let timers overtake journal writes. The agents' `clock` is the scheduler's time plus a fixed start, and the random is `seededRandom`, so a given seed and the same presses at the same times tell the same story.
- **The models are scripted, and paced.** The demo's model wraps the scripted one: it waits on the system's scheduler before its first word and between words, at a reading pace, and stops when its signal aborts. So text streams at 1×, freezes on pause, and a kill cuts it off mid-sentence. Tools take a second or two of virtual time each.
- **The incident runs about a minute and a half at 1×**, plus however long the visitor takes to decide. The approval's timeout is ten minutes, inside a fifteen-minute deadline, as in the example.
- **Buttons:**
  - *Start* runs incident 4211. Once a run has finished, *New incident* starts 4212, 4213 and so on, each on its own journal, so earlier runs stay in the tree to scrub.
  - *Rate limit:* the next model call anywhere in the tree is answered with a 429 and `retry-after: 5`. The step waits 5 s, through Troupe's `minDelayFor`, and tries again.
  - *Tool outage:* the next two calls to `read_log` or `query_metrics` throw `RetryableToolError`, so the tool child restarts with backoff, and the third call works.
  - *Kill the process:* terminates the actor system at once, whatever it's doing. The page shows the process as down for two seconds, then creates a new system on the same journal and spawns every run that hadn't finished, which recovers. A `page_oncall` that was in flight comes back as "may or may not have run", and the scripted model says so, as the example's `--crash-during` does.
  - *Approve* and *Deny*, on the approval card, send `decide` with `by: 'visitor'`. The card is built from the journal on `resumed`, as the example's is, so it comes back after a kill.
  - *Cancel* cancels the running incident, and every run under it finishes `cancelled`.
- **Words first.** A plain-words log beside the views, from the shared narrator, says what's happening, such as "The log analyst is reading payments' logs" or "The model was rate limited, and will try again in 5 s". Technical detail is a click away, as in Troupe's demo.

### Publishing

As Troupe does it ([Troupe's 0024](https://github.com/Fours/troupe/blob/main/docs/decisions/0024-publish-from-ci-with-provenance.md)), recorded here as [0014](decisions/0014-publish-from-ci-with-provenance.md):

- **An API review first.** Every export of every entry point has TSDoc, and a package test reads `dist/`'s `.d.ts` files to check that each entry point exports exactly a written list. Anything that shouldn't be public is removed while that's still free, and listed in T5's notes. `publint` and `@arethetypeswrong/cli` (ESM only) check the package as npm users see it.
- **`scripts/check-pack.ts`** fails on any file in the tarball outside `dist/`, the README, the licence and the changelog, on a source map, on any dependency, and on any peer dependency but Troupe and the two optional SDKs. It reads the files to require from `exports`, so a new entry point can't be forgotten. All of these run in CI.
- **The peer range is what CI tests.** CI runs the tests against the lowest Troupe the range allows as well as the locked one, so `^0.3.2` isn't a promise nobody checked. If T1's Troupe release is a new minor, the range covers both, or moves, and T5 says which.
- `package.json` loses `"private": true`, and the version becomes 0.1.0. `homepage` becomes the site in T7. `CHANGELOG.md`'s entries so far become 0.1.0's, dated.
- `.github/workflows/release.yml` runs on a `v*` tag. It runs all of CI (`ci.yml` becomes reusable), checks that the tag is exactly `v` plus the version, that the changelog has a dated entry for it, and that the commit is on `main`, then publishes with OIDC trusted publishing from Node 24, so no npm token exists anywhere and npm adds provenance.
- **You do two things by hand.** If npm needs the package to exist before trusted publishing can be set up, you publish a placeholder from your machine. Then you add this repository, workflow and environment as the trusted publisher on npmjs.com. Agents never run `npm publish`.
- **The tag needs your approval in chat** before it's pushed, like any public action.
- **A smoke script** installs a tarball, then the published version, in an empty folder with Troupe, and runs the README's quick start as written, on Node 22, 24 and 26, with Node's type stripping.
- AGENTS.md and the README stop saying the package is unpublished.

### The write-up

A second page on the demo site, "How Steadfast works", at `/how-it-works/`. It tells the story in the order a reader needs, not in record order, and every claim links to its record:

1. A run is an actor, and its journal is the run (0001)
2. Side effects happen in supervised children, so a failure restarts only the step that failed, with backoff (0002, and Troupe's 0006 and 0041)
3. Recovery, and the one thing that can't be known: whether a tool that was cut off had its effect (0003)
4. The journal keeps the model's words verbatim, and each provider's resend rules apply on the way back (0005, 0010)
5. Agent trees: a sub-agent is a run that resumes (0006), and cancellation is journaled in every run of the tree (0008)
6. People: an approval is a wait in the journal, not a promise in memory (0007)
7. Watching a run: progress, and the run view on this site (0009, 0012)
8. Two providers and no dependencies (0004, 0011)
9. Why the demo runs in your browser, and how it's published (0013, 0014)
10. Where Steadfast sits among the others: the roadmap's comparison table
11. What's next: evals on replay, and many runs across nodes

- It opens with a summary a non-engineer can read on its own.
- **The comparison is checked first.** The roadmap's table was written in November 2026, and says to check it before any comparison is public. T6 checks each row against the project's own current docs, corrects it, and gives each a link and the date it was checked. The README gets the same table, or links to it.
- Its diagrams (a run tree, recovery from a kill, an approval's wait) are hand-drawn SVG, with no chart library. There are no benchmark charts, since there's no benchmark.
- It's its own HTML entry, so it has its own URL, title and link preview, loads none of the demo, and gets its own pageviews.
- A test checks the record list against `docs/decisions/`, that every section cites a record, and that every record is cited somewhere, so a new record needs a place in the story. `<Record id>` takes a typed id, so a link to a record that doesn't exist fails typecheck.

### Deploying

`npm run deploy` the portfolio's way (`/add-s3-deploy`): build `demo/`, sync it to `s3://kylewillett.com/steadfast/`, and invalidate the site's own CloudFront distribution at `steadfast.kylewillett.com`. Hashed assets get a year's immutable cache, and both HTML pages `no-cache`. You create the distribution and the DNS record. Folder URLs such as `/how-it-works/` reuse rate-limiter's CloudFront Function, `rate-limiter-folder-index`, as Troupe's site does. `CLOUDFRONT_DISTRIBUTION_ID` goes in the gitignored `scripts/deploy.config.local`, and PostHog's key in the gitignored `demo/.env.local`, without which the deploy refuses to run. PostHog is added with `/add-posthog`, lazy-loaded, and not loaded under automation (`navigator.webdriver`). `DEPLOY.md` covers the one-time console setup.

### Layout and build

```
src/                    unchanged but for readRun's request
inspector/              the run view: React components and the store
  src/store/            progress and journals to a view model. No React
demo/                   the demo site (Vite): the demo page and how-it-works/
  src/domain/           incident 4211 in the browser: the driven clock, the paced model, faults, kills. No React
examples/incident-triage/
  incident/             the tools, scripts and narrator, shared with the demo. No Node
e2e/                    Playwright, against the built site
scripts/                check-pack, check-release-tag, smoke, deploy
```

- The UI and demo dependencies (`react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `@playwright/test`, `posthog-js`, `publint`, `@arethetypeswrong/cli` and so on) are development dependencies of the root package. None of them ships. One install, one lint and one typecheck cover everything, as in Troupe.
- `npm run demo:dev`, `demo:build` and `demo:preview` build the site into `demo/dist/`, which never ships. `npm run build` is unchanged.
- `typecheck` gains the tsconfigs for `inspector/`, `demo/` and `e2e/`. Lint keeps `inspector/`, `demo/` and `examples/incident-triage/incident/` free of Node built-ins, and adds the React hooks rules there.
- The store and the demo's domain have Vitest unit tests on the testkit. A Playwright job (Chromium) runs in CI against the built site. `src/`'s 90% line threshold is unchanged, and `inspector/` and `demo/` have no threshold.

## Tasks

Do these in order, except T1, which runs in Troupe alongside T2 and T3. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. Troupe: Backstage's UI for a page to embed | Done | 5080f44 |
| T2. What the run view reads: requests, and the store | Done | 85b6447 |
| T3. Demo foundation: incident 4211 in the browser | Done | 58b7f07 |
| T4. The run view, with Backstage beside it | Done, but for your check | 396dcf5 |
| T5. API review and the 0.1.0 release | Done | 239d603 |
| T6. The write-up | Done | ef45986 |
| T7. Deploy and link | Done | 5f572ea |

### T1. Troupe: Backstage's UI for a page to embed

- Raise "What Troupe needs" with Troupe, as milestone 1 did for 0038 and 0041: a section in Troupe's open work, designed and recorded there, in Troupe's own commits
- Once Troupe releases it, move Steadfast's Troupe dev dependency to that release, and note here what shape it took

**Done when:**

- [x] Troupe has released an entry point that embeds Backstage's UI in a page, with controlled selection, per-panel words, and a new client on a new system
- [x] A Troupe test shows that its main entry and `/backstage` don't load the UI
- [x] Steadfast's dev dependency is on that release, and lint, typecheck and test pass on it

Notes from T1:

- Troupe 0.4.0 (2026-11-28, tag `v0.4.0` on Troupe's `c44a688`, with provenance) adds `@kylewillett/troupe/backstage/ui`, recorded in [Troupe's 0045](https://github.com/Fours/troupe/blob/main/docs/decisions/0045-backstage-embeds-with-a-mount-function-and-react-inside.md). It was cut from 0.3.2, so Rehearsal still isn't exported, and nothing that worked in 0.3.2 changes.
- **The shape:** one function, `mountBackstage(element, { client, selected, onSelect, explain })`, which returns `{ update(changes), unmount() }`. React is bundled inside the entry point, and its types name no React type, so this repo's React and Backstage's are separate copies on the demo page. `explain` is plain text, not React nodes. The page owns the selection: picking an actor calls `onSelect(path)`, and the actor is selected only once the page passes it back as `selected`.
- **A new system:** `update({ client })` starts over from the new client's `hello`, which is what T3's "Kill the process" needs.
- `BackstageClient` is now a public type in `/backstage`, so `inspector/` and `demo/` can type the client they hand to Backstage.
- Troupe's `test/package.test.ts`, "loads /backstage/ui and React from no other entry point", is the test for the second box.
- The Troupe dev dependency is `^0.4.0`. The peer range is `>=0.3.2 <0.5.0`, as open question 7 decided, since 0.4.0 only adds to 0.3.2. CI tests the locked 0.4.0 only until T5 adds the run on the lowest version.

### T2. What the run view reads: requests, and the store

Write [0012](decisions/0012-the-run-view-reads-progress-and-journals.md), Proposed, and add it to the index.

- `TimelineStep.request` in `readRun`, with its TSDoc, and the README's "Reading a run back"
- `inspector/src/store/`: progress and `read` to a view model, gap filling, text previews, scrubbing with a cache, and matching a stream id to its agent
- `inspector/`'s tsconfig, lint and Vitest setup

**Done when** tests cover:

- [x] A step's `request` is what its model call was given, compared with the scripted model's recorded requests, including a step after a `paused` response and a step after tool results
- [x] Fed every progress message of a two-level run, the store's view equals one built from `readRun` alone, at every `seq`
- [x] With any one `journaled` message dropped, the store reads the run again and ends with the same view, and never shows an event twice
- [x] After a restart, `resumed` makes the store read up to its `seq`, and the events after it apply once
- [x] Text previews build up in order, a new attempt clears the old one, and the journaled response replaces the preview
- [x] Scrubbing to `seq` n shows the run as `readRun` with `upTo: n` does, and reads each `seq` at most once
- [x] A stream id maps to its agent and run id when agents' names contain `-`

Notes from T2 (open questions answered in planning, 2026-11-28):

- **One fold.** `foldRun(agent, runId, events)` is a new public export: `readRun`'s fold over events a caller already has. `readRun` reads the journal and calls it, and the store folds what it hears as progress through it, so the two can't drift. The other options were reading the journal on every event, or copying the fold into the store. T5's API review can rename it.
- **The step in flight.** `readRun` now includes the step a run is waiting on the model for, with its `request` and no `response`, so the view can show a live call's request and preview before anything about it is journaled.
- **No journal timestamps in the view.** `journaled` progress carries none, so a view built from progress couldn't equal one built from the journal. The view's times are the events' own (`startedAt`, `requestedAt`, `decidedAt`), on the agents' clock. T4's timeline shows those.
- **Roots are added.** Progress names a run but not its agent, so the page tells the store about each root with `add(agent, runId)`. Sub-runs come from their parents' delegations.
- **`resumed` reads only when the store lacks the events up to its `seq`.** A store that heard the first incarnation reads nothing after a restart.
- **When the store reads.** Besides gaps and `resumed`, it reads a run to its end when it's running but waiting on nothing (the final response and `runFinished` are one write), when a sub-run's delegation result is in but its end isn't, and when progress comes from a sub-run whose delegation it never heard. A lost last event of a root that ends some other way, such as a cancel, isn't noticed until the next message about that run. [0012](decisions/0012-the-run-view-reads-progress-and-journals.md) records all of this.
- Scrubbing folds the events the store has, and reads with `upTo` only for a run it hasn't heard.
- `inspector/` has its own tsconfig (DOM, no Node types, `typecheck` runs it), lint keeps it free of Node, and keeps the store off the clock. Its tests are in `test/inspector/`, and Vitest resolves the package name to `src/`. The React hooks lint rules come with T4's first component.

### T3. Demo foundation: incident 4211 in the browser

Write [0013](decisions/0013-the-demo-runs-the-package-in-the-browser.md), Proposed.

- `examples/incident-triage/incident/`, shared by the example and the demo. `npm run example:check` still passes unchanged
- `demo/`: the Vite app, with `demo:dev`, `demo:build` and `demo:preview`, and lint and typecheck covering it
- `demo/src/domain/`: the driven clock, the paced model, the faults, kills and new systems, approvals and cancellation
- A plain page with the buttons and the plain-words log, which T4 replaces with the run view
- The Playwright job in CI

**Done when:**

- [x] Unit tests on the testkit: the incident runs to `completed` when approved, and the model is told when it's denied
- [x] Each button does what "Buttons" says, in a unit test: the rate limit waits its `retry-after`, the outage restarts with backoff, and cancel finishes every run `cancelled`
- [x] A kill at any event of either run, followed by the new system, ends the tree as it would have ended with no kill, and repeats no model call, checked against the scripted models' requests as in milestone 2's T3
- [x] A kill while the approval waits brings the same card back, and a decision sent to the new system is honoured
- [x] Two runs with the same seed and the same presses at the same virtual times give identical journals
- [x] Pause stops the system's time, text included. ¼× and 4× change how fast it passes
- [x] The built page runs in Chromium, as a Playwright smoke test in CI

Notes from T3 (open questions answered in planning, 2026-11-28):

- **The incident is shared** in `examples/incident-triage/incident/`: `tools.ts`, `script.ts`, `agents.ts` (`incidentAgents`, the prompts and budgets that were in `main.ts`) and `narrate.ts`. The tools gained `before(name, signal)`, awaited before each call's work, and `onPage`, in place of the `console.log`. `printTree` stayed in the example, as `show.ts`, and the terminal printing moved to `terminal.ts`. The example's output is byte for byte what it was, on every path `example:check` runs.
- **The narrator tells each event two ways:** `words`, a plain sentence for the demo's log, and `detail`, the terse lines the example prints, which the demo shows a click away. Model text comes through as its own pieces, and the event that finishes a step says how many have finished, so the example can crash or cancel after printing it.
- **A kill is a process switch** ([0013](decisions/0013-the-demo-runs-the-package-in-the-browser.md)). `kill()` kills the process at once, from wherever it's called, even inside a journal write: its writes and reads fail, its waits reject, and the page hears no more of its progress. `terminate()` follows in the clock's next turn, and the new process starts 2 s of virtual time later. Without the switch, a timer in the dying system could fire a model call or send a page before it stopped.
- **Kills at journal writes never land mid-call,** since the next step hasn't started when its write lands. So the kill test also kills every 1.7 s of virtual time, mid-sentence and inside tools. A model answering by call count, not by step, passed the first loop and failed the second.
- **The one ending a kill changes:** a kill between page_oncall's approval and its result. The page may or may not have gone out, so the model is told and nothing is sent again ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)). The test checks that ending for that kill, and the same ending as with no kill for every other one.
- **Journals after a kill are compared without their times,** since the 2 s down shifts every later one. The determinism test compares them whole, journal timestamps included.
- **The model answers by step,** from the request's transcript, so nothing has to slice scripts after a kill. Its pace is 3 s before the first word and 450 ms a word, and tools take 1 to 2 s: about 90 s for the incident at 1× (`buttons.test.ts` holds it between 75 and 105 s). The script's steps are unchanged, since `example:check` counts them.
- **The rate limit's wait** is Troupe's backoff raised to the `retry-after` by `minDelayFor`, with the 20% jitter on top: at least 5 s, at most 6 s.
- **The page is plain DOM,** with no React, which comes with T4's run view. It has the buttons, the speed, the approval cards, the plain-words log with each event's lines under it, and the text being written.
- **The smoke test** also kills the process while the analyst reads logs, and checks it comes back. The CI job `demo` runs it on Node 24, as Troupe's does.
- `DrivenClock` and `messageChannelYield` are copied from Troupe's demo, with a note. See open question 9.

### T4. The run view, with Backstage beside it

Accept 0012 and 0013 with their evidence.

- `inspector/`: the tree, the steps, the request and raw response, the timeline and scrubber, the words under each panel
- The demo page with the run view, Backstage beside it on T1's entry point, the linked selection, and the log
- The phone layout chosen in open question 5

**Done when:**

- [x] The demo page shows the tree, the selected run's steps and its timeline, live, with the text streaming
- [x] Scrubbing a run's timeline shows each step as it was after each event, with the change marked, and "Live" comes back
- [x] Selecting a run selects its actor in Backstage, and selecting a run's actor selects the run
- [x] After "Kill the process", the run view and Backstage both follow the new system with no reload
- [x] A rate limit during a rush of text at 4× keeps the page responsive: no frame over 50 ms in Chromium's `long-animation-frame` entries, run as its own Playwright project, as Troupe's T5 found it must be
- [x] Playwright covers the tree, each button, the approval card across a kill, the timeline from mouse and keyboard, and the phone width
- [ ] Someone non-technical can say what it shows without help (you check this)

Notes from T4 (open questions answered in planning, 2026-11-28):

- **The run view** is three components in `inspector/src/`, `RunTree`, `RunSteps` and `RunTimeline`, on the store through `useRunStore`, which redraws at most once per animation frame. Its words (a run's status, what each event changed, the times events carry) are plain functions in `words.ts`, tested with Vitest. The components are tested with Playwright, with no jsdom.
- **The link to Backstage** goes through an actor index (`inspector/src/store/actors.ts`) fed by Backstage's frames: `hello`'s actors with their persistence ids, then `recovered`, `persisted` and `stopped`. A run selects the actor whose stream is its own. An actor selects the run of the nearest persistent actor at or above it, so picking a step child selects its run, and Backstage keeps the child picked. [0012](decisions/0012-the-run-view-reads-progress-and-journals.md) records it.
- **The page** is React now (`demo/src/App.tsx`), with the buttons, speed and approval cards as before, the run view, Backstage on `@kylewillett/troupe/backstage/ui`, and the plain-words log, newest first. Starting an incident selects its root run. `demoClient` follows each new system as Troupe's demo's `nightClient` does.
- **The layout.** Backstage puts its panels behind tabs of its own when it has under 40rem, so it sits beside the run view only on screens 110rem (1760 px) or wider. Below that it's full width under the tree, steps and timeline, which is what most desktops get. On a phone, under 48rem, the page shows one panel at a time, picked with tabs: Runs, Steps, Timeline, Backstage and Log.
- **What the run view can't show.** A failed attempt's wait isn't journaled (`attemptFailed` has no time), so each attempt shows its error and says Backstage shows the wait, where the restart's backoff is. Milestone 4's recorded runs may want the wait journaled.
- **Milestone 2's open questions 8 and 9, as they look here.** A cancelled tree's usage looks short: the root's "tokens for the tree" leaves out what the cancelled analyst used. A fallback's declined text would flash in a step's preview, then give way to the response, but the demo's incident has no fallback, so a visitor never sees it.
- **The frame budget holds without the once-a-frame redraw.** Broken on purpose, `frames.spec.ts` still passed, since React batches the store's updates inside each tick's task anyway. The redraw limit is kept, and `onceAFrame` has its own unit test.
- The bundle is one 610 kB chunk (190 kB gzipped), since Backstage's UI brings its own React. T6 splits it when the write-up adds a second page.
- **The layout, simplified (2026-11-28, after T5).** With every panel showing, the page was 2,070 px tall at 1440 px, and the plain-words log, the part a newcomer follows, came last. Now the runs sit beside one pane, picked with tabs at every width: **Story** (the log, first), **Steps** with the run's timeline beside them, so scrubbing shows its effect in view, and **Backstage**. On a phone the runs are a tab too. Picking a run opens its steps, unless Backstage is showing, where it picks the run's actor instead, so the link both ways still works with Backstage behind a tab. The approval card is a banner only while a run waits, the buttons are one row with "Break it" over the faults, their explanations are tooltips, and each panel has a line of words, not a paragraph. 0012's "beside Backstage" was about not copying it, so it stands. The Playwright tests pick tabs, and two breaks, picking a run always opening the steps and the steps as the first tab, each failed one.
- The last box is yours: someone non-technical says what the page shows, without help, on the simplified layout.

### T5. API review and the 0.1.0 release

Write [0014](decisions/0014-publish-from-ci-with-provenance.md), Proposed until 0.1.0 is on npm.

- The export-list and TSDoc package tests, `publint`, `attw`, `check-pack.ts`, and `npm run check:package` in CI
- CI against the lowest Troupe in the peer range
- `package.json` and `CHANGELOG.md` for 0.1.0, `release.yml`, `scripts/check-release-tag.ts`, and the smoke script

**Done when:**

- [x] Every export of every entry point has TSDoc, and a package test checks each entry point's exact export list. Anything removed from the public API is listed in this section
- [x] `publint`, `attw --pack --profile esm-only` and `check-pack.ts` pass, and run in CI
- [x] CI passes on the lowest Troupe in the peer range and on the locked one
- [x] `package.json` has no `private`, and version 0.1.0. `CHANGELOG.md` has a dated 0.1.0 entry
- [x] `release.yml` publishes on a `v*` tag only after every CI check passes, and refuses a tag that doesn't match the version, has no dated changelog entry, or isn't on `main`
- [x] Trusted publishing is set up on npmjs.com (by you), and no workflow has an npm token
- [x] The quick start works from a tarball on Node 22, 24 and 26 before anything is published
- [x] After your approval in chat, `v0.1.0` is tagged and published, npm shows its provenance, and the quick start works from npm on Node 22, 24 and 26
- [x] AGENTS.md and the README no longer say the package is unpublished

Notes from T5 (open questions answered in planning, 2026-11-28):

- **The API review removed nothing.** `test/package.test.ts` lists 104 names on the four entry points and checks them against `dist/`, at runtime from a separate Node process and in the declarations. It also checks that no entry point loads anything but `dist/` and Troupe's `dist/`, and that the main entry and `/testkit` load no adapter. `foldRun` keeps its name. What the run's children tell it (`ModelReplied`, `ModelFailed`, `ModelCallReport`, `AttemptFailed`, `ToolReturned`, `ToolCallReport`) stays public, since `RunMsg` names them and splitting it would change the run's ref type. Each one's `type` now says it's internal.
- **TSDoc** covers every member of an exported interface or class too, as Troupe's test does. Every export had it already, and 113 members didn't.
- **The peer range is `^1.0.0`** (open question 7). Troupe 1.0.0 came out after T1 and is npm's `latest`, so `>=0.3.2 <0.5.0` would have failed a fresh install on the peer. Typecheck and every unit test passed on 1.0.0 before the move, and the dev dependency is on 1.0.0. 0.x Troupe isn't supported: no Steadfast user ever ran on it, and 0.3.2 has no `/backstage/ui`. CI's `troupe-lowest` job reads the floor from the range with `scripts/lowest-troupe.ts`, so it tests 1.0.0 now, the same as the lock, and they part once the lock moves on. [0014](decisions/0014-publish-from-ci-with-provenance.md) records why.
- **The quick start runs.** It's on `scriptedModel` with in-memory persistence and `startRun`, and prints `completed Payments is timing out. Roll back its last deploy.`. The Claude version, with a real log and SQLite, follows it. The README gained an Install section. `scripts/smoke.sh` runs the first block as written, in Docker, on Node 22.23.5, 24.22.3 and 26.13.1, from the tarball.
- `CHANGELOG.md`'s 0.1.0 entry covers milestones 1 and 2, whose later entries the changelog had been missing, and is dated 2026-11-28. Move the date if the tag lands later.
- Broken on purpose, each check failed its test: a tag matched by prefix, source maps allowed, a required SDK allowed, a missing Troupe peer allowed, the first `||` alternative read as the floor, an extra export, a dropped type, the main entry importing the Anthropic adapter, and an undocumented member.
- **The release, 2026-11-28.** The placeholder `0.0.0-placeholder.0` was published by hand and deprecated, the trusted publisher added on npmjs.com, and the `npm` environment limited to `v*` tags. `v0.1.0` was tagged on `37e6f00`, with approval in chat, and [release run 46205022536](https://github.com/Fours/steadfast/actions/runs/46205022536) ran all of CI before its publish job. The first attempt's publish got a 404 from npm, since the trusted publisher's settings didn't match yet. Once they were fixed, rerunning the publish job alone published 0.1.0 with provenance. npm also lists `0.0.0-stage`, a placeholder its staged-publishing setup made, which isn't deprecated. T5's code is `239d603`, and the tag is on `37e6f00`.

### T6. The write-up

- `demo/how-it-works/`, a second Vite entry that loads none of the demo, and `demo/src/writeup/`
- The comparison table, checked, linked and dated
- A site bar both pages share: the demo, "How it works", GitHub and npm

**Done when:**

- [x] The page covers the sections under "The write-up", and every claim links to a decision record, checked by a test against `docs/decisions/`
- [x] Every row of the comparison has a link and the date it was checked, and the README's comparison matches it
- [x] It opens with a summary a non-engineer can read alone, and it works on a phone, with nothing scrolling sideways at 375 px
- [x] The README links to it, and `docs/decisions/README.md` says it's the public write-up

Notes from T6 (open questions answered in planning, 2026-11-28):

- **The page** is `demo/how-it-works/`, a second Vite entry, and `demo/src/writeup/`: an "In short" summary in plain words, contents, and the 11 sections in the order above. Every Steadfast record is cited, and Troupe's are cited as "Troupe's 0041" through `<TroupeRecord>`, typed against the eight the page uses. `test/demo/records.test.ts` checks the record list against `docs/decisions/`, that every section cites one, that every record is cited, and that every listed Troupe record is too, so neither list keeps a dead entry. `e2e/writeup.spec.ts` checks the rendered links, and `e2e/writeup-phone.spec.ts` the page at 375 px.
- **The diagrams** (a run tree, recovery from a kill, an approval's wait) are hand-drawn SVG in `diagrams.tsx`, tall rather than wide and drawn for 400 units, so their text is 15 px on a desktop and nearly 12 px on a phone. Each has an `aria-label` that says what it draws.
- **The comparison was checked** against each project's own docs on 2026-11-28, and six of seven rows changed. Vercel's Workflow DevKit is now the Workflow SDK, `DurableAgent` gave way to `WorkflowAgent`, and it runs on self-hosted "Worlds" such as Postgres, not only on Vercel. Temporal Cloud means you needn't run a cluster. DBOS has a dashboard, Conductor, which is paid, and its TypeScript SDK is on Postgres only. Agentspan merged into Orkes Conductor on 2026-08-17. Dapr has Dapr Agents (Python), and Diagrid's Catalyst hosts it. LangGraph and Mastra retry per step, so "no supervision" became "no supervision tree", and LangGraph's replay calls the model again. Cloudflare's row held. The table lives in `demo/src/writeup/comparison.ts`, with a link and a date on each row. The README carries it in full (open question 4 of the plan), `test/demo/comparison.test.ts` checks the two match row for row, and the roadmap's table is the checked one now.
- **The logo** is the "02 Journal" mark with the Electric purple, from the Steadfast logo concepts. `brand/` holds the lockups, the mark, the favicon and the touch icon, and is the site's public folder. The wordmark, Space Grotesk at weight 600, is outlined into a path, so no font loads, and `test/demo/logo.test.ts` checks the site bar draws the same path as `brand/`. `docs/brand.md` says what each file is. The README shows the logo.
- **A site bar** both pages share (`demo/src/site/`): the logo, the demo, "How it works", GitHub and npm. The colour tokens moved to `site/site.css`, and the accent went from blue to the brand's purple, deepened for text: `#6236E0` on light, `#A98BFF` on dark.
- **The bundle is split,** as T4 asked: `site` (React and the site bar, 226 kB, 72 kB gzipped), `backstage` (Backstage's UI with its own React, 261 kB), the demo's own chunk (131 kB) and the write-up's (24 kB). The write-up loads only its own and `site`, which the e2e test checks by name, and the 700 kB warning limit is gone.
- Links to `steadfast.kylewillett.com` 404 until T7 deploys the site. T7 adds the canonical links, `og:url` and PostHog.
- Broken on purpose, each failed its test: a record left uncited, a section citing none, a README row out of step with the comparison, the comparison kept a table at 375 px, and a demo module imported into the write-up. That last one first passed, since the bundler dropped an unused import and a shared chunk wasn't named `demo-`. The test now allows only the write-up's own chunk and `site`, and fails on the `clock-` chunk the import makes.

### T7. Deploy and link

- `npm run deploy`, `DEPLOY.md`, PostHog on both pages, canonical links and `og:` tags
- `homepage` in `package.json` becomes the site, and a patch release carries it and the README to npm
- The portfolio card

**Done when:**

- [x] `npm run deploy` builds and publishes the site, set up the portfolio's way, with PostHog, which is never loaded under Playwright
- [x] The site is live at `steadfast.kylewillett.com`, with both pages, and the Playwright suite passes against it
- [x] The README and the npm page link to the site, and `homepage` is the site
- [x] The portfolio links to it (a commit in the portfolio repo)

Notes from T7 (planned 2026-11-29):

- **The deploy** is Troupe's, with the prefix `steadfast`: `scripts/deploy.sh`, `scripts/deploy.config.local.example`, `deploy/iam-policy.json` and `DEPLOY.md`. The brand files (`favicon.svg`, `apple-touch-icon.png` and `steadfast-*`) get a day's cache, hashed assets a year's, and both pages `no-cache`. The script refuses to run without `demo/.env.local`, which reuses the portfolio's PostHog project.
- **PostHog** starts on idle from `demo/src/site/analytics.ts`, a pure function with its environment injected, so `test/demo/analytics.test.ts` runs it under Node. It never loads without a key or under `navigator.webdriver`. posthog-js is a chunk of its own, which `e2e/site.spec.ts` checks neither page preloads or requests.
- **Both pages** have a canonical link and `og:url`, and the demo page has the `og:` title, type and description the write-up already had.
- **`E2E_BASE_URL`** runs the Playwright suite against a deployed site, with nothing served locally (`e2e/site.ts`). Against it, `e2e/site.spec.ts` also checks that the shared chunk carries a PostHog key.
- **0.1.1** carries `homepage` and the README to npm. The README already linked to the site. `v0.1.1` was tagged on `62c17ca`, with approval in chat, and [release run 46281938039](https://github.com/Fours/steadfast/actions/runs/46281938039) ran all of CI, then published it with provenance. It's `latest` on npm, with `homepage` the site.
- **Deployed, 2026-11-29,** to distribution `E1810MIXUCS40D`. Checked live: both pages 200 with `no-cache`, hashed assets immutable, brand files a day, `/how-it-works?x=1` a 301 to `/how-it-works/?x=1`, and all 20 Playwright tests pass with `E2E_BASE_URL=https://steadfast.kylewillett.com`, the deployed bundle carrying the PostHog key.
- **The portfolio card** is the portfolio's `accf4db`: the logo on white at 1200×750, like Troupe's, and "Try the demo" linking to the site. It's live on kylewillett.com once the portfolio deploys.
- Broken on purpose, each failed its test: the webdriver guard (the analytics test and `e2e/site.spec.ts`, with a key in the build), and a static posthog-js import (`e2e/site.spec.ts`).

## Definition of done

- [ ] T1 to T7 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `coverage` and `build` all pass, locally and in CI, and so do the Playwright job and `check:package`.
- [x] Line coverage is at least 90% for `src/`.
- [x] There are no runtime dependencies besides the Troupe peer, and both adapters' SDKs are optional peers.
- [x] `src/` builds with no Node types and imports no Node built-ins, and `inspector/` and `demo/` import none either.
- [x] `@kylewillett/steadfast` 0.1.0 is on npm with provenance.
- [ ] The demo and the write-up are live, and linked from the README and the portfolio.
- [x] Records 0012 to 0014 are Accepted, each with its evidence.

## Decision records

This milestone adds these, as Proposed, and accepts them once their tests pass. Read [0001](decisions/0001-a-run-is-a-persistent-actor.md), [0004](decisions/0004-built-on-troupe-with-no-other-dependencies.md) and [0009](decisions/0009-progress-is-told-to-a-ref.md) first, and Troupe's 0021, 0022 and 0024, since these build on them.

| # | Decision | Task |
| --- | --- | --- |
| 0012 | The run view is built from progress and journals alone, only watches, and sits beside Backstage rather than copying it | T2, Accepted in T4 |
| 0013 | The demo runs the real package in the browser, on scripted models paced on virtual time, with no backend and no key | T3, Accepted in T4 |
| 0014 | Publishing from CI with trusted publishing and provenance, starting at 0.1.0, with the peer range tested at both ends | T5 |

If the design changes during implementation, update the record in the same commit.

## Open questions

1. **How the run view meets Backstage.** The roadmap puts the run view "on Troupe's Backstage", and Backstage's UI isn't public. Options:
   - (a) Troupe exports its UI for a page to embed, and the run view sits beside it, with the selection linked, as above. A small change to Troupe, and the demo shows agents and actors side by side.
   - (b) Troupe's Backstage takes panels from other packages, and the run view is one of them, on the demo page and in `serveBackstage`. Users could inspect their own runs in Node, but it's an extension API for Troupe to design, test and keep, for one user so far.
   - (c) No change to Troupe: the run view shows the step children and their restarts itself, and the demo has no Backstage. Nothing waits on Troupe, but the actor side of "agents as actors" is told rather than shown, and part of Backstage is copied.

   Recommendation: (a). It's the smallest change that puts both views on one page, and it doesn't rule out (b) later.

   *Answer (spec review, 2026-11-28): (a). Troupe exports its UI for a page to embed, and the run view sits beside Backstage, with the selection linked both ways.*

2. **Inspecting runs in Node.** With (a), a Steadfast user can't open the run view on their own process: `serveBackstage` serves Troupe's UI only. Options: leave it for now, with `readRun` and the example's `--show`; a Steadfast `serveRuns()` on `node:http`, which would copy Troupe's 0023 server; or (b) above, later. Recommendation: leave it for now, and decide after the demo, once there's a view worth serving. The store's injected `read` keeps any of them open.

   *Answer (spec review, 2026-11-28): leave it for now. `readRun` and `--show` cover Node, and it's decided again after the demo.*

3. **Which agent a request came from.** A step's request uses the agent's system prompt and tools as they are now, which may not be what the run was given. Options: say so under the request, as above; journal a fingerprint of the system prompt and tool specs in `runStarted`, so a reader can show "changed since this run"; or journal them in full. Recommendation: say so now, and decide the fingerprint in milestone 4, where replaying against a changed agent is the point. Adding an optional field to `runStarted` later doesn't break old journals.

   *Answer (spec review, 2026-11-28): say so under the request. The fingerprint is decided in milestone 4.*

4. **The demo's domain.** Options: incident 4211, as above; or a domain a non-engineer knows better, such as a trip-planning agent that books with approval. Recommendation: the incident. It's already scripted and tested, the README tells it, and paging the on-call is an approval anyone can see the point of. The plain-words log does the explaining.

   *Answer (spec review, 2026-11-28): incident 4211.*

5. **Phones.** Recruiters often open links on a phone. Options: a 375 px layout with one panel at a time (run tree, steps, timeline, Backstage) under the demo's controls, as Troupe's site does; or `/mobile-gate` on the demo page, pointing to the write-up. Recommendation: one panel at a time. The write-up works on phones either way.

   *Answer (spec review, 2026-11-28): a 375 px layout that shows one panel at a time.*

6. **The version.** Recommendation: 0.1.0. Under 0.x a minor version can break, and the API will move in milestones 4 and 5, as Troupe's did.

   *Answer (spec review, 2026-11-28): 0.1.0.*

7. **Troupe's version.** If Troupe's next release, with T1's change, is 0.4.0, then `^0.3.2` won't install with it, and `^0.4.0` drops 0.3.x. Recommendation: the peer range covers every Troupe minor that CI tests at its lowest and latest, written out as a range such as `>=0.3.2 <0.5.0`, and T5 records which.

   *Answer (spec review, 2026-11-28): a peer range covering every Troupe minor CI tests at its lowest and latest, recorded in T5.*

8. **Carried from milestone 2.** Open questions 3 (approving with changes), 5 (who may decide), 6 (context management), 7 (retrying a tool's failure), 8 (a cancelled sub-run's usage) and 9 (a streamed preview of declined text) are still open. The run view makes 8 and 9 visible: a cancelled tree's usage looks short, and a fallback's declined text flashes in the preview. Neither blocks this milestone. T4 notes how each looks, for whichever milestone takes them.

9. **The driven clock.** `demo/src/domain/clock.ts` is a copy of Troupe's demo's `DrivenClock` (T3), since Troupe doesn't export it. Two demos now drive a `ManualScheduler` from animation frames the same way. Options: keep the copy; or raise it with Troupe as a testkit export. Recommendation: keep the copy for this milestone, and raise it with Troupe if a third user appears. It isn't blocking.
