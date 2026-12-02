// What the cluster page counts: every model and tool call as it starts and ends, every page the
// pager sends, and each button press, so the counter can say what a press cost. It's the page's
// version of the cluster example's tables (examples/cluster/tables.ts): a call is keyed as there,
// `<runId>:model:<step>` for a model call and the idempotency key for a tool call, so a call made
// again after a failover, on another node, is the same key a second time.

/** A button that moves runs between nodes. */
export type Press = 'kill' | 'restart' | 'add' | 'leave';

/** What moving runs cost. */
export interface Cost {
  /** Calls started again with a key that had started before: what a kill costs. */
  readonly repeated: { readonly model: number; readonly tool: number };
  /** Calls cut off before they finished: in flight on a killed node, or past a handoff's bound. */
  readonly interrupted: number;
  /** Pages sent more than once. Never any, unless something is wrong. */
  readonly pagesTwice: number;
}

/** One press, and what followed from it. */
export interface Disruption {
  readonly id: number;
  /** Virtual ms. */
  readonly at: number;
  readonly press: Press;
  /** The node pressed on. */
  readonly address: string;
  /**
   * The node incarnations whose runs this press moves: the one killed or leaving, or for a node
   * that starts, every other node, which hands it shards.
   */
  readonly from: readonly string[];
  /** Runs that were on the node when it was killed or began to leave. */
  readonly runs: number;
  /** Runs that came back on another node since, from a node in `from`. */
  readonly moved: number;
  /** Virtual ms from the press to the last run's coming back, once one has. */
  readonly backAfterMs?: number;
  readonly cost: Cost;
}

/** A call in flight. */
interface Flight {
  readonly key: string;
  readonly kind: 'model' | 'tool';
  readonly root: string;
  /** The node incarnation it runs on, `<address>#<incarnation>`. */
  readonly node: string;
}

interface MutableCost {
  repeated: { model: number; tool: number };
  interrupted: number;
  pagesTwice: number;
}

interface MutableDisruption {
  readonly id: number;
  readonly at: number;
  readonly press: Press;
  readonly address: string;
  readonly from: readonly string[];
  readonly runs: number;
  moved: number;
  backAfterMs?: number;
  readonly cost: MutableCost;
}

const noCost = (): MutableCost => ({
  repeated: { model: 0, tool: 0 },
  interrupted: 0,
  pagesTwice: 0,
});

/** A root run's id: a sub-run's id up to its first `/`. */
export function rootOf(runId: string): string {
  const slash = runId.indexOf('/');
  return slash === -1 ? runId : runId.slice(0, slash);
}

/** The key of a model call, as the cluster example's table has it. */
export const modelKey = (runId: string, step: number): string => `${runId}:model:${String(step)}`;

/** Every call and page, and what each press cost. */
export class Ledger {
  readonly #flights = new Map<number, Flight>();
  /** By key: how many times it started, and the node incarnation it last started on. */
  readonly #starts = new Map<string, { count: number; node: string }>();
  readonly #pages = new Map<string, number>();
  /** Calls in flight, by root and kind, for what a run is doing. */
  readonly #byRoot = new Map<string, { model: number; tool: number }>();
  readonly #disruptions: MutableDisruption[] = [];
  readonly #total: MutableCost = noCost();
  readonly #calls = { model: 0, tool: 0 };
  #next = 0;

  /** Records a call as it starts, and returns a token to end it with. */
  start(kind: 'model' | 'tool', key: string, node: string): number {
    const token = this.#next++;
    // Both kinds of key start with the run's id, which has no `:`.
    const root = rootOf(key.split(':', 1)[0] ?? key);
    this.#flights.set(token, { key, kind, root, node });
    this.#calls[kind]++;
    const counts = this.#byRoot.get(root) ?? { model: 0, tool: 0 };
    counts[kind]++;
    this.#byRoot.set(root, counts);
    const before = this.#starts.get(key);
    if (before !== undefined) {
      this.#total.repeated[kind]++;
      const blamed = this.#blame(before.node);
      if (blamed !== undefined) blamed.cost.repeated[kind]++;
    }
    this.#starts.set(key, { count: (before?.count ?? 0) + 1, node });
    return token;
  }

  /** The call finished. Does nothing for a call already ended or interrupted. */
  finish(token: number): void {
    this.#end(token);
  }

  /** The call was cut off. Does nothing for a call already ended or interrupted. */
  interrupt(token: number): void {
    const flight = this.#end(token);
    if (flight === undefined) return;
    this.#total.interrupted++;
    const blamed = this.#blame(flight.node);
    if (blamed !== undefined) blamed.cost.interrupted++;
  }

  /** A node was killed: every call in flight on it is cut off. */
  killed(node: string): void {
    for (const [token, flight] of [...this.#flights]) {
      if (flight.node === node) this.interrupt(token);
    }
  }

  /** The pager sent a page with this idempotency key. */
  page(key: string): void {
    const count = (this.#pages.get(key) ?? 0) + 1;
    this.#pages.set(key, count);
    if (count === 2) {
      this.#total.pagesTwice++;
      const latest = this.#disruptions.at(-1);
      if (latest !== undefined) latest.cost.pagesTwice++;
    }
  }

  /** Records a press, and returns its id. */
  press(at: number, press: Press, address: string, from: readonly string[], runs: number): number {
    const id = this.#disruptions.length;
    this.#disruptions.push({ id, at, press, address, from, runs, moved: 0, cost: noCost() });
    return id;
  }

  /** A run came back at `at` on another node, having been on node incarnation `from`. */
  moved(from: string, at: number): void {
    const blamed = this.#blame(from);
    if (blamed === undefined) return;
    blamed.moved++;
    blamed.backAfterMs = at - blamed.at;
  }

  /** Calls in flight in `root`'s tree, by kind. */
  inFlight(root: string): { readonly model: number; readonly tool: number } {
    return this.#byRoot.get(root) ?? { model: 0, tool: 0 };
  }

  /** Pages sent, counting each key once. */
  get pages(): number {
    return this.#pages.size;
  }

  /** Calls started, by kind. */
  get calls(): { readonly model: number; readonly tool: number } {
    return { ...this.#calls };
  }

  /** What every press together cost, and anything no press explains. */
  get total(): Cost {
    return copyCost(this.#total);
  }

  /** Every press, oldest first. */
  disruptions(): readonly Disruption[] {
    return this.#disruptions.map((d) => ({ ...d, from: [...d.from], cost: copyCost(d.cost) }));
  }

  #end(token: number): Flight | undefined {
    const flight = this.#flights.get(token);
    if (flight === undefined) return undefined;
    this.#flights.delete(token);
    const counts = this.#byRoot.get(flight.root);
    if (counts !== undefined) counts[flight.kind]--;
    return flight;
  }

  /** The latest press that moves runs off node incarnation `node`. */
  #blame(node: string): MutableDisruption | undefined {
    for (let i = this.#disruptions.length - 1; i >= 0; i--) {
      const d = this.#disruptions[i];
      if (d?.from.includes(node) === true) return d;
    }
    return undefined;
  }
}

function copyCost(cost: MutableCost): Cost {
  return {
    repeated: { ...cost.repeated },
    interrupted: cost.interrupted,
    pagesTwice: cost.pagesTwice,
  };
}
