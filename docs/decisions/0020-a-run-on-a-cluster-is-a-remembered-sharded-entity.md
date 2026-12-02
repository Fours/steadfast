# 0020. A run on a cluster is a remembered sharded entity named by its run id, started by a message, with its sub-runs as its children

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

Milestone 5 spreads one agent's runs across a cluster of Node processes, on Troupe's cluster sharding ([Troupe's 0030](https://github.com/Fours/troupe/blob/main/docs/decisions/0030-shards-are-placed-by-rendezvous-hashing.md) and [0031](https://github.com/Fours/troupe/blob/main/docs/decisions/0031-failover-waits-for-the-lease-not-for-downing.md)). A caller on any node must reach a run by its id, a run whose node dies must come back on another from its journal, and at most one copy of a run may be live at a time. Sharding makes an entity from its id alone, on whichever node holds its shard's lease ([Troupe's 0029](https://github.com/Fours/troupe/blob/main/docs/decisions/0029-a-shard-is-owned-by-whoever-holds-its-lease.md)), so a run's input can't come from its spawn as it does with `agent.run`, and a run that's already started has nothing in its next incarnation's spawn to say so. Runs on one node must not change.

## Decision

- **One entity type per root agent.** `shardRuns(cluster, agent, options)`, in a new `/cluster` entry point, registers type `run-<agent name>` (or `type`) with Troupe's `sharding.init`. Every node that hosts the agent's runs calls it, and `host: false` makes a node that only routes.
- **The entity id is the run id.** An entity id must be an actor name, so `ref(runId)` refuses any other with a `TypeError` at once, a sub-run's id with its `/` included, rather than mapping ids (the spec's open question 4).
- **The entity is the run**, the same persistent actor `agent.run` defines, with the same journal stream, so `readRun`, recordings and replay read a run from a cluster as they read one from a single process. It's supervised with the restart with backoff sub-runs have.
- **A run is started by a message.** `start` carries the input and limits, and a caller can send it. `agent.run`'s `input` is optional: with it, the run sends itself `start` as before, and without it, a new run waits. Starting is idempotent: a run with events journals nothing and replies `alreadyStarted`, with whether its input was the same, so a caller whose `start` or reply was lost asks again. A `start` from elsewhere is checked as `agent.run` checks its options, and one that fails is dropped with a warning.
- **A run cancelled before it starts journals `runFinished` alone**, when it has no input to journal, and can't begin later. `foldRun`, `readRun` and `journalFolds` read that journal. A run given its input still journals `runStarted` with its cancel, as before.
- **Remembered.** The type has `remember: true`, so a shard that lands on a node starts every run it holds at once, and a run a kill interrupted resumes with nobody sending it anything.
- **A run on a cluster stops itself** once it has finished and reported, so Troupe forgets it and frees it. It tells itself `idle` rather than stopping in place, so what's already in its mailbox, such as a `status` sent while it recovered, is answered first. A message to it later starts it again as finished, and it stops again. A new run nobody starts within `idleMs` (60 s by default) stops too, so an entity a stray message woke isn't kept for good. A run spawned on one system does neither, as before.
- **Sub-runs stay children of their run** ([0006](0006-a-sub-agent-is-a-child-run-that-resumes.md)), so a whole tree lives on its root's node and moves with it, and nothing between a parent and its sub-runs crosses the wire (the spec's open question 1).
- **`runStarted` and `runFinished` are tagged `steadfast.run`** (`RUN_TAG`), on every run, sub-runs included, so one Troupe projection hears every run start and finish across the cluster, durably, with no polling. A tally of roots tells them apart by stream id.
- **The agent's clock is each node's.** A deadline and an approval's timeout are measured on the agent's clock from a time in the journal, so after a failover they shift by the difference between two nodes' clocks. That's the documented bound (the spec's open question 9).

## Alternatives considered

| Option | Why not |
| --- | --- |
| Sub-runs as entities of their own | A tree could spread out, but a sub-run's report to its parent would cross the wire at most once, so parents would re-ask sub-runs that went quiet, and sub-run ids would need encoding. Milestone 2's guarantees hold as they are with children |
| Map run ids that aren't actor names to entity ids, hashing long ones | One more thing a reader must know to find a run. A run id is the caller's choice |
| The input in the entity factory, looked up by id | Sharding has no way to pass it, and a lookup is a store Steadfast doesn't have. The journal is where a started run's input already lives |
| Not remembered: a run restarts on its next message | A killed node's runs would wait for someone to send them something. Remembering is what makes failover need nobody |
| A finished run that stays live | Thousands of finished runs would stay in memory, and be started on every failover, for good |
| A finished run that stops at once, in `onSignal` | A `status` held during recovery would be a dead letter rather than answered |

## Evidence

Proposed in milestone 5's T2. On three in-memory nodes on one `ManualScheduler`, from Troupe's public entry points, `test/cluster/sharded-runs.test.ts` checks that:

- a run started through its ref finishes with the journal it has on a single system, but for timestamps
- killing the node a run is on, with a model call in flight, resumes it on another node from its journal, with no message sent to it, calling the model again only for the step in flight
- a run with a sub-run waiting for approval, killed mid-tree, comes back with the whole tree on one other node, and a decision sent through the root afterwards goes through
- `start` is idempotent, and says when the input differs
- a finished run stops itself and is forgotten by its shard, and a later `status` starts it again, is answered `finished`, and it stops again
- a run cancelled before it starts finishes with no `runStarted`, and can't start later
- a projection on `RUN_TAG` counts every run's outcome across the nodes

`test/run/start.test.ts` checks starting by message, the run tag and idling on one system, and `test/package.test.ts` that the main entry and `/testkit` load no Troupe cluster code. Accepted in T7 (2026-12-01). T5 rehearsed it across three nodes, 600 seeds of 30 runs under every fault at once with no run lost ([0023](0023-runs-are-rehearsed-on-three-nodes.md)), and T6 killed nodes 60 times on real processes and Postgres with 60,000 runs, all `completed` ([0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md)). The cluster page runs 300 runs on three nodes in a browser through kills, restarts, added nodes and leaves, and every run completes ([0025](0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal.md)).

## Consequences

- Code on one system sees no change: `agent.run` with `input` behaves as it did, and the main entry loads no cluster code.
- A run on a cluster is reached by id from any node, and Troupe's leases hold it to one live copy, with the journal's sequence check underneath.
- Run ids on a cluster are actor names, 64 characters at most. A caller who wants longer ids hashes them themselves.
- A whole tree is on one node, so a very large tree can't spread out. Its sub-runs mostly wait on models, so one node holds one easily.
- Messages to a run go through sharding, so they're JSON plus refs. `RunMsg`'s public messages already are, and the cluster tests check it on every message.
- Following a run across a failover needs more than this: refs can't be journaled, so a run's next incarnation doesn't know who was listening. That's T3's watch (0021).
