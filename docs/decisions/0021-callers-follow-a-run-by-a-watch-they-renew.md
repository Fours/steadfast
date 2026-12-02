# 0021. Callers follow a run by a watch they renew, so its next incarnation finds them, and gaps are filled from the journal

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

On one system, a run's `reportTo` and `progressTo` are refs given when it's spawned, and they live as long as that incarnation ([0009](0009-progress-is-told-to-a-ref.md)). On a cluster, a run's next incarnation is made by sharding on another node, from its id alone ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)), and refs can't be journaled, since events are JSON ([Troupe's 0014](https://github.com/Fours/troupe/blob/main/docs/decisions/0014-events-are-json.md)). So nothing in the next incarnation knows who was listening. Remoting is at most once ([Troupe's 0026](https://github.com/Fours/troupe/blob/main/docs/decisions/0026-remoting-is-at-most-once-behind-a-transport.md)), so a progress message, a report, a `start`, a decision or its reply can be lost across a kill or a broken connection, and the only sign is that nothing comes. A caller on any node, one that hosts nothing included, must still hear every event of a run in order, get its report once, and decide and cancel it.

## Decision

- **A watch, renewed.** A caller sends a run `{ type: 'watch', reportTo?, progressTo?, forMs }`. The run tells each live watch what it would tell `reportTo` and `progressTo`. A watch that isn't renewed within `forMs` lapses, and the run drops its refs, so a caller that dies isn't held for long. A watch is the same watch when it has the same refs, whose paths name their node. One that fails its checks is dropped with a warning, as a `start` is. A run spawned on one system ignores `watch`, since it has its listeners from its spawn.
- **Watches live in a child of the run.** A persistent actor's state is the fold of its journal, so a sharded run spawns a plain `watchers` child on recovery and uses it as its `reportTo` and `progressTo`. Its sub-runs get it as their `progressTo`, so one watch hears the whole tree. The child's state is the live watches, the last `seq` it has told for each run of the tree, and the root's report once there is one. When the run is finished and idle, it tells the child to close, and stops once the child has: a watch already in the child's mailbox, such as the one that woke the run, hears the report first. If the child fails, the run spawns another, which every caller's next renewal finds.
- **Where a watch joins.** A watch new to an incarnation hears `resumed` first, for each run of the tree the incarnation knows, with the last `seq` it has told, rather than the `seq` it recovered to. Events up to it are in the journal. A watch that joins after recovery then sees no gap it would only have to read.
- **Reports are at most once a watch, and at least once a caller.** A finished run tells its report on every `watch` that reaches it, renewals included. A renewal that reaches a run that has finished and stopped starts it again, as any message does, and it reports.
- **The handle renews, fills gaps and asks again.** `shardRuns` gains `start`, `follow`, `decide` and `cancel`. A handle is a follower actor on the caller's node, spawned on `cluster.system` ([Troupe's 0054](https://github.com/Fours/troupe/blob/main/docs/decisions/0054-a-cluster-names-its-system.md)). It sends `watch` before `start`, renews every `watchMs / 3`, and keeps, for each run of the tree, the last `seq` it handed on. On a gap, after `resumed` or a `journaled` message, it reads what's missing from the journal and holds that run's later progress until it's in, so its listener hears each event once, in order. A read that fails, or that nothing answers within 5,000 ms, is read again a second later: a read has no timeout of its own, and one whose answer the database lost would hold the gap open for good, which T5's rehearsal found. A sub-run's agent isn't in its id, so its stream is the one of the agents under the root's delegations that has events. `done` settles with the first report once nothing is still to be read, and the follower stops, so the watch lapses.
- **Asks are retried.** `start`, `decide` and `cancel` are asked from an actor that waits 1 s for an answer, then 2, 4 and 8 s at most, asking again each time, until it's answered or `timeoutMs` (60 s by default, raised from 30 s in T4 so an ask outlasts a handoff, [0022](0022-a-run-being-handed-off-finishes-its-calls-in-flight.md)) has passed. The wait for an answer is the backoff, and the system has no random for jitter. Each is safe to repeat: `start` is idempotent, the first decision wins and a later one says `notWaiting`, and `cancel` gains a reply, `{ ok: true }` once it's journaled, or `finished` or `unknownRun`, from the run it's for. A `decide` asked again once its sub-run has finished is answered `unknownRun` by the root, since the sub-run isn't live to say `notWaiting`. Either way, the ask decided nothing, and the journal says what did.
- **Routing by id.** `decide` and `cancel` go to the root named by the id before its first `/`, which forwards them as it does on one system.
- **`start` with another input** rejects `done` with a `RunConflictError`, rather than following a run that isn't the one asked for. A `start` that goes unanswered for `timeoutMs` rejects `done` too, since the run may never have heard of it, and calling `start` again is safe. Otherwise `done` waits through any failover, and rejects only if the caller's system terminates.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Callers read only the journal: a projection on a tag, or `readRun` on a poll | Streamed text is never journaled, so it would be lost, and a poll costs a read per run per caller. The outcomes projection on `steadfast.run` ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)) sits beside watches for anything that must count every run |
| Callers poll `status` | A message per run per poll, across thousands of runs, and still no events |
| Watches held in the run actor's closure | State that isn't a plain value, kept across a supervision restart by accident, and not visible to anything that inspects the actor |
| The run stops at once when idle, with its watchers | A watch in the child's mailbox would be a dead letter, and its caller would wait a renewal for the report |
| `resumed` with the seq the incarnation recovered to | A watch that joins later would see a gap at once, and read events the run has already told |
| Fill gaps for the root only | A sub-run's events would be at most once, unlike the root's, for a listener that hears both through one ref |
| Retries with jitter | The system has no random in an actor's context. The doubling wait spreads retries enough for a few thousand runs, and T6 measures what a failover starts at once |
| `shardRuns(system, cluster, agent)` | Two arguments that must match, which the library can't check. Troupe 1.4.0 names a cluster's system instead |

## Evidence

Proposed in milestone 5's T3. `test/cluster/follow.test.ts` runs three hosting nodes and a `client` that hosts nothing, in memory on one `ManualScheduler`, with frames lost on purpose through the test cluster's `drop`:

- A handle on the client hears every event of a run on another node once, in order, with its journal's seqs, across a kill of that node mid-step, with a `toolFinished` lost on its way filled from the journal.
- With every report to a watch lost until the node that finished the run is killed, `done` settles once with the report the journal holds, from the run woken on another node by a renewal, and the run isn't woken again after.
- A watch that isn't renewed hears nothing after `forMs`, though its listener is live, while the handle's renewed watch hears the decision and the rest.
- A `decide` for a sub-run, through its root, whose reply is lost, is asked again and answered `notWaiting`, and the sub-run's journal has one `approvalDecided`. A `cancel` for a sub-run finishes it `cancelled`, and its root carries on.
- Five runs, each followed, decided or cancelled from a handle on its own node, where a message to an entity is still encoded for the wire. A message with a `Date` in it never reaches the run.
- `start` with another input rejects `done` with `RunConflictError`. With the same input, it follows the run to the same report.
- A journal read that fails is read again, and so is one that never answers, once it has waited 5,000 ms (added in T5, after Rehearsal's lost replies stalled a follower). A listener that throws is only logged. A `start` and a `decide` that nothing answers reject after `timeoutMs`.

`test/run/watch.test.ts` checks a watch on one system: where it joins, the tree's progress, lapsing, the report to a watch that wakes a finished run, the checks on a watch, and `cancel`'s replies. `test/cluster/shard-runs.test.ts` checks the handle's options and types.

Broken to see them fail: no renewal, no report on a watch to a finished run, watches that never lapse, no gap filled from the journal, an idle run that stops at once, asks that aren't asked again, and a new watch that hears no `resumed`. Each fails at least one test. Accepted in T7 (2026-12-01). T5's `reportsReach` held under lost frames, lost replies and kills in every seed ([0023](0023-runs-are-rehearsed-on-three-nodes.md)), and T6's dispatcher followed 60,000 runs through 60 kills to their reports, approving each page from the handle's progress ([0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md)). On the cluster page, the run view follows a run through its handle's progress across a kill, and its timeline carries on with what the run's next incarnation journals on another node (`e2e/cluster.spec.ts`).

## Consequences

- A caller on any node, hosting runs or not, follows a run across failovers without knowing where it is, and hears each event once.
- Each followed run costs a `watch` every `watchMs / 3` per handle, and a journal read per gap.
- A run on a cluster has one more child, `watchers`, and its `reportTo` and `progressTo` from a spawn are unused, since sharding spawns it with none.
- `follow` on a run that never starts doesn't settle: each renewal wakes the run, which goes idle again.
- `/cluster` needs Troupe 1.4.0, for `cluster.system`, so the peer range is `^1.4.0`.
