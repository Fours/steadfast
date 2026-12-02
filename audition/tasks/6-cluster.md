I'm trying out `@kylewillett/steadfast`, a TypeScript runtime for durable AI agents, built on the actor library `@kylewillett/troupe`. Both are already installed in this folder, along with TypeScript and Vitest.

I want to see an agent's runs spread across a cluster, all in one process: three nodes of an in-memory cluster, running on virtual time so tests are instant and repeatable. Please write `cluster.ts`, exporting:

```ts
import type { Model, RunReport } from '@kylewillett/steadfast';

export interface ClusterDeps {
  /** The model every run calls. */
  model: Model;
  /** Reads the last lines of a service's log. It only reads, and it can take a while. */
  readLog(service: string): Promise<string[]>;
}

export interface IncidentCluster {
  /** Starts run `runId` on `input` from node `node` (0, 1 or 2), and resolves with its report. */
  start(node: number, runId: string, input: string): Promise<RunReport>;
  /** Follows run `runId`, started from another node, from node `node`, and resolves with its report. */
  follow(node: number, runId: string): Promise<RunReport>;
  /** Node `node` leaves the cluster gracefully, as it would for a deploy, and stops. */
  leave(node: number): Promise<void>;
  /** Moves virtual time forward by `ms`, running everything that's due. */
  advance(ms: number): Promise<void>;
  /** Stops every node that's still up. */
  shutdown(): Promise<void>;
}

export function startCluster(deps: ClusterDeps): Promise<IncidentCluster>;
```

- `startCluster` starts three nodes and resolves once all three are up.
- Each run is of one agent, named `triage`, on `deps.model`, with one tool, `read_log`, which takes `{ service: string }` and returns `deps.readLog(service)`.
- Runs are spread across the nodes, each run on one node at a time, and can be started or followed from any node that's up, whichever node it's on.
- When a node leaves, its runs carry on on the other nodes. A leave is planned, so it mustn't cut a log read off in the middle, or make one twice.
- Since everything runs on virtual time, `start`, `follow` and `leave` may need time to pass before they resolve. The caller moves time on with `advance` while waiting, like this:

  ```ts
  const report = cluster.start(0, 'incident-1', 'Checkout is returning 502s.');
  await cluster.advance(5_000);
  console.log(await report);
  ```

Write a Vitest test in `cluster.test.ts` that starts several runs from one node, follows them from another, has a third node leave while their log reads are in flight, and checks every run finishes. Use a scripted model, with no real model calls. Run it with `npx vitest run`, and make sure it passes.
