# 0022. A run being handed off finishes its calls in flight, up to a bound, before it moves

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

A run on a cluster is a sharded entity ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)), and its shard moves when its node leaves gracefully or a new node joins and the shards rebalance. Troupe drains a moving shard: each entity finishes what's in its mailbox and stops. A run's model and tool calls run in children ([0002](0002-steps-run-in-supervised-children.md)), outside its mailbox, so a plain drain cuts them off as a kill would. The next node then makes the model call again, which costs tokens, runs an idempotent tool again, and reports a tool that isn't idempotent as interrupted ([0003](0003-unfinished-steps-retry-only-when-safe.md)). That's right for a kill. It's wrong for a rolling deploy, where every node leaves in turn and every run in flight would lose its step. Troupe 1.3.0 added a handoff message for this ([Troupe's 0053](https://github.com/Fours/troupe/blob/main/docs/decisions/0053-a-handoff-can-wait-for-the-entity.md)), at milestone 5's T1.

## Decision

- **`shardRuns` registers the type with a handoff message,** `{ type: 'handoff' }`, and Troupe's `waitMs` set to `handoffMs` plus 5,000 ms, so the run's own bound fires first and it has time to stop.
- **A run told `handoff` starts nothing new.** `act` returns early while it's being handed off, unless the run has finished, when it still closes its tree and reports. Results that arrive from its children are journaled by the same commands as ever, so a call that finishes during the drain is in the journal before the run goes.
- **It tells its sub-runs `handoff`,** which drain the same way, so a tree empties from the deepest run up. A sub-run gets the root's `handoffMs` when it's spawned.
- **It goes once nothing is in flight:** no child but its watchers. Every child it has when it's told is watched, and each one that stops makes the run tell itself `handoff` again, through its mailbox. A child tells its result before it stops, so the result is journaled before that check. Then the run closes its watchers, so what they hold is passed on, and stops once they have.
- **The bound is `handoffMs`,** a `shardRuns` option, 30,000 by default. At the bound, the run stops at once. Its calls' signals abort, nothing they would have told is journaled, and the next node treats them as it treats calls a kill cut off.
- **Approval waits don't hold it up.** A call waiting for approval has no child, so it isn't in flight. The wait is in the journal, and the next node rebuilds it and its timeout ([0007](0007-approvals-are-durable-waits-in-the-journal.md)).
- **A retry waiting out its backoff is in flight,** since its child is still live, so it retries on this node within the bound. Stopping it at once would make a non-idempotent tool that threw `RetryableToolError` look interrupted on the next node.
- **Whether a run is being handed off isn't journaled,** since it's about this incarnation, not the run. It's held beside the state, for the incarnation, and a restart in the middle of a handoff keeps it, so a run whose journal failed during the drain starts nothing when it recovers, and stops.
- **The handle's `timeoutMs` defaults to 60,000,** up from 30,000. While a shard is handed off, Troupe holds messages to its runs for the next node, so an ask can wait out a whole drain plus a lease.
- **A kill, a lost lease or a downed node never waits.** Troupe doesn't tell the message then, and the runs resume elsewhere from their journals, as before.

## Alternatives considered

| Option | Why not |
| --- | --- |
| No handoff message: a drain stops each run after its mailbox | Every rolling deploy would repeat every model call in flight and interrupt every tool that isn't idempotent |
| Steadfast drains its runs before calling `cluster.leave()` | Covers a leave but not a rebalance, which Troupe starts on its own, and works around Troupe (the spec's open question 3) |
| Hold the handoff in a timer, as `closing` is | A timer that has fired is no longer active, so a result queued ahead of the bound's message would start the next step, only for it to be cut off |
| Check whether it can go in `onSignal`, when a child stops | A signal can arrive before the result the child told just before it stopped, and the run would go without journaling it |
| Stop a call waiting out a retry's backoff at once | The failed attempt is journaled, but a non-idempotent tool that asked to be retried would be reported interrupted on the next node |
| Let Troupe's `waitMs` be the only bound | Troupe stops what's left once its mailbox is empty and logs a warning. The run's own bound is the same in effect, and says what it stopped |

## Evidence

Proposed in milestone 5's T4. `test/cluster/handoff.test.ts`, on three in-memory hosting nodes and a client on one `ManualScheduler`, with leases a tenth of the defaults and `handoffMs` 20,000. Each of 24 runs is held at one point, its own model call or page, or its sub-run's model call or log read, and the leaving node holds runs at every point:

- A node leaves with calls in flight. 4 s later, past the lease's ttl, nothing has moved and no call has been made anywhere. Once the calls are let go, every run moves within 5 s, finishes `completed`, and no call is made twice. Every journal, root and sub-run, has the events a run with no handoff has, with no failed or interrupted call, and each held call finished on the leaving node, with what came after it on another.
- With `handoffMs` 3,000 and calls on the leaving node that never answer, nothing moves for 2.8 s, and every run resumes elsewhere within 5 s of the leave, well before Troupe's `waitMs` of 8 s. A model call is made again, the page isn't run again and is journaled `interrupted`, and the log read runs again with the same key.
- Runs waiting for approval don't hold a leave up: it's done within 5 s, with `handoffMs` 20,000. Decided afterwards through the handle, each goes through on its next node, which pages once.
- Killed 1 s into a drain, the leaving node's runs resume elsewhere from their journals: the page isn't run again, and the log read runs again with the same key.
- A fourth node joins while 24 runs have calls held. 4 s later it has started none of them. Once the calls are let go, the runs whose shards move to it finish their calls where they were, carry on on the new node, and repeat nothing.

`test/run/handoff.test.ts` checks, on one system, that a run that isn't on a cluster ignores `handoff` with a warning, that a new run stops at once with nothing journaled, and that a run restarted mid-drain asks the model nothing and stops. `test/cluster/shard-runs.test.ts` checks the type's `handoff` and its `waitMs`.

Broken to see them fail: `act` starting steps while handed off (two tests fail), stopping as soon as `handoff` arrives (three), not telling sub-runs (one), a bound a thousand times longer (one), and no check when a child stops, which leaves the run to Troupe's bound (two).

Accepted in T7 (2026-12-01). T5's `drainsCleanly` held over graceful leaves and rebalances in every seed, and found the planted `drop-on-handoff` ([0023](0023-runs-are-rehearsed-on-three-nodes.md)). T6 stopped the busiest node gracefully on real processes with 300 runs open, and no call was made twice or interrupted ([0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md)). On the cluster page, a leave of a node holding a third of 300 runs, a restart's rebalance and two added nodes each cost no call (`test/demo/cluster-demo.test.ts`, `e2e/cluster.spec.ts`).

## Consequences

- A rolling deploy, or a node joining, repeats no model call and interrupts no tool, as long as each call finishes within `handoffMs`.
- A graceful leave can take up to `handoffMs` and the margin longer, and a rebalance holds one of Troupe's handoff slots as long. Choose `handoffMs` from the longest call a run makes, and keep it short of how long a deploy waits for a process to exit.
- While a run drains, it answers nothing: Troupe holds `status`, `decide`, `cancel` and watch renewals for its next node, so they wait up to `handoffMs` and the margin. The handle's longer `timeoutMs` allows for it.
- A call that runs past `handoffMs` is cut off as a kill would cut it, so the guarantees of [0003](0003-unfinished-steps-retry-only-when-safe.md) still hold, and only that call pays.
