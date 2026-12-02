# Milestone 5: Many runs across nodes

Source: [roadmap](roadmap.md), Milestones → 5. Runs become sharded entities on Troupe's cluster (`../troupe/docs/milestone-4.md`, and the README's "Clusters"), and failover is rehearsed on Troupe's Rehearsal with many nodes, as milestone 4 planned for. The real-process test and the Docker demo follow Troupe's milestone 4 T8 and T10. Carries milestone 4's design notes for this milestone (a scenario's node count, recordings named by run, the harness's agent factory). Open questions 1 to 9 answered in spec review on 2026-12-01.

## Outcome

One agent's runs spread across a cluster of Node processes, thousands at a time. From any node you can start a run, follow it, decide its approvals and cancel it, without knowing or caring which node it's on. When a node dies, its runs come back on the others, recovered from their journals, and carry on from the step each was on:

- **a killed node loses no run.** Its runs go quiet for about the lease's length, then resume elsewhere. A model call that was in flight is made again, an idempotent tool is run again with the same key, and a tool that isn't idempotent is never run twice ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md))
- **a graceful leave interrupts nothing.** A node that's stopping for a deploy lets each run's calls in flight finish, hands the runs off, and they carry on elsewhere in milliseconds, with no model call made twice (needs T1)
- **one run, one place.** At most one live instance of each run, across every node, held by Troupe's shard leases, with the journal's sequence check underneath
- **it's all rehearsed.** Milestone 4's invariants, and new ones for a cluster, hold under seeds of kills, pauses, partitions, graceful leaves, slow disks and drifting clocks across three nodes, and every failure shrinks and replays from one line

**Demo at the end:**

```bash
npm run cluster:up
```

starts Postgres, three nodes and a dispatcher in Docker Compose. The dispatcher opens 3,000 incident runs: the incident-triage agent on scripted models paced like real ones, one to four seconds a call, so no API key is needed. An on-call bot approves the pages. The log narrates each node's runs. `docker compose -f docker-compose.cluster.yml kill node-2` kills one: about a third of the runs go quiet, then within 15 s resume on node 1 and node 3, from their journals. When the dispatcher's tally reads 3,000 finished, it says how many were on node 2, how many model calls the kill cost (those in flight), and that no page went out twice. Start node 2 again and a third of the shards move back, between steps. `docker compose stop node-3` leaves gracefully, and the tally shows no model call repeated and no tool call interrupted. Then open `steadfast.kylewillett.com/cluster/`, where three nodes run in your browser, each run a dot on its node, and kill one with a button.

## Scope

In scope:

- **Runs as sharded entities,** on `@kylewillett/troupe/cluster`, in a new `/cluster` entry point: one entity type per root agent, each run an entity named by its run id, remembered so a failover restarts it without a message, and stopping itself once it has finished
- **Starting a run by message.** The `start` a run already sends itself on an empty journal becomes a message a caller can send, carrying the input, so a run can be made from its id alone, as sharding makes entities. Starting is idempotent
- **Following a run on a cluster:** a watch the caller renews, so a run's next incarnation, on another node, finds its listeners again. Progress and reports stay at most once, and gaps are filled from the journal, as [0009](decisions/0009-progress-is-told-to-a-ref.md) already says
- **A handle for clusters,** like `startRun`'s: start or follow a run from any node, await its report, decide and cancel, all routed to the root by its id
- **A graceful handoff** that lets a run's calls in flight finish before it moves. This needs something from Troupe (see "What Troupe needs")
- **An outcomes projection:** `runStarted` and `runFinished` tagged `steadfast.run`, so a tally of every run's outcome is a Troupe projection, durable, with no polling of runs
- **Rehearsal across nodes:** milestone 4's `rehearseRun` with three nodes, a client that starts runs and decides approvals, many runs a seed, the network, joins and leaves, and invariants for a cluster
- **Planted bugs** for the new invariants, as milestone 4's are
- **Real processes:** `examples/cluster/`, a test with three node processes on TCP and Postgres that kills one with `kill -9`, and its numbers: failover time, runs resumed per second, and what a kill costs in repeated calls
- **The cluster demo,** in Docker Compose, and a fourth page on the site, `/cluster/`
- **The write-up's** new section, and the README's "Runs across nodes"
- **0.4.0** on npm, with the `/cluster` entry point, after your approval of the tag

Out of scope:

| Item | Where |
| --- | --- |
| Sub-runs as entities of their own, placed apart from their parent. A tree stays on one node (open question 1) | Not planned |
| Changing a run's shard count on a running cluster. Troupe doesn't, since it moves every entity | Not planned |
| Limiting model calls in flight per node, so a node that takes over a third of the runs doesn't call the model for all of them at once (open question 5) | Measured in T6. Built only if the numbers ask for it |
| Exactly-once delivery of `decide`, `cancel` or `start`. Remoting is at most once ([Troupe's 0026](https://github.com/Fours/troupe/blob/main/docs/decisions/0026-remoting-is-at-most-once-behind-a-transport.md)), so the handle asks with a timeout and asks again, and each message is safe to repeat | Not planned |
| Inspecting a cluster's runs in a browser, as Backstage does for its actors (milestone 3's open question 2). The cluster page shows runs in the browser's own cluster, and `readRun` reads any run from the journal | Unassigned |
| A tool that finishes a run, nudges and a last turn, scripted call ids (milestone 4's open questions 10 to 12) | Unassigned |
| Context management, approving with changes, who may decide, a cancelled sub-run's usage, a streamed preview of declined text (milestone 2's open questions 3, 5, 6, 8 and 9) | Unassigned |
| 1.0 | After this milestone (open question 8) |

Design for these without building them:

- **Runs on one node don't change.** `agent.run`, `startRun` and everything in milestones 1 to 4 work as they do now, on a single system. `/cluster` adds a way to host runs, not a second kind of run, and the main entry and `/testkit` load no cluster code, which `test/package.test.ts` checks.
- **A run is the same run wherever it's hosted.** Its journal stream, its events and its fold don't know about nodes, so `readRun`, recordings, replay and the run view read a run from a cluster exactly as they read one from a single process.
- **The node count is a parameter.** Milestone 4's one-node scenarios are the same scenarios with `nodes: 1`, and keep passing.

## Design

### Runs as sharded entities

```ts
import { joinCluster } from '@kylewillett/troupe/cluster';
import { shardRuns } from '@kylewillett/steadfast/cluster';

const cluster = joinCluster(system, { name: 'agents', transport, seeds, shards });
const triageRuns = shardRuns(cluster, triage, { shardCount: 64 });

const run = triageRuns.start('incident-4211', { input: 'Checkout is returning 502s.' });
const report = await run.done;
```

- **One entity type per root agent,** registered with Troupe's `cluster.sharding.init`: by default of type `run-<agent name>`, with `type` to name it otherwise. Every node that calls `shardRuns` for an agent hosts some of its runs. `host: false` makes a node that only routes, such as a web server that starts runs.
- **A run's entity id is its run id.** An entity id must be an actor name, 1 to 64 letters, digits, `.`, `_`, `~` or `-`, so `shardRuns` refuses any other run id at once, with a `TypeError` (open question 4). `incident-4211` fits.
- **The entity is the run.** It's the persistent actor `agent.run` defines, with its journal stream `run-<agent name>-<runId>` as now, so a run started on one node and recovered on another reads the same journal. Its supervision is the restart with backoff sub-runs already have, which milestone 4's T4 gave root runs too.
- **Sub-runs stay children of their run** ([0006](decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md)), so a whole tree lives on its root's node and moves with it. When a root recovers on another node, it spawns its sub-runs again, and each recovers from its own journal, as after a restart. Their ids keep the `/` they have, since they name children, not entities (open question 1).
- **Remembered.** The type has Troupe's `remember: true`, so a shard that lands on a node starts every run it holds at once, rather than on the run's next message. A run that a kill interrupted resumes when its shard's lease moves, with nobody sending it anything.
- **A finished run stops itself,** once its tree has closed and it has told its watchers, so Troupe forgets it and its memory is freed. A message to it later starts it again: it recovers as finished, answers, reports to any watcher at once, as a finished run does now, and stops again.
- **Messages to a run are JSON plus refs,** which `RunMsg`'s public messages already are: `status`, `cancel`, `decide`, and the new `start` and `watch`. Troupe encodes every message to an entity, even on its own node, so this is checked in every test. Messages from a run's own children never go through sharding, since they're sent to the run's local ref.
- **The agent's clock is each node's.** A deadline and an approval's timeout are measured on the agent's `clock` from a time in the journal. After a failover, they're read on another node's clock, so they shift by the difference between the two clocks. That's documented as the bound, and Rehearsal's clock faults test it (open question 9).

### Starting a run by message

Sharding makes an entity from its id alone, so a run's input has to arrive in a message. A run already starts that way: on an empty journal, it sends itself `{ type: 'start' }`, so that starting is a command that persists. That message gains the input, and a caller can send it:

```ts
type Start = {
  readonly type: 'start';
  readonly input: string;
  readonly limits?: RunLimits;
  readonly replyTo?: ActorRef<StartReply>;
};
type StartReply =
  | { readonly started: true }
  | { readonly started: false; readonly reason: 'alreadyStarted'; readonly sameInput: boolean };
```

- `agent.run(runId, options)`'s `input` becomes optional. With it, the run sends itself `start` with it, as now. Without it, a new run waits for a `start` from someone else. Code that passes `input` sees no change.
- **Starting is idempotent.** A `start` to a run with events journals nothing, and replies `alreadyStarted`, with whether its input was the same. So a caller whose `start` was lost, or whose reply was, asks again, and can't start a run twice or change its input.
- A run that hasn't started answers `status` with `new`, `decide` with `notWaiting`, and `cancel` by finishing `cancelled` with no `runStarted`, so a run cancelled before it began can't begin later. `readRun` and `foldRun` read such a journal (T2).
- A new run with no `start` after `idleMs` (a minute by default) stops itself, so an entity a stray `status` woke isn't kept for good.

### Following a run on a cluster

Today a run's `reportTo` and `progressTo` are given when it's spawned, and live as long as that incarnation. On a cluster, the next incarnation is on another node, made from the run's id alone, and refs can't be journaled, since events are JSON ([Troupe's 0014](https://github.com/Fours/troupe/blob/main/docs/decisions/0014-events-are-json.md)). So a caller watches, and renews the watch:

```ts
type Watch = {
  readonly type: 'watch';
  readonly reportTo?: ActorRef<RunReport>;
  readonly progressTo?: ActorRef<RunProgress>;
  /** How long the watch lasts unless it's renewed, in ms. */
  readonly forMs: number;
};
```

- **A watch is held in memory,** for its incarnation, until `forMs` passes without a renewal. A run tells each live watch what it would tell `reportTo` and `progressTo`. A watch that's new to this incarnation hears `resumed` first, with the `seq` the run had recovered to, as a new spawn's `progressTo` does now.
- **The handle renews it** every `forMs / 3`, as Troupe's regions greet until they're answered. After a failover, the new incarnation hears the next renewal within a third of `forMs`, and the handle reads whatever it missed with `readRun`, as [0009](decisions/0009-progress-is-told-to-a-ref.md) says for any gap in `seq`s. A caller that dies stops renewing, and its watch lapses: no run holds a ref to a dead caller for long.
- **Reports are at most once a watch, and at least once a caller.** A finished run reports to each watch as it arrives, so a handle that renews after missing the report hears it again.
- Sub-runs need none of this: their parent spawns them with `reportTo` and `progressTo` as now, on its own node.

### The handle

`shardRuns` returns:

```ts
interface ShardedRuns {
  /** The entity type's name. */
  readonly type: string;
  /** A ref to the run with this id, wherever it is. */
  ref(runId: string): ActorRef<RunMsg>;
  /** Starts the run, or follows it if it has started already with the same input. */
  start(runId: string, options: { input: string; limits?: RunLimits; onProgress?: (p: RunProgress) => void }): ClusterRunHandle;
  /** Follows a run started elsewhere. */
  follow(runId: string, options?: { onProgress?: (p: RunProgress) => void }): ClusterRunHandle;
  /** A decision, routed to the root of the run `decision.runId` is in. */
  decide(decision: Decision): Promise<DecideReply>;
  /** Cancels a run or a sub-run, routed to its root. */
  cancel(runId: string, reason: string): Promise<void>;
}
```

- **Routing by id.** A sub-run's id begins with its root's, `incident-4211/2.0`, so `decide` and `cancel` find the root by the id before the first `/`, and the root forwards them as it does now. Nothing is looked up.
- **Asks are retried.** Remoting is at most once, so `start`, `decide` and `cancel` are asked with a timeout and asked again, with backoff, until answered or `timeoutMs` (60 s by default, since T4) passes. Each is safe to repeat: `start` is idempotent, the first decision wins and a later one says `notWaiting`, and cancelling a finished run changes nothing. Since Troupe 1.2.1's farewell, a graceful leave loses no ask, so the retries are for kills and broken connections.
- **`done`** settles with the first report, as `startRun`'s does. Unlike `startRun`'s handle, it doesn't stop the run, which stops itself, and it never rejects because a node died: it waits for the run to come back. It rejects only if its system terminates.
- `start` with a different input than the run started with rejects `done` with a `RunConflictError`, rather than following a run that isn't the one asked for.
- `startRun` stays as it is, for a single system.

### A graceful handoff

When a node leaves, or a shard rebalances to a new node, Troupe drains each shard: every entity finishes what's in its mailbox, a persist included, and stops. A run stopped that way loses its calls in flight: a model call is made again on the next node, which costs tokens, an idempotent tool runs again, and a tool that isn't idempotent is reported to the model as interrupted ([0003](decisions/0003-unfinished-steps-retry-only-when-safe.md)). That's right for a kill, and wrong for a rolling deploy, where every node leaves in turn and every run in flight would lose its step.

So a run being handed off **finishes what it's doing first**: it starts no new step, waits for its model call and tool calls in flight, bounded by `handoffMs` (30 s by default), journals their results, and stops. Calls still going at the bound are stopped, and treated as a kill would treat them. Approval waits don't hold a handoff up: a wait is in the journal, and the next node rebuilds it. Its sub-runs drain the same way, deepest first.

This needs Troupe to tell an entity it's being handed off and wait for it to stop, which it doesn't today (open question 3).

### What Troupe needs

- **A handoff that waits for the entity.** An entity type can name a message its entities are told when their shard is handed off or their node leaves, and Troupe waits for each to stop itself, up to a bound of the type's, before it stops what's left and releases the lease. Akka calls it `handOffStopMessage`. Without one, the entity stops after its mailbox, as now. A kill, or a lease lost, never waits for anything.
- **Rehearsal for it.** A graceful leave in a plan drains with the stop message, so the invariants see what a deploy does, and Troupe's own invariants check that no entity is live in two places while one drains.

This isn't Troupe 1.2.1's farewell ([Troupe's 0052](https://github.com/Fours/troupe/blob/main/docs/decisions/0052-a-leaving-region-says-farewell.md)). That's between regions, after the drain: once a leaving region's last shard has gone, it tells its peers, and sends back whatever reaches it until they've answered, so no message sent during a leave is lost. It doesn't change the drain itself, which still stops each entity once its mailbox is empty, whatever its children are doing. The two fit together: the stop message lets an entity finish its own work before its shard goes, and the farewell keeps messages to it from being lost after.

T1 raises these with Troupe, as milestone 4's T1 did, to be designed and recorded there, in Troupe's own commits. It's a Troupe minor, 1.3.0. T2, T3 and T5 don't need it. T4 waits for the release, and the peer range moves to `^1.3.0` only if `/cluster` needs it.

Nothing else is missing, as far as this spec can tell: `remember`, entity refs, the in-memory network and shard store, Postgres for both, and Rehearsal's nodes, clients, spares, network and node faults are all public in 1.2.

### The outcomes projection

`runStarted` and `runFinished` gain the tag `steadfast.run` (exported as `RUN_TAG`), as approvals have theirs. A projection on it hears every run start and finish, across every node, in the journal's order, durably:

```ts
system.spawn(projection({ name: 'tally', persistence, tag: RUN_TAG, handle: countOutcome }), 'tally');
```

The demo's tally is that projection, so it counts every run even if the dispatcher restarts, and never asks a run anything. Tags are written with events, so journals from before this milestone have none, which the README says.

### Rehearsing runs across nodes

`rehearseRun` gains `nodes`, `clients` and `runs`:

```ts
rehearseRun({ recording, agents, nodes: 3, runs: 30, faults: { nodes: true, network: true, disks: true, clocks: true } });
```

- **The cluster.** Three hosting nodes, `node-1` to `node-3`, and one client, `dispatcher`, which hosts no shard. Each node's `setup` calls `shardRuns` for the case's root agent, on the simulated database and the incarnation's clock. Faults are Rehearsal's own, now with the network, partitions, joins of a spare node and graceful leaves, beside milestone 4's faults on models and tools.
- **Many runs a seed.** The dispatcher starts `runs` copies of the recording's tree, `<root id>-1` to `<root id>-30`, through the handle, spread over the run of the seed. The replay model answers each copy from the recording, by the id with its suffix removed.
- **Approvals** are decided by the dispatcher, through the handle's `decide`, after each request's recorded wait, retried as the handle retries.
- **The invariants:** milestone 4's eight, now over every run on every node, and:
  - Troupe's `oneLiveInstance`, over the runs, since each run is an entity
  - `reportsReach`: once the faults end, every run the dispatcher started has reported to its handle, with the outcome its journal holds
  - `failoverWithin`: a killed node's runs make progress elsewhere within the lease's length plus a bound
  - `drainsCleanly`: no call is interrupted or repeated by a graceful leave, unless it ran past `handoffMs` (needs T4)
- **Past the lease's margin,** a paused node can wake and act once more after its runs have moved, as Troupe's [0029](https://github.com/Fours/troupe/blob/main/docs/decisions/0029-a-shard-is-owned-by-whoever-holds-its-lease.md) says. Its next write fails the journal's sequence check. A model call it started before the check is a repeated call, reported in `expected` with why, apart from the violations. A tool it started is the case the invariants exist for: `atMostOnceEffects` must still hold for tools that aren't idempotent, since the new owner reports them as interrupted rather than running them, and rehearsal proves it.
- **Planted bugs,** each found within 500 seeds by the invariant named for it: `forget-runs` (the type isn't remembered, so a killed node's runs wait for a message: `failoverWithin`, since a handle's renewal is a message that wakes the run, so it still finishes, only late), `no-renewal` (the handle never renews its watch, so a report sent before a failover is the only one: `reportsReach`), `start-again` (a `start` to a run with events journals `runStarted` again: `journalFolds`), and `drop-on-handoff` (the stop message stops the run at once: `drainsCleanly`).
- **Seeds in CI:** each example case on 200 seeds of three nodes and 30 runs, and each new plant on 500, if T5 measures them adding under two minutes, as milestone 4 agreed. `npm run rehearse -- --nodes 3` runs more on demand. T5 measured more than that, so CI runs fewer (see T5's notes).

### Real processes

`examples/cluster/` is a node and a dispatcher, configured by environment, on TCP and Postgres, on real time, against `dist/`:

- **Each node** joins the cluster and calls `shardRuns` for the incident-triage agent, on a scripted model paced on the node's own clock, one to four seconds a call. Its pager is a Postgres table, keyed by idempotency key, so a page that went out twice is a row with a count of two, whichever node sent it.
- **The dispatcher** hosts nothing. It starts runs through the handle, approves pages as an on-call bot, and keeps the tally as the outcomes projection.
- **`npm run test:cluster`** starts Postgres's schema, three nodes and the dispatcher as processes, starts 1,000 runs, kills a node with `kill -9` while a third of them are in flight, and checks: every run finished `completed`, no page went out twice, every run's incarnations, read back from its journal, never overlap, and the killed node's runs resumed within 15 s on Troupe's default leases. A second case stops a node gracefully and checks no call was interrupted or repeated (after T4). It runs on timings a tenth of the defaults in CI, as Troupe's does, in a job with a Postgres service.
- **The numbers,** recorded on Node 22, 24 and 26, in the record's Evidence and the README: how long a killed node's runs take to resume, at the median and at worst over 20 kills; how many runs a node resumes a second after a failover, which Troupe's journal-wide lock on Postgres appends ([Troupe's 0016](https://github.com/Fours/troupe/blob/main/docs/decisions/0016-postgres-appends-take-a-journal-lock.md)) may bound; the calls a kill repeats, against the calls in flight; and starting runs, a second, from one dispatcher.
- **Docker Compose:** `docker-compose.cluster.yml` runs Postgres, `node-1` to `node-3` and `dispatcher` from `examples/cluster/`. `npm run cluster:up` builds and starts it, and follows the narrated log. The README walks through the demo: kill, restart, stop.

### The cluster page

A fourth page on the demo site, `/cluster/`, as Troupe's `/cluster/` is, on the same in-memory network and shard store, driven from animation frames on one `ManualScheduler`, with leases and membership scaled down so a failover takes seconds at 1×:

- Three nodes in the page, each run a dot on the node it's on, coloured by what it's doing: waiting on the model, on a tool, on a person, or finished. 300 runs of incident 4211's recording, started in waves.
- Buttons: *Kill a node*, *Restart it*, *Add a node* (up to five), *Leave gracefully*. A killed node's dots go grey, then, a lease later, move to the other nodes and carry on.
- A counter of what the kill cost: calls repeated, calls interrupted, pages sent twice (always none).
- Clicking a run opens it in milestone 3's run view, from its journal, wherever it is now, with each incarnation's node marked on its timeline.
- Words first, as on the other pages. It works on a phone, one panel at a time.

The write-up gains a section, "Many runs across nodes", after "Evals on replay", citing each new record and Troupe's 0026, 0029 to 0031 and 0042.

### Layout and build

```
src/cluster/           /cluster: shardRuns, the handle, the watch, the handoff drain
src/evals/             rehearseRun's nodes, clients and runs, and the new invariants
examples/cluster/      a node and a dispatcher, the pager table, `test:cluster`
docker-compose.cluster.yml
demo/cluster/          the cluster page, a fourth Vite entry
```

- `/cluster` imports Troupe's `/cluster`. The main entry, `/testkit` and the adapters load neither, which `test/package.test.ts` checks, as it does for `/evals` and Rehearsal.
- `/cluster` is runtime-agnostic, as Troupe's is: the in-memory network runs in a browser. TCP and Postgres come from Troupe's own entry points, in the example.
- `pg` is a dev dependency, for the example and `test:cluster`. Steadfast still has no runtime dependencies besides Troupe.
- `src/`'s 90% line threshold covers `src/cluster/`.

## Tasks

Do these in order, except T1, which runs in Troupe alongside T2 and T3. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. Troupe: a handoff that waits for the entity | Done | 1378ce0 |
| T2. Runs as sharded entities | Done | 16c66c3 |
| T3. Following a run on a cluster, and the handle | Done | bcc4e3a |
| T4. A graceful handoff | Done | efb54b4 |
| T5. Rehearsing runs across nodes, and planted bugs | Done | ae8de0f |
| T6. Real processes, the numbers and the Docker demo | Done | 363cc25 |
| T7. The cluster page and the write-up | Done | 7ec59dc |
| T8. 0.4.0 | Done | 4037f93 |

### T1. Troupe: a handoff that waits for the entity

- Raise "What Troupe needs" with Troupe, as a section in Troupe's open work, designed and recorded there, in Troupe's own commits
- Once Troupe releases it, move Steadfast's Troupe dev dependency to that release, and note here what shape it took

**Done when:**

- [x] Troupe has released a version in which an entity type can name a message its entities are told on a handoff or a leave, and a bound Troupe waits for them to stop
- [x] Rehearsal's graceful leaves drain with it, and Troupe's invariants hold
- [x] Steadfast's dev dependency is on that release, and lint, typecheck and test pass on it

Notes from T1:

- Troupe 1.3.0 (2026-12-01, tag `v1.3.0` on Troupe's `0368ec2`, with provenance) adds it, recorded in [Troupe's 0053](https://github.com/Fours/troupe/blob/main/docs/decisions/0053-a-handoff-can-wait-for-the-entity.md), Accepted. Steadfast's dev dependency is `^1.3.0`. The peer range stays `^1.2.0` until `/cluster` needs it (T4).
- **The option:** `EntityTypeOptions.handoff: { message, waitMs }`. On a drain, by a rebalance or a graceful leave, each entity is told `message`, after what's already in its mailbox, and the shard waits for it to stop itself (`ctx.stop()`), for `waitMs` at most, 10,000 by default. An entity still running then stops once its mailbox is empty, as without the option, which cuts off what it has in flight as a kill would, and the shard logs a warning. Only then is the lease released, and the lease is renewed while the shard waits. T4's run sets `waitMs` from `handoffMs` plus a margin, so its own bound fires first.
- **Never waits:** a lost lease, a downed node, a kill. Passivation doesn't use the message, and `remember` types can't passivate anyway.
- **The message** must be JSON plus refs, which `sharding.init` checks with a `TypeError`. Each entity gets a decoded copy of its own. The type's `schema` doesn't check it.
- **Remembered:** an entity that stops when told isn't forgotten, so a run stopped by a handoff starts on the shard's next node without a message. One that stops itself for another reason is still forgotten, as a finished run will be.
- **Messages during the wait** are held for the entity's next incarnation, on the next node, since the region holds a shard's messages from the start of its handoff. A `decide` or `cancel` sent while a run drains waits up to `waitMs`, so the handle's ask timeouts allow for it (T3).
- **Rehearsal** needed no change: a graceful leave in a plan calls `cluster.leave()`, which drains with the message. Troupe's `test/rehearsal/handoff-message.test.ts` checks that jobs in flight on a leaving node finish there, that Troupe's invariants hold with every node and network fault, and that `oneLiveInstance` sees the drain window.
- **Found on the way, not from T1:** on 500 seeds with every fault, Troupe's seed 138 fails `failoverWithin`: a remembered entity's shard isn't taken by another node within the bound after a kill 3.2 s in, when the killed node restarts as the shard's desired owner. It fails the same way without the handoff option. T2 and T5 depend on remembered runs failing over, so it's raised with Troupe apart from this task.

### T2. Runs as sharded entities

Write 0020, Proposed.

- `src/cluster/`, the `/cluster` entry point, and `shardRuns` with `ref`
- `start` as a message with the input, `input` optional in `agent.run`, and a run that's cancelled before it starts
- Remembered runs, and a finished run that stops itself
- `RUN_TAG` on `runStarted` and `runFinished`

**Done when** tests cover, on three in-memory nodes on one `ManualScheduler`:

- [x] A run started on one node through its ref finishes with the same journal as the same run on a single system, but for timestamps
- [x] Killing the node a run is on, mid-step, resumes it on another node from its journal, with no message sent to it, and it finishes as it would have
- [x] A run with sub-runs and a pending approval, killed mid-tree, resumes with the whole tree on one other node, and the approval decided after the kill goes through
- [x] `start` is idempotent: sent twice, it journals one `runStarted`, and a second with another input replies `alreadyStarted` with `sameInput: false`
- [x] A finished run stops itself and is forgotten, and a `status` to it later answers `finished`
- [x] `shardRuns` throws at once for a run id that isn't an actor name, and a bad option
- [x] A projection on `RUN_TAG` counts every run's outcome across the nodes
- [x] The main entry and `/testkit` load no Troupe cluster code

Notes from T2:

- **Where it is:** `src/cluster/shard-runs.ts`, the `/cluster` entry point, with `shardRuns(cluster, agent, { type?, shardCount?, host?, idleMs? })` returning `type` and `ref`. Recorded in [0020](decisions/0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md), Proposed. The run's own changes are in `src/run/actor.ts`: `start` with its input, limits and reply, the `idle` message, and `RUN_TAG`. A sharded run is `runActor` with an internal `sharded` option, so `agent.run`'s public options gained nothing but an optional `input`.
- **Implementation answers** (approved before T2 began): `RUN_TAG` is on every run's `runStarted` and `runFinished`, sub-runs included, and a tally of roots tells them apart by stream id. A cancel before `start` journals `runFinished` alone only for a run with no input. One spawned with `input` journals `runStarted` with it, as before. Stopping once finished, and when idle, is for sharded runs only. `idleMs` is a `shardRuns` option, 60,000 by default.
- **A `start` from elsewhere is checked** as `agent.run` checks its options, sharing `checkLimits`. One that fails is dropped with a warning and no reply, as a message that fails a schema is.
- **A finished run stops by telling itself `idle`,** not in place, so a `status` held while it recovered is answered before it stops. The `idle` handler stops only a sharded run that's new, or finished and not closing sub-runs, so an `idle` from anyone else can't stop a run that's working.
- **`/cluster` imports only Troupe's types** from `@kylewillett/troupe/cluster`: the caller's `Cluster` brings the code. So the package test checks that the main entry, `/testkit` and the adapters load no Troupe cluster code, with `/evals`, which loads it through Rehearsal, as the check's control.
- **`journalFolds` accepts a journal of one `runFinished` `cancelled`,** a run cancelled before anyone started it. Any other journal still has to start with `runStarted`.
- **The tests' cluster** is `test/helpers/cluster.ts`: three systems on one `ManualScheduler`, with the loop from Troupe's `ManualScheduler` TSDoc, an in-memory network, shard store and journal, and leases a tenth of the defaults. A kill cuts the node off from the store and the journal, kills its address and terminates what's left of its system, as Troupe's own helper does. Only Troupe's public entry points are used.
- **A message sent to a run just after its node is killed can go to the dead node and be lost,** since remoting is at most once. The approval test sends its `decide` once the tree is back. The handle's retried asks are T3's.
- **No test restarts a killed node,** which would meet Troupe's seed 138 gap (T1's notes). T5's rehearsal will, so it needs that fixed first.

### T3. Following a run on a cluster, and the handle

Write 0021, Proposed.

- `watch`, its renewal and lapse, and `resumed` for a new watch
- `start`, `follow`, `decide` and `cancel` on the handle, with retried asks and routing by root id

**Done when** tests cover:

- [x] A handle on a node that hosts nothing hears every `journaled` event of a run on another node, in order, across a failover, with any gap filled from the journal
- [x] `done` settles once, with the run's report, when the report sent before a failover was lost
- [x] A watch that isn't renewed lapses, and the run holds no ref to it afterwards
- [x] `decide` and `cancel` for a sub-run reach it through its root, and a `decide` whose reply was lost, asked again, replies `notWaiting` without deciding twice
- [x] Every message the handle sends survives the wire's JSON check, on its own node too
- [x] `start` with a different input than the run's rejects `done` with `RunConflictError`

Notes from T3:

- **Troupe 1.4.0 first.** The handle spawns actors on the caller's node, and Troupe's `Cluster` didn't name its system, so `shardRuns` would have had to take a system and a cluster that must match. Troupe 1.4.0 (2026-12-01, tag `v1.4.0` on Troupe's `3768a2d`, with provenance) adds `Cluster.system`, recorded in [Troupe's 0054](https://github.com/Fours/troupe/blob/main/docs/decisions/0054-a-cluster-names-its-system.md). `shardRuns(cluster, agent, options)` keeps its signature, and refuses a cluster without a system. The peer range and the dev dependency are `^1.4.0`, which T4's handoff option is in too.
- **Where it is:** `src/run/watchers.ts`, the run's `watchers` child; `src/cluster/follow.ts`, the follower and `RunConflictError`; `src/cluster/ask-again.ts`, the retried ask; and `start`, `follow`, `decide` and `cancel` in `src/cluster/shard-runs.ts`, with `watchMs` and `timeoutMs` options, 30,000 each by default. Recorded in [0021](decisions/0021-callers-follow-a-run-by-a-watch-they-renew.md), Proposed.
- **Implementation answers** (recommended in T3's plan, and not changed): gaps are filled for every run of the tree, a sub-run's stream found among the agents under the root's delegations; a new watch's `resumed` carries the last seq the incarnation has told, not the one it recovered to; `timeoutMs` stays at 30 s, to be looked at again in T4 against `handoffMs`.
- **`cancel` gained a reply,** `CancelReply`: `{ ok: true }` once it's journaled, or `finished` or `unknownRun`, from the run it's for. The handle needs an answer to ask again until.
- **A sharded run's listeners are its watches.** Its spawn's `reportTo` and `progressTo` are unused, since sharding spawns it with none, and T2's two tests of a sharded run on one system now watch it. A run that isn't sharded ignores `watch`, with a warning.
- **An idle run closes its watchers first,** and stops once they've stopped, so the watch that woke a finished run hears its report before the run goes.
- **A `decide` asked again after its sub-run has finished** is answered `unknownRun` by the root, not `notWaiting`: the sub-run isn't live to say so. The test holds the sub-run's tool open so the retry reaches it. Either answer means this ask decided nothing, and the journal says what did.
- **A `start` nobody answers within `timeoutMs` rejects `done`,** since the run may never have heard of it, and calling `start` again is safe. Otherwise `done` waits through failovers.
- **Frames in tests.** `test/helpers/cluster.ts` gained `drop(filter)`, which loses the frames a node sends that the filter picks. A message to an entity crosses the wire as JSON text inside the frame, so a filter for one matches its escaped quotes.
- **Broken to prove the tests fail:** no renewal, no report on a watch to a finished run, watches that never lapse, no gap filled from the journal, an idle run that stops at once, asks that aren't asked again, and a new watch that hears no `resumed`. Each fails at least one test.

### T4. A graceful handoff

Write 0022, Proposed. Needs T1's release.

- The run's stop message, the drain of its calls in flight and its sub-runs, and `handoffMs`

**Done when** tests cover:

- [x] A node that leaves while runs are calling the model and tools hands them off with no call repeated or interrupted, and each finishes as it would have
- [x] A call still going at `handoffMs` is stopped, and treated as a kill would treat it
- [x] An approval wait doesn't hold up a handoff, and is decided on the next node
- [x] Rebalancing to a new node drains the same way
- [x] A kill during a drain is a kill: the runs resume elsewhere from their journals

Notes from T4:

- **Where it is:** the `handoff` and `handoffTimedOut` messages in `src/run/actor.ts`, and `handoffMs` in `shardRuns`, 30,000 by default, with Troupe's `waitMs` 5,000 longer so the run's bound fires first. Recorded in [0022](decisions/0022-a-run-being-handed-off-finishes-its-calls-in-flight.md), Proposed. The peer range stays `^1.4.0`, which has 1.3.0's handoff option.
- **Implementation answers** (recommended in T4's plan, and not changed): the handle's `timeoutMs` defaults to 60,000, up from 30,000, since Troupe holds asks to a draining run for up to `waitMs`; the margin over `handoffMs` is a fixed 5,000, not an option; a child waiting out a retry's backoff counts as in flight.
- **Being handed off is held beside the state,** for the incarnation, not in a timer as `closing` is: a fired timer is no longer active, so a result queued ahead of the bound's message would start the next step.
- **The run checks whether it can go through its mailbox,** each time a watched child stops, not in `onSignal`, so a result a child told before it stopped is journaled first.
- **Sub-runs get `handoffMs` from their root,** and drain the same way when the root tells them.
- **A run restarted mid-drain stops once it has recovered,** starting nothing. Breaking that branch fails nothing, since the check a stopped child queued survives the restart and does the same, so the branch is for a restart with no check queued.
- **The tests' cluster** gained `addNode(name)`, for the rebalance. Hold points are handed out per node in turn, as runs first call the model there, so the leaving node holds runs at every point wherever sharding puts them.
- **Broken to prove the tests fail:** `act` starting steps while handed off, stopping as soon as `handoff` arrives, not telling sub-runs, a bound that never fires, and no check when a child stops. Each fails at least one test.

### T5. Rehearsing runs across nodes, and planted bugs

Write 0023, Proposed.

- `rehearseRun`'s `nodes`, `clients` and `runs`, the dispatcher, and the copies of a recording
- `reportsReach`, `failoverWithin` and `drainsCleanly`, and Troupe's `oneLiveInstance` over runs
- The new plants, and `npm run rehearse -- --nodes 3`

**Done when:**

- [x] The example's recorded cases hold on 200 seeds each of three nodes and 30 runs, with every fault kind, Rehearsal's and Steadfast's, drawn at least once across them
- [x] Each new planted bug is found within 500 seeds by the invariant named for it, and its shrunk plan replays from its line and breaks the same invariant
- [x] Milestone 4's one-node scenarios and plants still pass, unchanged but for `nodes: 1`
- [x] A seed's run replayed from its line gives the same history, byte for byte, and `determinismEvery` finds no difference over 200 seeds
- [x] A paused node that wakes past its lease never runs a tool that isn't idempotent a second time, and its repeated model calls are counted as expected
- [x] Each new invariant fails on a hand-made history that breaks it, in a unit test of its own

Notes from T5:

- **Where it is:** `rehearseRun`'s `nodes` and `runs` in `src/evals/rehearse-run.ts`; the hosts, the spare and the dispatcher in `src/evals/rehearse-cluster.ts`; the recorded tree as each node rebuilds it, shared by one node and many, in `src/evals/rehearsal-world.ts`; the invariants for a cluster in `src/evals/cluster-invariants.ts`, exported by name as `CLUSTER_INVARIANTS`; and readings of the history they share in `src/evals/history.ts`. Recorded in [0023](decisions/0023-runs-are-rehearsed-on-three-nodes.md), Proposed.
- **Implementation answers** (recommended in T5's plan, and not changed): `nodes` defaults to 1, which is milestone 4's single system, byte for byte; `runs` defaults to 30 and needs `nodes` of 2 or more; there's no `clients` option, and a cluster always has one dispatcher; `faults.network` is a fourth group, on by default on a cluster and refused on one node; `forget-runs` is found by `failoverWithin` (open question 2 of the plan); and CI runs fewer seeds than 200 a case, as below.
- **Seeds in CI.** At 200 seeds a case, the cluster's cases added about 160 s of test time on an Apple M5 Pro, against 44 s for the whole suite on T4's CI, so CI runs 25 seeds of approved and denied and 10 of timed-out, whose approval waits ten minutes, each case in a file of its own so they run side by side. The plants keep 500 seeds, since each hunt stops when it finds its bug. CI's runners took five times as long as the M5 Pro under coverage, and 50, 50 and 20 seeds with every plant in one file took T5's first push past the plants' 120 s timeout, so `forget-runs`, which only a kill can show, is hunted in CI on plans of kills alone, in a file of its own, where seed 50 finds it. Each hunt shrinks for at most 30 runs, since shrinking reruns whole seeds of 30 runs, and every test of a cluster has a timeout of its own, since Node 22's coverage run took the byte-for-byte replay past vitest's 5 s default. 0023's Evidence has the full run, 200 seeds a case and the plants on 500, from `npm run rehearse -- --nodes 3`.
- **A copy is answered from the recording** by its id with its suffix removed, and its requests are compared with its own root id written as the recorded root's, wherever a tool result carries it: the pager's page id is its idempotency key, which has the run id in it.
- **Found by the rehearsal, and fixed:** a handle's read of the journal, filling a gap, had no timeout, so one whose answer the database lost held the follower for good, which Rehearsal reports as a stall. A read now counts as failed after 5,000 ms and is read again ([0021](decisions/0021-callers-follow-a-run-by-a-watch-they-renew.md), updated). And the dispatcher, which a cluster can down and restart like any node, starts each copy at a time from the run's start, not its own, so a restarted dispatcher follows the copies already due rather than starting them late.
- **`drainsCleanly` judges a call only if its run was live on the node as the leave began.** Denied's seed 164 lost node-1's leases in a disk hang, which stopped its runs and their calls 1.7 s before the node left: no drain could have kept those.
- **A paused node that wakes past its lease** acts once it wakes, on runs that haven't moved, and in 100 seeds of long pauses alone, none made a call a run on another node had made already: its leases had lapsed before it acted. So a repeated call counted as expected is shown on a hand-made history, and the rehearsal shows that no page goes out twice.
- **Troupe's seed 138 gap** (T1's notes) didn't show: `failoverWithin` held on every case's 200 seeds, with kills and restarts of the shards' desired owners among them.
- **Broken to prove the tests fail:** no timeout on the follower's reads, a copy compared with its own ids, no check for a second `runStarted`, a woken node's call never expected, every overlap expected, every drain excused, a drain judging runs that had stopped before it, a report that disagrees with its journal passing, and the dispatcher's times from its own start. Each fails at least one test.

### T6. Real processes, the numbers and the Docker demo

Write 0024, Proposed.

- `examples/cluster/`, the pager table, `npm run test:cluster` and its CI job with Postgres
- The numbers, on Node 22, 24 and 26
- `docker-compose.cluster.yml` and `npm run cluster:up`

**Done when:**

- [x] Three node processes and a dispatcher on TCP and Postgres run 1,000 runs, and `kill -9` of one brings its runs back on the others within 15 s with the default leases, with every run `completed` and no page sent twice
- [x] Over 20 kills, no run's incarnations overlap in its journal, and no `JournalConflictError` is logged but those the records say a paused node can cause
- [x] Stopping a node gracefully repeats and interrupts no call (after T4)
- [x] The numbers are in 0024's Evidence and the README, with how they were measured
- [x] `npm run cluster:up` runs the demo as the Outcome says, and the README walks through it

Notes from T6:

- **Where it is:** the node, the dispatcher, the paced models, the example's tables, the journal tap and the narrator in `examples/cluster/`, with its Dockerfile; the harness and the two tests on real processes in `test/multiprocess/`, run by `npm run test:cluster` on `vitest.multiprocess.config.ts`; their pure parts' unit tests in `test/cluster-example/`, which `npm test` runs; `scripts/cluster-numbers.ts` and `scripts/cluster-smoke.ts`; and `docker-compose.cluster.yml` for the demo, beside `docker-compose.test.yml`, the tests' Postgres on port 5441, so it can run beside Troupe's on 5440. Recorded in [0024](decisions/0024-what-failover-costs-measured-with-real-processes-on-postgres.md), Proposed.
- **Implementation answers** (recommended in T6's plan, and not changed): CI runs `test:cluster` on the default timings, not a tenth of them as open question 6 expected, since the 15 s the Done-when promises is a claim about the defaults and the test fits CI's time on them; `npm run cluster:smoke` checks the Docker demo end to end, in a CI job of its own; each node tags what it appends with its incarnation, through a wrapper on its persistence, so overlaps are read from the journal rather than from logs a kill can cut short; the on-call bot decides from the handle's progress, not from a projection on `APPROVAL_TAG`; and the numbers are 20 kills of 1,000 runs on each Node line, about an hour in all.
- **The incident example's tools** gained a `sendPage` hook and pass the idempotency key to `before`, so the cluster's pager is a table keyed by it, wherever the page is sent from. Nothing else in the example changed.
- **The models answer by step,** not in order: a node that takes over a run mid-step makes the call again and gets the same answer, at the same pace, drawn from a hash of the agent, the run and the step on the node's own timers.
- **The numbers:** failover a median of 8.6 to 9.7 s across Node 22, 24 and 26, and 11.5 s at worst over 60 kills; the killed node's runs back within a median of 0.4 s of each other; about 620 model calls started in the busiest second after a kill; and the calls made again were those in flight plus about 1%, answered but not yet journaled. So no limiter on model calls yet (open question 5). 0024's Evidence has the full table.
- **A dispatcher started again on the same schema** counted the outcomes of earlier rounds and summed up too soon, which `cluster:numbers` showed on its second round: its summary now waits for its own runs' outcomes.
- **No node was paused,** so no `JournalConflictError` was expected, and none was logged. Pauses are rehearsed (T5). Nothing that Troupe lacks turned up.
- **Broken to prove the tests fail:** a run stopping as soon as its handoff arrives, which fails the graceful test on real processes; the journal tap switched off, which fails the failover test's check of every stream; and in the unit tests, the overlap check ignoring an incarnation that writes again, and ignoring gaps in `seq`, the tap adding no tag, the models answering every step with the first answer, and the narrator calling every move a handoff. Each fails at least one test.

### T7. The cluster page and the write-up

Accept 0020 to 0024 with their evidence.

- `demo/cluster/`, the nodes, the dots, the buttons, the counter and the run view on a run's journal
- The write-up's "Many runs across nodes", and the site bar's link to `/cluster/`

**Done when:**

- [x] The page runs 300 runs on three nodes in Chromium, with the page responsive throughout, as milestone 3's frame budget measures it
- [x] Killing a node moves its runs to the others a lease later, and each carries on, with the counter showing what the kill cost
- [x] A graceful leave moves runs with nothing repeated or interrupted
- [x] Clicking a run opens it in the run view, with each incarnation's node marked
- [x] The write-up cites 0020 to 0024, which `test/demo/records.test.ts` checks, and the page works at 375 px with nothing scrolling sideways
- [x] Playwright covers the page, and the deployed site passes the suite
- [x] Someone non-technical can say what the page shows without help (you check this)

Notes from T7:

- **Where it is:** the cluster, its models and tools, the ledger behind the counter and the page's words in `demo/src/cluster/domain/`, the hook and the page beside them, and `demo/cluster/index.html`, a fourth Vite entry. The run view's `RunTimeline` takes optional marks, which the page uses for each incarnation's node. Recorded in [0025](decisions/0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal.md), Accepted, beside 0020 to 0024, now Accepted with T7's evidence.
- **Implementation answers** (recommended in T7's plan): the incident's scripted models, paced by step as the Docker demo's are, rather than replaying the recording's JSON, so a call made again after a failover gets the same answer; an on-call bot approves the pages; and the last box was your check, done on 2026-12-01.
- **No worker, after all.** The plan put the nodes in a worker, as the evals page's seeds are, on the guess that a hundred runs recovering at once would break the frame budget. It was built that way and passed, and then the same cluster measured on the main thread had no long frame through a kill at 4×, even with Chromium's CPU slowed 6×, since the driven clock does its work one event-loop turn at a time. So the nodes run in the page, as Troupe's do, with no message protocol (0025).
- **Placement is luck with few shards.** The default type on 30 shards put 172 of the 300 runs on node 1 and 36 on node 3. Troupe's rendezvous hashing is even over a thousand shards, so it's the sample, not a gap in Troupe. The page uses the type `incident-runs` on 60 shards, which puts 100, 101 and 99 on the three nodes.
- **The first wave waits** until every node sees every other up, so no shard is taken by whichever node the dispatcher knew of first.
- **The write-up's** "Many runs across nodes" is the story "What's next" told in T6, moved after "Evals on replay" and given Troupe's 0026, 0029 to 0031 and 0042, and the page. "What's next" now says 1.0 follows a milestone of its own. The summary gained a paragraph and a link.
- **Deployed** on 2026-12-01: `E2E_BASE_URL=https://steadfast.kylewillett.com/ npx playwright test` passed all 37 tests against the live site, the cluster page's frame budget among them.
- **Broken to prove the tests fail:** the ledger not cutting off a killed node's calls, a node's journal tap noting no change of writer, and the drain's bound cut to 1 ms, which fails the leave, the restart and the added nodes. Each fails at least one test.

### T8. 0.4.0

- `/cluster` in the export lists, the changelog, and `check:package`
- The README's "Runs across nodes", with a quick start on three in-memory nodes that the smoke test runs

**Done when:**

- [x] `test/package.test.ts` lists `/cluster`'s exports, and checks that only `/evals`, through Rehearsal, loads Troupe's cluster code: the main entry, `/testkit` and the adapters load none, and `/cluster` only its types (reworded in T8's plan: `/cluster` takes the caller's `Cluster`, so it never needed Troupe's cluster code at runtime)
- [x] `check:package` and the smoke test pass from a tarball on Node 22, 24 and 26, with the new quick start
- [x] CI passes on the lowest Troupe in the peer range and on the locked one
- [x] After your approval in chat, `v0.4.0` is tagged and published with provenance, and the quick start works from npm

Notes from T8:

- **Where it is:** the README's "Runs across nodes" gained a quick start and a list of the API, citing 0020 to 0023, before the Docker demo. `scripts/smoke.sh` runs it as a third quick start, `test/readme.test.ts` type-checks it with the rest, and `test/package.test.ts`'s check of Troupe's cluster code now covers `/cluster` too. The version is 0.4.0 in `package.json` and `src/version.ts`, and the changelog has its entry. No decision record: nothing here is a new choice, and 0014 covers the release.
- **Implementation answers** (recommended in T8's plan): the quick start shows a graceful leave, not a kill, since a kill in one process means cutting a node off from the shared store and journal too, as the cluster page does, which is too much for a quick start. The Docker demo and the page show the kill. It prints only `30 of 30 completed`, since which runs land on which node changes with each start's member uids.
- **Two defaults slow a quick start in one process,** and it sets both, with a comment on each: the first seed waits `seedTimeoutMs`, 5 s, before it forms the cluster, and a handle hears a run that moved only when it renews its watch, every third of `watchMs`, 10 s. Without them it took 15 s, with them about a second. The second is 0021 as designed. A run being handed off could tell its watchers it's moving, so they renew at once rather than up to a third of `watchMs` later. Nothing in this milestone needs it, so it's only noted here.
- **Released** on 2026-12-01, after your approval in chat: `v0.4.0` on `4037f93`, whose CI passed every job, and whose release run passed them again and published with provenance. Troupe's lowest version in the peer range is its locked one, 1.4.0, so CI's two Troupe jobs ran the same version. 0.4.0 was on npm as `latest` about 75 s after the publish, and `npm run smoke -- 0.4.0` passed all three quick starts on Node 22, 24 and 26.
- **Broken to prove the tests fail:** `/cluster` importing a value from Troupe's `/cluster`, which fails `test/package.test.ts`'s check.

## Definition of done

- [x] T1 to T8 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `coverage` and `build` all pass, locally and in CI, and so do the Playwright job, `check:package`, `example:eval` and `test:cluster`.
- [x] Line coverage is at least 90% for `src/`.
- [x] There are no runtime dependencies besides the Troupe peer, and both adapters' SDKs are optional peers.
- [x] `src/` builds with no Node types and imports no Node built-ins, `/cluster` included.
- [x] No test calls a real model.
- [x] `@kylewillett/steadfast` 0.4.0 is on npm with provenance, and `/cluster/` is live.
- [x] Records 0020 to 0024 are Accepted, each with its evidence.

## Decision records

This milestone adds these, as Proposed, and accepts them once their tests pass. Read [0001](decisions/0001-a-run-is-a-persistent-actor.md), [0003](decisions/0003-unfinished-steps-retry-only-when-safe.md), [0006](decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md), [0009](decisions/0009-progress-is-told-to-a-ref.md) and [0017](decisions/0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md) first, and Troupe's 0025, 0026, 0029 to 0031, 0042 and 0049, since these build on them.

| # | Decision | Task |
| --- | --- | --- |
| 0020 | A run on a cluster is a remembered sharded entity named by its run id, started by a message, with its sub-runs as its children | T2, Accepted in T7 |
| 0021 | Callers follow a run by a watch they renew, so its next incarnation finds them, and gaps are filled from the journal | T3, Accepted in T7 |
| 0022 | A run being handed off finishes its calls in flight, up to a bound, before it moves | T4, Accepted in T7 |
| 0023 | Runs are rehearsed on three nodes, with milestone 4's invariants over every run and new ones for the cluster | T5, Accepted in T7 |
| 0024 | What failover costs, measured with real processes on Postgres | T6, Accepted in T7 |

If the design changes during implementation, update the record in the same commit.

## Open questions

1. **Where a run's sub-runs live.** Options:
   - (a) Children of their run, as now ([0006](decisions/0006-a-sub-agent-is-a-child-run-that-resumes.md)). A tree lives on its root's node and moves with it. Reports and decisions between a parent and its sub-runs stay local, so nothing between them can be lost, and nothing in milestones 2 to 4 changes. A big tree can't spread out.
   - (b) Entities of their own, of their agent's type, placed by their own ids. A tree spreads across nodes. But a sub-run's report to its parent crosses the wire at most once, so a parent would have to re-ask a sub-run that went quiet, and a sub-run's id would need encoding, since `/` isn't allowed in an entity id.

   Recommendation: (a). A tree's sub-runs mostly wait on models, so one node holds a tree easily, and (a) keeps every guarantee milestone 2 proved.

   *Answer (spec review, 2026-12-01): Children of their run. A tree lives on its root's node and moves with it.*

2. **How callers hear a run on a cluster.** Options:
   - (a) A watch the caller renews, held in memory, as above, with gaps filled from the journal.
   - (b) Callers read outcomes and progress only from the journal: a projection on a tag, or `readRun` on a poll.
   - (c) Callers poll `status`.

   Recommendation: (a), with the outcomes projection beside it for anything that must count every run. (a) keeps progress live, as [0009](decisions/0009-progress-is-told-to-a-ref.md) designed it, and a projection gives durable counts with no polling of runs. (b) alone loses streamed text, which is never journaled. (c) costs a message per run per poll, across thousands of runs.

   *Answer (spec review, 2026-12-01): a watch the caller renews, with gaps filled from the journal, and the outcomes projection on `steadfast.run` beside it.*

3. **A graceful handoff.** Options:
   - (a) Troupe adds a handoff stop message and a bound, as "What Troupe needs" says, and a run drains its calls in flight before it moves.
   - (b) No change to Troupe: a leave stops each run after its mailbox, and its calls in flight are repeated or interrupted, as after a kill.
   - (c) Steadfast drains its runs itself before calling `cluster.leave()`, by telling each one to finish its step.

   Recommendation: (a). (b) makes every rolling deploy interrupt every tool that isn't idempotent and repeat every model call in flight, which is the thing a durable runtime is for. (c) covers a leave but not a rebalance, which Troupe starts on its own, and works around Troupe, which AGENTS.md rules out. Akka has had (a) for years, so it's a known shape.

   *Answer (spec review, 2026-12-01): (a). Troupe adds a handoff stop message and a bound, and a run drains its calls in flight before it moves. It's distinct from Troupe 1.2.1's farewell ([Troupe's 0052](https://github.com/Fours/troupe/blob/main/docs/decisions/0052-a-leaving-region-says-farewell.md)), which keeps messages from being lost after the drain, not work in flight during it.*

4. **Run ids on a cluster.** An entity id must be an actor name, at most 64 characters. Options: refuse any other root run id at once, as above; or map run ids to entity ids, with a hash for long ones. Recommendation: refuse. A mapped id is one more thing a reader must know to find a run, and a run id is the caller's choice, so they can choose one that fits.

   *Answer (spec review, 2026-12-01): refuse, with a `TypeError` at once.*

5. **A storm of model calls after a failover.** A node that takes over a third of 3,000 runs calls the model for each one that was waiting on it, at once. Options: a limit on model calls in flight per node, as a model wrapper; or rely on what's there, retries with backoff and `retry-after` ([Troupe's 0041](https://github.com/Fours/troupe/blob/main/docs/decisions/0041-a-failure-can-raise-its-backoff-delay.md)). Recommendation: measure first. T6 records the calls a failover starts at once, and a limiter is a small wrapper a later milestone can add if real providers' rate limits ask for it.

   *Answer (spec review, 2026-12-01): measure first. T6 records the calls a failover starts at once, and a limiter waits for the numbers.*

6. **Postgres in Steadfast's CI.** `test:cluster` needs Postgres. Options: a CI job with a Postgres service, as Troupe's; or `test:cluster` on demand only. Recommendation: a CI job on every push. Failover is this milestone's claim, and Troupe's job shows it runs in under two minutes at a tenth of the timings.

   *Answer (spec review, 2026-12-01): a CI job with a Postgres service, on every push.*

7. **The demo.** Options: Docker Compose and the site's `/cluster/` page, as above; or the page only. Recommendation: both, as Troupe did. The page is what a reviewer will open. The Compose demo is the proof on real processes and Postgres, for anyone who asks whether the page is a simulation, which it is.

   *Answer (spec review, 2026-12-01): both: `npm run cluster:up` in Docker Compose, and the `/cluster/` page.*

8. **The version.** This is the roadmap's last milestone, and milestone 4 put 1.0 after it. Options: 0.4.0 now, and 1.0 after an API review and hardening of its own, as Troupe's milestone 6 was; or 1.0.0 at the end of this milestone. Recommendation: 0.4.0. `/cluster` is new, and a 1.0 should follow a review of every entry point together, not a milestone's worth of new API. The roadmap gains a sixth milestone for it when this one is done.

   *Answer (spec review, 2026-12-01): 0.4.0. 1.0 comes after a milestone 6 of its own, an API review and hardening of every entry point, which the roadmap gains when this one is done.*

9. **Deadlines across nodes.** A deadline is measured on the agent's clock from `startedAt` in the journal, and after a failover that's another node's clock. Options: accept it, with clock difference as the documented bound, and `budgetsHold` allowing the drift Rehearsal drew; or measure a run's time from a clock outside every node, such as the database's. Recommendation: accept it. Nodes run NTP, a deadline is minutes long, and a clock outside the nodes is a round trip per check, and something no other part of Steadfast needs.

   *Answer (spec review, 2026-12-01): accept it, with the difference between nodes' clocks as the documented bound, and `budgetsHold` allowing the drift Rehearsal drew.*

10. **Carried from milestones 1, 2 and 4.** Milestone 1's open question 7, milestone 2's 3, 5, 6, 8 and 9, and milestone 4's 9 to 12 are still open. Milestone 4's 12, scripted call ids that collide across steps, touches T5's copies of a recording, which keep their recorded ids, so it doesn't block. None blocks this milestone.

11. **Troupe's readings of a history.** Rehearsal's own invariants find each entity's instances and whether a run went past the lease's margin, but `@kylewillett/troupe/rehearsal` exports neither, so T5's invariants read the same documented history entries in `src/evals/history.ts`. Raise with Troupe: export `instances` and `pastTheMargin`, or let `checkInvariants` take a list of invariants that say the journal held. Doesn't block.
