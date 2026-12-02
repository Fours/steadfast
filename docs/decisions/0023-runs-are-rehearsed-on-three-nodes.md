# 0023. Runs are rehearsed on three nodes, with milestone 4's invariants over every run and new ones for the cluster

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

Milestone 4 rehearsed one recorded run tree on one simulated node ([0017](0017-faults-on-models-and-tools-are-drawn-shrunk-and-replayed-by-rehearsal.md)), with the node count left as a parameter for this milestone. Runs now live on a cluster ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)), are followed by watches their callers renew ([0021](0021-callers-follow-a-run-by-a-watch-they-renew.md)), and drain their calls when their shard moves ([0022](0022-a-run-being-handed-off-finishes-its-calls-in-flight.md)). Each of those has tests of a few hand-picked failures. What a cluster does under kills, pauses, leaves, joins, partitions, slow disks and drifting clocks together, across many runs, needs Rehearsal's many nodes, and invariants that say what must hold across them.

## Decision

- **`rehearseRun` gains `nodes` and `runs`.** `nodes: 1`, the default, is milestone 4's scenario, byte for byte. With more, the scenario is hosts `node-1` and on, one spare that a plan can join, and one client, `dispatcher`, that hosts nothing. Every node's setup rebuilds the recorded tree's agents on its own database view, clock, faults and notes, as one node's does, and calls `shardRuns` for the root agent, with `host: false` on the dispatcher. There's no `clients` option: one dispatcher is the cluster's caller.
- **Copies of the recording.** The dispatcher starts `runs` copies of the recorded tree, 30 by default, `<root id>-1` and on, through the handle's `start`, spread evenly over the recorded tree's length from the run's start, so a dispatcher the cluster downs and restarts follows the copies already due rather than starting them late. A copy is answered from the recording by its id with its suffix removed, and its requests are compared with its own root id written as the recorded root's, since tool results can carry it, as the pager's idempotency key does. Faults land from the first copy's start to the last's recorded end.
- **Approvals** are decided by the dispatcher, through the handle's `decide`, the recorded wait after each request it hears, as a person would, and asked again while a sub-run isn't live yet.
- **Faults.** Rehearsal's `network` faults, in contract mode, join `nodes`, `disks` and `clocks`, on by default on a cluster and refused on one node. `nodes` now has leaves and a spare's join. Steadfast's own faults on models and tools land on the hosts.
- **Milestone 4's eight invariants hold over every run on every node.** `endsAsRecorded` judges every copy's root. `journalFolds` also fails a run that starts twice. `budgetsHold`'s grace allows for twice the largest clock drift the run drew over the deadline's length, the bound milestone 5's open question 9 settled. A repeated model call is expected, not a violation, when it came from a node that woke from a pause after its run had moved to another node, which a lease can't prevent and the journal's sequence check fences ([Troupe's 0029](https://github.com/Fours/troupe/blob/main/docs/decisions/0029-a-shard-is-owned-by-whoever-holds-its-lease.md)). Running a tool that isn't idempotent twice is never expected.
- **Four more, for the cluster,** after them, in `CLUSTER_INVARIANTS`:
  - `oneLiveInstance`: Troupe's, over the run entities. Past the lease's margin, an overlap is expected as long as `journalFolds` held, as Troupe expects one when its own journal invariants hold.
  - `reportsReach`: every copy the dispatcher started reported to its handle, with the outcome and text its journal ends with, unless the run was cut short before the faults' end plus `finishWithinMs`.
  - `failoverWithin`: every run live on a node when it was killed is live on another node incarnation within the lease's ttl, one renewal and 2,000 ms. A kill with another of Rehearsal's faults near it isn't judged, as Troupe's own `failoverWithin` allows. Faults on models and tools don't count, since they don't touch the cluster.
  - `drainsCleanly`: a node that leaves cuts off no call its runs had under way, judged by whether the call's result was journaled before the node stopped, and the call was then made again or its tool reported interrupted. A drain that ran to `handoffMs`, a leave with a disk fault or a pause on it, and a run that had already stopped on the node, as on a lost lease, aren't judged.
- **The history's readings are Steadfast's own.** Troupe's invariants find entity instances and whether a run went past the margin, but Rehearsal exports neither, so `src/evals/history.ts` reads the same documented entries (milestone 5's open question 11).
- **Plants for the cluster:** `forget-runs`, found by `failoverWithin`; `no-renewal`, found by `reportsReach`; `start-again`, found by `journalFolds`; and `drop-on-handoff`, found by `drainsCleanly`. `forget-runs` isn't found by `finishes`, as the spec first said: a handle's renewal is a message, which wakes a run that isn't remembered, so the run still finishes, only later than a failover may take.
- **Seeds.** `npm test` rehearses each case on fewer seeds than 200, by its cost, each case in a file of its own, and hunts each plant on up to 500, `forget-runs` on kills alone. `npm run rehearse -- --nodes 3` runs 200 seeds a case, checking every tenth for determinism, and `--plant all --seeds 500` hunts the plants.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A cluster for `nodes: 1` too | Milestone 4's replay lines, its plants and the evals page all rest on one node with no cluster. A cluster of one adds leases and membership for nothing |
| A `clients` option | One dispatcher starts every run and decides every approval. More callers would test the handle against itself, which T3's tests do directly |
| Starting the copies at once | Every run would be at the same step when a fault lands. Spread over the recorded length, a kill finds runs at every step |
| Starting copies from the dispatcher's own start | A dispatcher downed and restarted mid-run starts the rest late, past the faults' end, and `finishes` fails on runs that never had time |
| Copies compared with their own ids | The pager's result carries its idempotency key, which has the run id in it, so every copy would leave its recording at the page |
| Troupe's `failoverWithin` | It judges only entities that are asked for after the kill. A run is remembered, and must come back with nobody asking |
| `drainsCleanly` judged on every call the leaving node made | A node can lose its leases, which stops its runs and their calls, before it leaves. Those calls are a lost lease's, not the drain's |
| 200 seeds a case in CI | About 160 s more test time on an Apple M5 Pro, against 44 s for the whole suite on T4's CI, run twice a job, for test and coverage |

## Evidence

Proposed in milestone 5's T5, on an Apple M5 Pro, darwin 25.4.0, Node 26.12.1, Troupe 1.4.0.

`npm run rehearse -- --nodes 3`, against `dist/`, three nodes and 30 runs a seed, every fault kind on, every tenth seed run twice:

| Case | Seeds | Time (s) | Failures | Ended as expected | Not deterministic |
| --- | --- | --- | --- | --- | --- |
| 4211-approved | 200 | 23.0 | 0 | 81 | 0 |
| 4211-denied | 200 | 19.4 | 0 | 0 | 0 |
| 4211-timed-out | 200 | 77.5 | 0 | 0 | 0 |

The whole run took 120 s. Approved's seeds that ended as expected each cut off a page in flight, which isn't safe to repeat, so the model was told it may have gone out, and the run left its recording ([0003](0003-unfinished-steps-retry-only-when-safe.md)).

`npm run rehearse -- --nodes 3 --plant all --seeds 500`, each plant hunted with every other invariant ignored:

| Plant | Found by | Seed | Faults, shrunk from | to | What it broke |
| --- | --- | --- | --- | --- | --- |
| `forget-runs` | `failoverWithin` | 116 | 15 | 1, a kill of node-1 | Run 27, on node-1 when it was killed, wasn't running anywhere else 15 s later |
| `no-renewal` | `reportsReach` | 1 | 15 | 0 | Run 1's report never reached its handle: its watch lapsed |
| `start-again` | `journalFolds` | 1 | 15 | 0 | Run 2 started again at event 2: a `start` asked again while the cluster formed reached it twice |
| `drop-on-handoff` | `drainsCleanly` | 13 | 20 | 1, a leave of node-2 | Run 17's model call for step 5 was cut off as node-2 left, and made again 22 ms later on node-3 |

The hunt took 34 s, and each shrunk line replays its violation.

In `npm test`:

- `test/evals/cluster-4211-*.test.ts`: approved and denied hold on 25 seeds, and timed-out on 10, checking every tenth for determinism. CI's runners take about five times as long as the M5 Pro under coverage, so more would add minutes to every push.
- `test/evals/rehearse-cluster.test.ts`: on a clean seed, the dispatcher starts all 30 copies, every host runs some, and each reports `completed`, as its journal ends. Every fault kind, Rehearsal's and Steadfast's own, is drawn across the three cases' 200 seeds. Seeds 3 and 7 replay from their lines byte for byte. Ten seeds of long pauses alone, every node paused past its lease more than once, have no violation, nodes that woke made calls, and no page went out twice. `nodes: 1` gives the same history as no `nodes`. Bad options throw at once.
- `test/evals/cluster-plants.test.ts` and `cluster-plant-forget-runs.test.ts`: each plant found within 500 seeds by its invariant, its shrunk line replays it, and the same plan without the bug keeps that invariant. `forget-runs` is hunted on plans of kills alone, the only fault that shows it, which find it at seed 50.
- `test/evals/cluster-invariants.test.ts`: each new invariant fails on a hand-made history that breaks it, and `oneLiveInstance` expects an overlap past the margin only while the journal held. A repeated call from a node that woke from a pause after its run moved is expected, and one from a node that wasn't paused is a violation.
- Milestone 4's rehearsal and plant tests pass unchanged but for `nodes: 1`.

Found on the way: a handle's journal read whose answer the database lost held its follower for good, a stall in Rehearsal's terms, so a read now fails after 5,000 ms and is read again ([0021](0021-callers-follow-a-run-by-a-watch-they-renew.md)). In 100 seeds of long, frequent pauses alone, no woken node repeated a call a run had made on another node: its leases had lapsed before it acted. Troupe's seed 138 gap, a remembered entity's shard not taken within the bound after a kill (milestone 5's T1 notes), didn't show in any case's 200 seeds.

Accepted in T7 (2026-12-01). T6's real processes found nothing the rehearsal hadn't: over 60 kills, no run was lost, no page went out twice, no two incarnations of a run wrote at once, and the calls made again were the ones in flight ([0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md)).

## Consequences

- Every claim milestone 5 makes about a cluster is checked under faults together, across many runs a seed, and a failure shrinks to its faults and replays from one line.
- `npm test` checks fewer seeds of a cluster than it could, and the full counts are a command away. Run them before a release, and after a change to the run, the handle or the drain.
- A paused node's repeated model call costs tokens and is reported apart from the violations, so a change that makes them common shows in `expected` without failing a seed.
- The history readers in `src/evals/history.ts` follow Troupe's documented entries. If Troupe exports its own, use them, and delete these.
