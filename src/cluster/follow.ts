// Following a run on a cluster from any node (decision 0021). A follower is a local actor on the
// caller's node. It watches the run and renews the watch, so the run's next incarnation, on
// whichever node, finds it again. Progress is told at most once, so the follower fills any gap in
// a run's `seq`s from the journal, and hands its listener every event of the tree once, in order.

import { actor, type ActorDef, type ActorRef, type Result } from '@kylewillett/troupe';
import type { StoredEvent } from '@kylewillett/troupe/persistence';
import type { Agent } from '../agent.js';
import { isPlanted } from '../internal/plants.js';
import { isDelegation } from '../run/sub-run.js';
import type {
  RunEvent,
  RunLimits,
  RunMsg,
  RunProgress,
  RunReport,
  StartReply,
} from '../run/types.js';
import { askAgain } from './ask-again.js';

/**
 * Why a cluster run handle's `done` rejected: `start` asked for a run that had started already
 * with another input, so the run it would follow isn't the one asked for.
 */
export class RunConflictError extends Error {
  /** The run's id. */
  readonly runId: string;

  /** Says which run had started with another input. */
  constructor(runId: string) {
    super(`The run ${runId} has started already, with another input`);
    this.name = 'RunConflictError';
    this.runId = runId;
  }
}

/** How long a failed read of the journal waits before it's tried again, in ms. */
export const READ_AGAIN_MS = 1_000;
/**
 * How long a read of the journal may take before it counts as failed, in ms. A read has no
 * timeout of its own, and one whose answer is lost would hold the follower's gap open for good.
 */
export const READ_TIMEOUT_MS = 5_000;
/** Events per journal read. */
const PAGE = 500;

/** What {@link follower} takes. */
export interface FollowerOptions {
  /** The root's agent, to read the tree's journals with. */
  readonly agent: Agent;
  /** The root run's id. */
  readonly runId: string;
  /** The root, through sharding. */
  readonly ref: ActorRef<RunMsg>;
  /** What to start the run with. Missing to follow a run started elsewhere. */
  readonly start?: { readonly input: string; readonly limits?: RunLimits };
  /** Told the tree's progress, each event once and in order. Missing to hear only the report. */
  readonly onProgress?: (progress: RunProgress) => void;
  /** How long each watch lasts, in ms. It's renewed every third of that. */
  readonly watchMs: number;
  /** How long to go on asking for `start`'s answer, in ms. */
  readonly timeoutMs: number;
  /** Called once, with the report or why there's none. */
  readonly settle: (result: Result<RunReport>) => void;
}

type Heard = Extract<RunProgress, { readonly type: 'journaled' | 'resumed' }>;

type FollowMsg =
  | RunProgress
  | RunReport
  | { readonly type: 'renew' }
  | { readonly type: 'startReplied'; readonly result: Result<StartReply> }
  | {
      readonly type: 'read';
      readonly runId: string;
      readonly result: Result<readonly StoredEvent[]>;
    }
  | { readonly type: 'readAgain'; readonly runId: string }
  | { readonly type: 'readTimedOut'; readonly runId: string };

/** Where the follower is with one run of the tree. */
interface Followed {
  /** The last `seq` handed to the listener. */
  readonly seq: number;
  /** The `seq` a read in flight reads up to. Missing when there's none. */
  readonly readingTo?: number;
  /** What arrived while a read was in flight, to hand on after it. */
  readonly held: readonly Heard[];
}

interface FollowState {
  /**
   * Each run of the tree the follower has heard from, by id. Entries, since state is a plain
   * value, and a run id can be a name `Object.prototype` has.
   */
  readonly runs: readonly (readonly [runId: string, run: Followed])[];
  /** The root's report, held until no read is in flight. */
  readonly report?: RunReport;
}

/** Every agent under `root` through its delegations, `root` included. */
function agentsUnder(root: Agent): Agent[] {
  const found: Agent[] = [];
  const visit = (a: Agent): void => {
    if (found.includes(a)) return;
    found.push(a);
    for (const t of a.tools) if (isDelegation(t)) visit(t.delegatesTo);
  };
  visit(root);
  return found;
}

/** Events `from` to `to` of one stream, in pages. */
async function readStream(
  agent: Agent,
  runId: string,
  from: number,
  to: number,
): Promise<StoredEvent[]> {
  const id = agent.persistenceId(runId);
  const events: StoredEvent[] = [];
  for (let next = from; next <= to;) {
    const page = await agent.persistence.journal.read(id, next, Math.min(PAGE, to - next + 1));
    events.push(...page);
    if (page.length === 0) break;
    next = (page.at(-1)?.seq ?? to) + 1;
  }
  return events;
}

/**
 * An actor that follows run `runId`: it starts it if asked to, watches it, renews the watch, hands
 * `onProgress` the tree's events in order, filling gaps from the journal, and settles with the
 * root's first report, then stops. It never gives up because a node died.
 */
export function follower(opts: FollowerOptions): ActorDef<FollowMsg, FollowState> {
  const { agent, runId, ref, start, onProgress, watchMs, timeoutMs, settle } = opts;
  const agents = agentsUnder(agent);
  let settled = false;
  /** Fails the read in flight for a run, by its id, when its timeout fires first. */
  const timeouts = new Map<string, (error: Error) => void>();
  const finish = (result: Result<RunReport>): void => {
    if (settled) return;
    settled = true;
    settle(result);
  };

  /** A sub-run's agent isn't in its id, so its stream is the one of the tree's agents with events. */
  const read = async (id: string, from: number, to: number): Promise<readonly StoredEvent[]> => {
    if (id === runId) return readStream(agent, id, from, to);
    for (const candidate of agents) {
      if (candidate === agent) continue;
      const events = await readStream(candidate, id, from, to);
      if (events.length > 0) return events;
    }
    return [];
  };

  /** Watches the run, or renews the watch, for `watchMs`, with `self` as its listener. */
  const watch = (self: ActorRef<FollowMsg>): void => {
    ref.tell({
      type: 'watch',
      reportTo: self,
      ...(onProgress === undefined ? {} : { progressTo: self }),
      forMs: watchMs,
    });
  };

  return actor<FollowMsg, FollowState>({
    initial: (ctx) => {
      // Before `start`, on the same connection, so the watch is there when the run begins.
      watch(ctx.self);
      if (!isPlanted(agent, 'no-renewal')) {
        ctx.timers.startPeriodic('renew', { type: 'renew' }, Math.max(1, Math.floor(watchMs / 3)));
      }
      if (start !== undefined) {
        const self = ctx.self;
        ctx.spawn(
          askAgain<StartReply>({
            to: ref,
            build: (replyTo) => ({
              type: 'start',
              input: start.input,
              ...(start.limits === undefined ? {} : { limits: start.limits }),
              replyTo,
            }),
            timeoutMs,
            what: `start ${runId}`,
            settle: (result) => {
              self.tell({ type: 'startReplied', result });
            },
          }),
          'start',
        );
      }
      return { runs: [] };
    },
    receive: (state, msg, ctx) => {
      const tellListener = (progress: RunProgress): void => {
        try {
          onProgress?.(progress);
        } catch (error) {
          ctx.log.error(`follow: onProgress threw for ${runId}`, { error });
        }
      };

      const startRead = (id: string, from: number, to: number): void => {
        const timedOut = new Promise<never>((_, reject) => {
          timeouts.set(id, reject);
        });
        ctx.timers.startSingle(
          `timeout:${id}`,
          { type: 'readTimedOut', runId: id },
          READ_TIMEOUT_MS,
        );
        ctx.pipeToSelf(Promise.race([read(id, from, to), timedOut]), (result) => ({
          type: 'read',
          runId: id,
          result,
        }));
      };

      /** Hands on what's heard from one run, or holds it behind a read of what's missing. */
      const hear = (runs: Map<string, Followed>, heard: Heard): void => {
        const id = heard.runId;
        const run = runs.get(id) ?? { seq: 0, held: [] };
        if (run.readingTo !== undefined) {
          runs.set(id, { ...run, held: [...run.held, heard] });
          return;
        }
        // Everything up to `resumed`'s seq is in the journal. A `journaled` message's own event
        // comes with it, so only those before it are read.
        const upTo = heard.type === 'resumed' ? heard.seq : heard.seq - 1;
        if (upTo > run.seq) {
          startRead(id, run.seq + 1, upTo);
          runs.set(id, { ...run, readingTo: upTo, held: [heard] });
          return;
        }
        if (heard.type === 'resumed') {
          tellListener(heard);
          runs.set(id, run);
          return;
        }
        // Told once already: a renewal can't repeat an event, but a read can overtake one.
        if (heard.seq <= run.seq) return;
        tellListener(heard);
        runs.set(id, { ...run, seq: heard.seq });
      };

      /** Settles with the report once nothing is still to be read. */
      const settleIfDone = (next: FollowState): FollowState => {
        const reading = next.runs.some(([, r]) => r.readingTo !== undefined);
        if (next.report !== undefined && !reading) {
          finish({ ok: true, value: next.report });
          ctx.stop();
        }
        return next;
      };

      /** Ends the follow if its `start` failed, or found the run started with another input. */
      const startReplied = (result: Result<StartReply>): void => {
        if (!result.ok) {
          finish({ ok: false, error: result.error });
          ctx.stop();
        } else if (!result.value.started && !result.value.sameInput) {
          finish({ ok: false, error: new RunConflictError(runId) });
          ctx.stop();
        }
      };

      /** Hands on what a read of a run's journal found, and what was held behind it. */
      const readReturned = (msg: Extract<FollowMsg, { readonly type: 'read' }>): FollowState => {
        ctx.timers.cancel(`timeout:${msg.runId}`);
        timeouts.delete(msg.runId);
        const run = new Map(state.runs).get(msg.runId);
        if (run?.readingTo === undefined) return state;
        if (!msg.result.ok) {
          ctx.log.warn(`follow: reading ${msg.runId}'s journal failed, and will be tried again`, {
            error: msg.result.error,
          });
          ctx.timers.startSingle(
            `read:${msg.runId}`,
            { type: 'readAgain', runId: msg.runId },
            READ_AGAIN_MS,
          );
          return state;
        }
        let seq = run.seq;
        for (const stored of msg.result.value) {
          if (stored.seq !== seq + 1) continue;
          seq = stored.seq;
          // The run's events are its own and have no schema, as its recovery reads them.
          tellListener({
            type: 'journaled',
            runId: msg.runId,
            seq,
            event: stored.event as RunEvent,
          });
        }
        if (seq < run.readingTo) {
          // The journal had less than the run had told, which a read that raced a write can
          // see. Read the rest again shortly, rather than at once.
          ctx.timers.startSingle(
            `read:${msg.runId}`,
            { type: 'readAgain', runId: msg.runId },
            READ_AGAIN_MS,
          );
          const runs = new Map(state.runs);
          runs.set(msg.runId, { ...run, seq });
          return { ...state, runs: [...runs] };
        }
        const runs = new Map(state.runs);
        runs.set(msg.runId, { seq, held: [] });
        for (const heard of run.held) hear(runs, heard);
        return settleIfDone({ ...state, runs: [...runs] });
      };

      switch (msg.type) {
        case 'journaled':
        case 'resumed': {
          const runs = new Map(state.runs);
          hear(runs, msg);
          return { ...state, runs: [...runs] };
        }
        case 'text':
          // A preview, never journaled, so there's nothing to fill or order.
          tellListener(msg);
          return state;
        case 'runFinished':
          // Every renewal of a finished run's watch repeats its report. The first one counts.
          if (msg.runId !== runId || state.report !== undefined) return state;
          return settleIfDone({ ...state, report: msg });
        case 'renew':
          watch(ctx.self);
          return state;
        case 'startReplied':
          startReplied(msg.result);
          return state;
        case 'readTimedOut':
          timeouts.get(msg.runId)?.(new Error(`no answer in ${String(READ_TIMEOUT_MS)} ms`));
          timeouts.delete(msg.runId);
          return state;
        case 'read':
          return readReturned(msg);
        case 'readAgain': {
          const run = new Map(state.runs).get(msg.runId);
          if (run?.readingTo !== undefined) startRead(msg.runId, run.seq + 1, run.readingTo);
          return state;
        }
        default:
          // Progress of a type this version doesn't know, from a node on a later one in a rolling
          // deploy: a minor version can add types (decision 0028), and a follower skips them.
          return state;
      }
    },
    onSignal: (state, signal) => {
      if (signal.type === 'postStop') {
        finish({ ok: false, error: new Error(`follow: stopped before ${runId} reported`) });
      }
      return state;
    },
  });
}
