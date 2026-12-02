# 0025. The cluster page runs its nodes in the page, counts calls as the example's tables do, and marks each run's incarnations from its journal

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 5

## Context

The site's fourth page, `/cluster/`, shows milestone 5 to someone who won't run Docker: 300 incident runs on three nodes in the visitor's browser, each run a dot on the node it's on, with buttons to kill, restart, add and drain nodes. Killing a node should move its runs to the others a lease later, with a counter of what the kill cost, and a graceful leave should cost nothing. Any run should open in milestone 3's run view, with each incarnation's node marked on its timeline. Troupe's `/cluster/` page does the first part for festival night: nodes in the page, on one in-memory network and shard store, driven from animation frames on one `ManualScheduler` ([Troupe's 0022](https://github.com/Fours/troupe/blob/main/docs/decisions/0022-demo-drives-virtual-time.md)). Four things were open here: where the nodes run, how the page knows what a press cost, where a run's dot is, and how the run view knows which node wrote what, since a run's events don't know about nodes ([0020](0020-a-run-on-a-cluster-is-a-remembered-sharded-entity.md)).

## Decision

- **The nodes run in the page,** as Troupe's do. `demo/src/cluster/domain/cluster-demo.ts` starts three hosting nodes and a dispatcher that hosts nothing, each a whole actor system calling `shardRuns`, on one in-memory network, journal and shard store, all on one `ManualScheduler` that the page's animation frames drive through the demo's `DrivenClock`. Membership and leases are Troupe's festival page's, scaled down so a failover takes a few seconds at 1×: leases of 4 s renewed every second. A killed node is cut off from the network, the shard store, the journal and the pager at once, so its leases run out rather than being released, as a dead process's would.
- **The dispatcher starts runs and approves pages.** It starts 25 runs every 5 s once every node sees every other up, follows each through its handle ([0021](0021-callers-follow-a-run-by-a-watch-they-renew.md)), and approves each page as an on-call bot 3 s after it's asked, asking again if the run was moving.
- **The models and tools are the cluster example's,** answered by step and paced at one to four seconds a call ([0024](0024-what-failover-costs-measured-with-real-processes-on-postgres.md)), waited on virtual time. Each node's models and tools tell a ledger what they start, finish or have cut off, keyed as the example's `calls` table keys them, and the pager counts pages by idempotency key, as its `pages` table does. A call started again with a key that started before is a repeat. A repeat, or a call cut off, counts against the latest press that moved runs off the node it was on: the kill or leave of that node, or a node starting, which takes shards from all the others.
- **A dot is where its run's actor recovered.** Each hosting node's own `recovered` and `stopped` events say where each run is. A run on a killed node is grey there until it recovers elsewhere, and one handed off is shown moving.
- **Who wrote what is read from tags in the journal.** Each node tags what it appends with its incarnation, as the example's journal tap does, and notes the first `seq` of each stretch one incarnation wrote. The run view's timeline takes these as marks before events, a new optional prop on `RunTimeline`, so it says where each incarnation began and on which node.
- **The runs' type is `incident-runs`, on 60 shards.** Placement depends only on the type, the shard count and the addresses (Troupe's 0030). With so few shards, which node gets which is luck: the default type on 30 shards put 172 of the 300 runs on node 1 and 36 on node 3. These put 100, 101 and 99 on the three nodes, so a kill takes about a third.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The nodes in a worker, as the evals page's seeds are ([0019](0019-the-evals-page-rehearses-in-a-worker-and-opens-seeds-as-recordings.md)) | Built first, on the guess that a hundred runs recovering at once would break the frame budget. Measured, it didn't: the same cluster on the main thread, through a kill at 4×, had no long frame even with the CPU slowed 6×, because the driven clock settles one turn of the event loop at a time, so the work comes in small tasks. The worker cost a message protocol for ticks, presses, progress and journal reads, so it went |
| A run's node from its journal's last writer | A run waiting on the model writes nothing for up to 4 s, so its dot would stay on a dead node past its failover. Its actor's `recovered` event is there the moment it's back |
| Counting repeats from the journal, as Rehearsal's invariants do | A call cut off before it answered leaves nothing in the journal. The ledger hears every call as it starts, as the example's table does |
| Marks from a table of who appended what | Written apart from the event, so a kill between the two leaves events with no writer. The tag is in the same append (0024) |
| A visitor approves every page | 300 approvals. The bot approves, and a run waiting on it shows as waiting on a person |

## Evidence

**T7 (2026-12-01),** Apple M5 Pro, macOS 26.4.1, Node 26.12.1, Chromium from Playwright 1.65.1, Troupe 1.4.0:

- **The frame budget.** `e2e/frames.spec.ts` runs the page at 4×, opens a run in the run view, kills node 2 with about a third of the runs on it, and waits until they're all back on the others: no animation frame takes 50 ms or more. Measured the same way with Chromium's CPU slowed 4× and 6×, there was none either. The page's chunk is 81 KB, 27 KB gzipped.
- **The cluster.** `test/demo/cluster-demo.test.ts`: 300 runs spread 100, 101 and 99 over the nodes and all complete, with one page each and nothing counted. A kill greys a node's runs at once, and each is back on the other two between 3 and 10 s later, with the press's count of runs moved equal to the runs it had. All 300 complete. The kill's cost is everything the counter counted, with calls interrupted and model calls made again, and no page twice. A moved run's marks are its first node from event 1 and its second from the first event it wrote. A restart takes back a third of the shards with nothing made again, and so do two added nodes. A graceful leave moves every run with nothing repeated or interrupted.
- **The counter.** `test/demo/cluster-ledger.test.ts` and `cluster-words.test.ts`: repeats and interruptions count against the press that moved their node's runs, a call ends once, a page sent twice is counted once, and the sentences the page shows.
- **The page.** `e2e/cluster.spec.ts` and `e2e/cluster-phone.spec.ts`: a kill at 4× empties node 2 a lease later and the cost panel says what it cost, all 300 runs finish, a leave says no call was made twice, a run opened on node 2 is marked "On Node 2" and then the node it moved to, nodes add up to five, and at 375 px one panel shows at a time with nothing scrolling sideways.

Broken to see them fail: the ledger not cutting off a killed node's calls, a node's tap noting no change of writer, and the drain's bound cut to 1 ms. Each fails at least one test.

## Consequences

- A visitor's kill is a real failover on the real code: Troupe's leases and handoffs and Steadfast's `shardRuns`, from `src/`, on scaled-down timings.
- The page shares the example's models and journal tap, so a change to either changes what the page shows. `demo/tsconfig.json` checks them without Node.
- The page's numbers are on 4 s leases in one browser. The numbers to quote are 0024's, on real processes.
- `RunTimeline`'s marks are available to any page that knows something about a run that its events don't.
