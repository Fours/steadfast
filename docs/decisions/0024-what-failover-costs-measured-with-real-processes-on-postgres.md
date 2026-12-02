# 0024. What failover costs, measured with real processes on Postgres

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

Milestone 5 claims that a killed node loses no run, that its runs carry on elsewhere within about a lease, that a graceful leave interrupts nothing, and that a run is live in one place at a time ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md) to [0023](0023-runs-are-rehearsed-on-three-nodes.md)). Rehearsal checks those claims on simulated nodes, time and storage. What a failover costs on real processes, a real network and a real database is a separate question: how long runs stay quiet, how fast a node takes them over, how many calls a kill makes again, and whether the model calls a takeover starts at once need a limit of their own (the spec's open question 5). Only processes can answer that, killed with `kill -9`, on Postgres, on real time.

## Decision

- **The cluster example is the measurement.** `examples/cluster/` runs a node and a dispatcher as processes, set by environment, against `dist/`, on Troupe's TCP transport, Postgres journal and Postgres shard store. Each node hosts the incident-triage agent's runs through `shardRuns`, on scripted models answered by step and paced at one to four seconds a call on the node's own timers, so no API key is needed and a call made again gets the same answer. The dispatcher hosts nothing: it starts runs through the handle, approves pages as an on-call bot, and keeps the tally as a projection on `RUN_TAG`.
- **What the outside world saw goes in tables of the example's own,** written as it happens, in the same schema as the journal. `calls` gets a row as each model and tool call starts, so a call a failover makes again is a second row with the same key. `pages` is the pager, keyed by idempotency key, so a page that went out twice is a count of two, whichever node sent it. `outcomes` is the projection's tally.
- **Who wrote each event is in the journal.** A run's events don't know about nodes, so each node wraps its persistence so every event it appends gets a `node:<address>#<uid>` tag, written in the same row, in the same append. A stream in which an incarnation wrote after a later one had written is two live instances at once, read from the journal itself rather than from logs a kill can cut short.
- **`npm run test:cluster` checks the claims in CI, on the default timings,** in a job with a Postgres service: 1,000 runs and a `kill -9` of the busiest node, whose model calls in flight must start again elsewhere within 15 s, with every run `completed`, no page twice, no overlap in any journal and no `JournalConflictError`; and a graceful leave, after which no call has been made twice and no tool is reported interrupted. The spec planned a tenth of the defaults in CI. The test runs in under two minutes on the defaults, and the 15 s it promises is a claim about the defaults, so CI checks them as they are, as Troupe's own failover test does.
- **`npm run cluster:numbers` measures,** on demand: 20 rounds on one cluster, each starting 1,000 runs as fast as the cluster journals them, killing one node in turn once they've all started, waiting for every run to finish, and starting the node again.
- **`npm run cluster:up` is the demo,** in Docker Compose: Postgres, three nodes and a dispatcher opening 3,000 runs, with the log told in plain words. `npm run cluster:smoke` checks it end to end in CI: a kill of node-2, its restart, and a graceful stop of node-3.
- **No limit on model calls a node starts at once,** for now. The numbers below say how many a takeover starts in its first second.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A tenth of the default timings in CI, as the spec planned | The Done-when promises 15 s on the default leases. A test on a tenth of them proves the shape but not the number. The defaults fit CI's time |
| A separate table of who appended what | Written after the append, so a kill between the two leaves events with no writer, just when the check matters most |
| Calls counted from the processes' logs alone | A killed process's last lines can be lost. The tables are written before the call starts, and the demo's dispatcher reads them, since it can't read the nodes' logs |
| The on-call bot as a projection on `APPROVAL_TAG` | Durable, but the handle already hears every request, gaps filled from the journal, and a restarted dispatcher starts the same runs again, which follows them |
| A limiter on model calls per node now | Measure first (open question 5). It's a model wrapper a later milestone can add if real providers' rate limits ask for it |

## Evidence

Measured on 2026-12-01 on an Apple M5 Pro (18 cores, macOS 26.4), with Troupe 1.4.0 and Postgres 18.7 in Docker (`docker-compose.test.yml`). Three nodes and a dispatcher ran as processes on TCP on one machine, with the default timings: leases of 10 s renewed every 3 s, and a watch of 30 s.

**The numbers.** `npm run cluster:numbers -- --kills 20 --runs 1000` on each Node line, with the node killed in turn, node-1, node-2, node-3 and round again:

| | Node 22.23.5 | Node 24.22.3 | Node 26.12.1 |
| --- | ---: | ---: | ---: |
| Runs | 20,000, all `completed` | 20,000, all `completed` | 20,000, all `completed` |
| Runs on the killed node, over 20 kills | 6,623 | 6,642 | 6,655 |
| Failover, kill to the last call cut off made again: median, worst | 9.7 s, 11.1 s | 9.4 s, 11.3 s | 8.6 s, 11.5 s |
| Kill to the first call made again, median | 9.0 s | 9.0 s | 8.5 s |
| The killed node's runs resuming, first to last: median, worst | 0.35 s, 2.0 s | 0.39 s, 1.8 s | 0.27 s, 1.8 s |
| Model calls started in the busiest second after a kill: median, worst | 608, 672 | 622, 657 | 622, 661 |
| Model calls in flight at the kills, and made again | 6,453, 6,529 | 6,557, 6,600 | 6,596, 6,633 |
| Runs one dispatcher starts a second, median | 588 | 641 | 643 |
| Pages sent twice | 0 | 0 | 0 |
| Overlapping incarnations in any journal | 0 | 0 | 0 |
| `JournalConflictError`s logged | 0 | 0 | 0 |

How to read it:

- **Failover is the lease.** A killed node's shards are free once their leases run out, 10 s after the last renewal, which was up to 3 s before the kill: so 7 to 10 s, plus the moment a survivor takes to notice and recover the runs from their journals. Every one of the 60 kills was inside 11.5 s, against the 15 s the Done-when allows. A shorter lease is the way to a shorter failover, at the cost of more renewals.
- **A takeover recovers a third of the runs at once.** Once a shard is acquired, its runs are back within a median of a third of a second, and the last of them within 2 s.
- **The storm is the runs in flight** (open question 5). At a kill, almost every one of the victim's runs was waiting on the model, and the survivors made those calls again within about a second, about 600 to 670 in the busiest one. That's on top of the survivors' own calls, since the count is every model call started in that second. A provider that limits calls a second would see that burst, which is where a limiter would go.
- **What a kill costs is the calls in flight,** and a few more: the calls made again exceed those in flight by about 1%, which are calls answered before the kill whose answers weren't journaled yet. No page, the tool that isn't idempotent, went out twice in 60,000 runs.
- **No two incarnations of a run wrote at once.** After the last round, every stream's events were checked in order of `seq`: each event carries its writer's tag, and no incarnation wrote after a later one had. No node was paused, so no `JournalConflictError` was expected, and none was logged.

**In CI**, `npm run test:cluster` on the defaults. On the machine above, the failover test killed the busiest node with 409 runs on it and 398 model calls in flight. Each call was made again elsewhere 10.0 to 11.0 s after the kill, all 1,000 runs completed, and 402 model calls were made again, against 398 in flight. Eight idempotent tool calls were made again too, with the same keys, and no page twice. The graceful test stopped the busiest of three nodes with 300 runs open: it exited 0 once its calls in flight had answered, and the 300 runs completed with no model or tool call made twice and no tool reported interrupted.

Accepted in T7 (2026-12-01), with the numbers above. The cluster page counts the same things in the browser, on leases scaled down to 4 s: a kill costs the calls in flight, and a graceful leave nothing ([0025](0025-the-cluster-page-runs-its-nodes-in-the-page-and-marks-runs-from-the-journal.md)).

**The demo**, `npm run cluster:smoke`: 1,200 runs in Docker Compose, 30 started a second. Killing node-2 brought each of its runs back on node-1 and node-3 within 9.3 s, and starting it again moved runs back to it. Stopping node-3 handed its runs off, and every run completed, with 51 model calls made again and no page twice.

## Consequences

- Failover's cost is a number with a command behind it, on every Node line, and CI checks the claim on every push.
- A takeover's model calls are bounded by the runs that were in flight, all at once. A deployment whose provider limits calls a second sees that burst at each failover, which is the case a limiter is for.
- The example's tag on every event adds a row per event to `event_tags`. The numbers include it, so a cluster without the tap appends a little faster than measured here.
- `test:cluster` needs Postgres and real time, so it runs apart from `npm test`, in a job of its own.
