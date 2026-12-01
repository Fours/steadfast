// The cluster's log in plain words. The processes write JSON lines (log.ts), which the multi-process
// test and the smoke script read. This turns them into what a person watching wants to know: how
// far the runs have got, which node is working on how many, when a node goes quiet, and when its
// runs carry on elsewhere, from their journals. Pure: lines and their times in, sentences out.
// narrate.ts feeds it `docker compose logs`, and scripts/cluster-smoke.ts checks its state.

/** Where one run was last seen working. */
export interface RunState {
  /** The node that made its last call, such as `node-1`. */
  node: string;
  /** When, in ms. */
  lastCallAt: number;
}

/** A run that made a call from another node than its last. */
export interface Move {
  readonly run: string;
  readonly from: string;
  readonly to: string;
  /** From its last call on `from` to its first on `to`, in ms. */
  readonly gapMs: number;
  /** Whether `from` had stopped answering by then: a failover rather than a handoff. */
  readonly failover: boolean;
  readonly at: number;
}

/** How often the story sums up, in ms. */
export const SUMMARY_EVERY_MS = 10_000;

/** `node-2:2552` or `node-2:2552#123` to `node-2`. */
export function nodeName(addressOrNode: string): string {
  const host = addressOrNode.split('#')[0] ?? addressOrNode;
  const colon = host.lastIndexOf(':');
  return colon === -1 ? host : host.slice(0, colon);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

type Line = Record<string, unknown> & { ev?: unknown };

/** The dispatcher's last word: what the tables say once every run has finished. */
export interface Summary {
  readonly outcomes: Readonly<Record<string, number>>;
  readonly pages: number;
  readonly pagesSentTwice: number;
  readonly calls: { readonly model: number; readonly tool: number };
  readonly repeated: { readonly model: number; readonly tool: number };
  readonly byNode: Readonly<Record<string, number>>;
}

/** The story so far. Feed it every line, in order, with the time it was written. */
export class Story {
  /** Every unfinished run that has made a call, by id. */
  readonly runs = new Map<string, RunState>();
  /** Every run that has carried on from another node, in order. */
  readonly moves: Move[] = [];
  /** Nodes marked down, and not back since. */
  readonly down = new Set<string>();
  /** The dispatcher's summary, once every run has finished. */
  summary: Summary | undefined;
  /** How many runs have finished, by the dispatcher's handles. */
  finished = 0;
  /** Anything that should never happen, such as a page sent twice. */
  readonly problems: string[] = [];

  private start: number | undefined;
  private nextSummary = 0;
  private total = 0;
  private started = 0;
  private pendingMoves: Move[] = [];
  private readonly unreachable = new Set<string>();
  private readonly incarnations = new Map<string, number>();

  /**
   * One line a process wrote, and the sentences it adds to the story, each starting with the
   * seconds since the first line. Lines that aren't JSON, such as Postgres's, add nothing.
   * @param service The process, such as `node-1` or `dispatcher`.
   * @param at When it was written, in ms on any clock, as long as it's the same one throughout.
   */
  read(service: string, text: string, at: number): string[] {
    let line: Line;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];
      line = parsed as Line;
    } catch {
      return [];
    }
    if (this.start === undefined) {
      this.start = at;
      this.nextSummary = at + SUMMARY_EVERY_MS;
    }
    const out: string[] = [];
    if (at >= this.nextSummary) {
      // Stamped with the moment it sums up to, not the line that came after it.
      const stamp = this.clock(this.nextSummary);
      out.push(...this.sumUp().map((sentence) => `${stamp}  ${sentence}`));
      while (this.nextSummary <= at) this.nextSummary += SUMMARY_EVERY_MS;
    }
    const stamp = this.clock(at);
    out.push(...this.sentences(service, line, at).map((sentence) => `${stamp}  ${sentence}`));
    return out;
  }

  /** The unfinished runs each node was last seen working on. */
  working(): Map<string, number> {
    const byNode = new Map<string, number>();
    for (const { node } of this.runs.values()) byNode.set(node, (byNode.get(node) ?? 0) + 1);
    return byNode;
  }

  private clock(at: number): string {
    return `${((at - (this.start ?? at)) / 1000).toFixed(1)}s`.padStart(7);
  }

  private sumUp(): string[] {
    const out: string[] = [];
    if (this.total > 0 && this.summary === undefined) {
      const working = [...this.working()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([node, n]) => `${node} ${count(n)}`);
      out.push(
        `${count(this.started)} of ${count(this.total)} runs started, ${count(this.finished)} finished.` +
          (working.length > 0 ? ` Working: ${working.join(', ')}.` : ''),
      );
    }
    out.push(...this.flushMoves());
    return out;
  }

  /** The moves since the last summary, grouped by where from and how. */
  private flushMoves(): string[] {
    const groups = new Map<string, Move[]>();
    for (const move of this.pendingMoves) {
      const key = `${move.from}|${String(move.failover)}`;
      groups.set(key, [...(groups.get(key) ?? []), move]);
    }
    this.pendingMoves = [];
    return [...groups.values()].map((moves) => {
      const [first] = moves;
      if (first === undefined) return '';
      const to = [...new Set(moves.map((m) => m.to))].sort();
      const gaps = moves.map((m) => m.gapMs).sort((a, b) => a - b);
      const median = gaps[Math.floor(gaps.length / 2)] ?? 0;
      const how = first.failover
        ? `carried on from their journals on ${to.join(' and ')}, a median ${seconds(median)} after their last call on ${first.from}`
        : `were handed off to ${to.join(' and ')} between steps, a median ${seconds(median)} after their last call there`;
      return `${plural(moves.length, 'run')} from ${first.from} ${how}.`;
    });
  }

  private sentences(service: string, line: Line, at: number): string[] {
    switch (line.ev) {
      case 'up':
        return [
          line['host'] === false
            ? 'The dispatcher is in the cluster. It hosts no runs, and reaches each by its id.'
            : `${service} is up, and hosts incident runs.`,
        ];
      case 'dispatching': {
        this.total = Number(line['runs']);
        const rate = Number(line['startRate']);
        return [
          `The dispatcher opens ${plural(this.total, 'incident run')}` +
            (rate > 0 ? `, ${count(rate)} a second.` : ', as fast as the cluster journals them.') +
            ' An on-call bot approves each page.',
        ];
      }
      case 'started':
        this.started++;
        return [];
      case 'allStarted':
        this.started = Number(line['runs']);
        return [
          `All ${count(this.started)} runs have started, in ${seconds(Number(line['ms']))}: ` +
            `${count(Number(line['perSecond']))} a second.`,
        ];
      case 'call':
        return this.call(line, at);
      case 'finished':
        this.finished++;
        this.runs.delete(String(line['run']));
        return [];
      case 'summary':
        return this.finish(line);
      case 'reachability':
        return this.reachability(line);
      case 'memberUp':
        return this.memberUp(line);
      case 'memberDown': {
        const node = nodeName(String(line['address']));
        if (this.down.has(node)) return [];
        this.down.add(node);
        const working = this.working().get(node) ?? 0;
        return [
          `${node} has been silent too long, and is marked down. Its ${plural(working, 'run')} ` +
            'will carry on elsewhere once their shards’ leases expire.',
        ];
      }
      case 'leaving':
        return [
          `${service} is leaving gracefully: its runs finish the calls they’re making, then move.`,
        ];
      case 'left':
        return [`${service} has handed off its runs, and stopped.`];
      case 'downed':
        return [`${service} is marked down, and restarts as a new node.`];
      case 'failed':
        return [`${String(line['path'])} failed on ${service}.`];
      case 'log':
        if (JSON.stringify(line).includes('JournalConflictError')) {
          const problem = `${service} hit a JournalConflictError: two incarnations of a run wrote at once.`;
          this.problems.push(problem);
          return [problem];
        }
        return line['level'] === 'error'
          ? [`${service} logged an error: ${String(line['msg'])}`]
          : [];
      default:
        return [];
    }
  }

  private call(line: Line, at: number): string[] {
    const run = String(line['run']);
    const node = nodeName(String(line['node']));
    const before = this.runs.get(run);
    this.runs.set(run, { node, lastCallAt: at });
    if (before === undefined || before.node === node) return [];
    const move: Move = {
      run,
      from: before.node,
      to: node,
      gapMs: at - before.lastCallAt,
      failover: this.down.has(before.node) || this.unreachable.has(before.node),
      at,
    };
    this.moves.push(move);
    this.pendingMoves.push(move);
    return [];
  }

  private finish(line: Line): string[] {
    const summary = line as unknown as Summary;
    this.summary = summary;
    const outcomes = Object.entries(summary.outcomes)
      .map(([outcome, n]) => `${count(n)} ${outcome}`)
      .join(', ');
    const total = Object.values(summary.outcomes).reduce((a, b) => a + b, 0);
    const byNode = Object.entries(summary.byNode)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([node, n]) => `${nodeName(node)} ${count(n)}`)
      .join(', ');
    const out = [
      ...this.flushMoves(),
      `All ${count(total)} runs have finished: ${outcomes}.`,
      `Runs that worked on each node, counting a run once on every node it moved to: ${byNode}.`,
      `Kills cost ${plural(summary.repeated.model, 'model call')} made again, the ones in flight, ` +
        `and ${plural(summary.repeated.tool, 'tool call')} that are safe to repeat.`,
    ];
    if (summary.pagesSentTwice > 0) {
      const problem = `${plural(summary.pagesSentTwice, 'page')} went out twice.`;
      this.problems.push(problem);
      out.push(problem);
    } else {
      out.push(`${count(summary.pages)} pages went out, and none twice.`);
    }
    return out;
  }

  private reachability(line: Line): string[] {
    const node = nodeName(String(line['address']));
    if (line['reachable'] === false) {
      if (this.unreachable.has(node) || this.down.has(node)) return [];
      this.unreachable.add(node);
      return [`${node} stopped answering heartbeats. Its runs have gone quiet.`];
    }
    if (!this.unreachable.delete(node)) return [];
    return [`${node} is answering heartbeats again.`];
  }

  private memberUp(line: Line): string[] {
    const node = nodeName(String(line['address']));
    const uid = Number(line['uid']);
    const known = this.incarnations.get(node);
    this.incarnations.set(node, uid);
    if (known === undefined || known === uid) return [];
    this.down.delete(node);
    this.unreachable.delete(node);
    return [`${node} is back, as a new incarnation. Runs will move to it, between their steps.`];
  }
}
