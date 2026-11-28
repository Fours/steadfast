// Incident 4211 in the browser: the whole demo, its storage and clock, and what the page's buttons
// do. The real package runs here, on scripted models paced on virtual time, with in-memory
// storage, so the page needs no backend and no key (decision 0013).

import {
  createActorSystem,
  type ActorSystem,
  type Logger,
  type Scheduler,
} from '@kylewillett/troupe';
import { inMemoryPersistence, type Persistence } from '@kylewillett/troupe/persistence';
import { ManualScheduler, seededRandom } from '@kylewillett/troupe/testkit';
import {
  readRun,
  startRun,
  type Agent,
  type DecideReply,
  type JsonValue,
  type Outcome,
  type RunHandle,
  type RunProgress,
} from '@kylewillett/steadfast';
import { scriptedModel } from '@kylewillett/steadfast/testkit';
import {
  incidentAgents,
  INPUT,
  type IncidentAgents,
} from '../../../examples/incident-triage/incident/agents.ts';
import {
  narrator,
  waitingApprovals,
  type Narration,
} from '../../../examples/incident-triage/incident/narrate.ts';
import { ANALYST, TRIAGE } from '../../../examples/incident-triage/incident/script.ts';
import { incidentTools, type ToolName } from '../../../examples/incident-triage/incident/tools.ts';
import { DrivenClock, SettleError, type Speed } from './clock.ts';
import { faults as noFaults, type Faults } from './faults.ts';
import { pacedModel, requestLog, type Pace, type RequestLog } from './paced-model.ts';
import { startProcess, type Process, type Write } from './process.ts';

/** The first incident's number. Each new one takes the next. */
export const FIRST_INCIDENT = 4211;
/** How long the process stays down after a kill, in virtual ms. */
export const DOWN_MS = 2_000;
/** Who decides on the page, for the journal. */
export const VISITOR = 'visitor';
/** The note every decision carries, which a denial tells the model. */
export const VISITOR_NOTE = 'Decided on the demo page.';
/**
 * The agents' wall clock at virtual time 0: 14:18 UTC on the day of the incident, fifteen minutes
 * after checkout's first 502. Fixed, so the same presses give the same journals.
 */
export const START_AT = Date.UTC(2026, 10, 28, 14, 18);
/** How long each tool takes, in virtual ms. */
export const TOOL_MS: Readonly<Record<ToolName, number>> = {
  query_metrics: 1_000,
  read_log: 1_500,
  page_oncall: 2_000,
};

/** A call waiting for the visitor's decision, from progress or from the journal. */
export interface ApprovalCard {
  readonly runId: string;
  readonly callId: string;
  readonly tool: string;
  readonly input: JsonValue;
  /** The question the card asks, such as "Approve page_oncall to payments?". */
  readonly question: string;
}

/** A page that went out, to whom, and from which process. */
export interface Page {
  readonly team: string;
  readonly summary: string;
  readonly generation: number;
}

/** What the demo tells the page, in order. */
export type DemoEvent =
  /** Progress from a live process. A killed process is heard no more. */
  | { readonly type: 'progress'; readonly progress: RunProgress }
  /** The progress, told in words and the example's lines. */
  | { readonly type: 'narration'; readonly narration: Narration }
  /** The cards to show now, which changed. */
  | { readonly type: 'approvals'; readonly cards: readonly ApprovalCard[] }
  /** The process died, or a new one started. */
  | { readonly type: 'process'; readonly up: boolean; readonly generation: number }
  | { readonly type: 'page'; readonly page: Page }
  /** An incident's root run finished. */
  | { readonly type: 'finished'; readonly runId: string; readonly outcome: Outcome };

/** Options for {@link incidentDemo}. */
export interface IncidentDemoOptions {
  /** Resolves after one turn of the event loop (see `DrivenClockOptions`). */
  readonly yieldToEventLoop: () => Promise<void>;
  /** The seed for every chance in the story: the backoffs' jitter. Default 1. */
  readonly seed?: number;
  /** The speed to start at. Default 1. */
  readonly speed?: Speed;
  /** How fast the models write. Default {@link READING_PACE}. */
  readonly pace?: Pace;
  /** Where the systems log. Default: nowhere, since the page tells the story from progress. */
  readonly logger?: Logger;
  /**
   * Called after each write any process makes, with how many events the storage holds in all.
   * Tests kill the process here, to kill it at every event.
   */
  readonly onStored?: (write: Write & { readonly total: number }) => void;
}

/** The demo, running. */
export interface IncidentDemo {
  /** Moves virtual time, from the page's animation frames. */
  readonly clock: DrivenClock;
  /** The storage every process shares: what a kill leaves. */
  readonly persistence: Persistence;
  /** The agents, on the shared storage, for reading runs back. Their models are never called. */
  readonly readers: IncidentAgents;
  /** The system running now, or the last one while the process is down. */
  readonly system: ActorSystem;
  /** Whether the process is running. */
  readonly up: boolean;
  /** How many times the process has been started again. */
  readonly generation: number;
  /** The incidents' root run ids, oldest first. */
  readonly incidents: readonly string[];
  /** The incident running now, if any. */
  readonly running: string | undefined;
  /** The calls waiting for a decision now. */
  readonly approvals: readonly ApprovalCard[];
  /** Every page that went out. */
  readonly pages: readonly Page[];
  /** What each agent's model was asked, across processes. */
  readonly requests: { readonly triage: RequestLog; readonly analyst: RequestLog };
  readonly faults: Faults;
  /** Calls `listener` with everything that happens from now on. */
  subscribe(listener: (event: DemoEvent) => void): () => void;
  /**
   * Calls `listener` with the system now, and with each new one a restart makes, before its runs
   * spawn, so an inspector attached to it sees every spawn.
   */
  onSystem(listener: (system: ActorSystem) => void): () => void;
  // The buttons. Each runs in the clock's next turn.
  /**
   * Starts the next incident, 4211 first, and resolves with its run id.
   * @throws Error, through the promise, while an incident is running or the process is down.
   */
  start(): Promise<string>;
  /** Rate-limits the next model call anywhere in the tree. */
  rateLimit(): Promise<void>;
  /** Fails the next two calls to `read_log` or `query_metrics`. */
  toolOutage(): Promise<void>;
  /**
   * Kills the process at once, whatever it's doing, then starts a new one {@link DOWN_MS} later,
   * on the same storage, which spawns every incident that hadn't finished. Resolves once the old
   * system has stopped. Does nothing while the process is down.
   */
  kill(): Promise<void>;
  /**
   * The visitor's decision on a waiting call. `unknownRun` while the process is down, or when it's
   * killed before it answers.
   */
  decide(runId: string, callId: string, approved: boolean): Promise<DecideReply>;
  /** Cancels the running incident, and every run under it. */
  cancel(): Promise<void>;
  /** Terminates the system. */
  dispose(): Promise<void>;
}

const QUIET: Logger = { debug() {}, info() {}, warn() {}, error() {} };

/** A run's root: the part of its id before the first `/`. */
const rootOf = (runId: string): string => runId.split('/')[0] ?? runId;

/** The question a card asks. */
export function questionFor(tool: string, input: JsonValue): string {
  const team =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? (input as Readonly<Record<string, JsonValue>>).team
      : undefined;
  return `Approve ${tool}${typeof team === 'string' ? ` to ${team}` : ''}?`;
}

/** The agents' clock and the journal's: the fixed start plus virtual time. */
const wallClock = (scheduler: Scheduler) => (): number => START_AT + scheduler.now();

/**
 * Opens incident 4211's demo on a {@link ManualScheduler}, with seeded chance, so the same seed
 * and the same presses at the same virtual times tell the same story. Nothing runs until the clock
 * moves.
 */
export function incidentDemo(opts: IncidentDemoOptions): IncidentDemo {
  const { seed = 1, logger = QUIET } = opts;
  const scheduler = new ManualScheduler();
  const clock = new DrivenClock({
    scheduler,
    yieldToEventLoop: opts.yieldToEventLoop,
    speed: opts.speed ?? 1,
  });
  const persistence = inMemoryPersistence({ clock: wallClock(scheduler) });
  const armed = noFaults();
  const requests = { triage: requestLog(), analyst: requestLog() };
  const listeners = new Set<(event: DemoEvent) => void>();
  const watchers = new Set<(system: ActorSystem) => void>();
  const narration = narrator();
  const cards = new Map<string, ApprovalCard>();
  const incidents: string[] = [];
  const finished = new Set<string>();
  const pages: Page[] = [];
  let stored = 0;

  const emit = (event: DemoEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const cardsChanged = (): void => {
    emit({ type: 'approvals', cards: [...cards.values()] });
  };

  // Reading needs the agents' journals and names, never their models: these throw if called.
  const readers = incidentAgents({
    models: { triage: scriptedModel([]), analyst: scriptedModel([]) },
    tools: incidentTools(),
    persistence,
    clock: wallClock(scheduler),
  });
  const readerOf = (runId: string): Agent =>
    runId.includes('/') ? readers.analyst : readers.triage;

  /** One process: its system, its agents, and the incidents it hosts. */
  interface Incarnation {
    readonly process: Process;
    readonly system: ActorSystem;
    readonly agents: IncidentAgents;
    readonly handles: Map<string, RunHandle>;
  }

  const incarnate = (generation: number): Incarnation => {
    const process = startProcess({
      generation,
      scheduler,
      persistence,
      onAppend: (write) => {
        stored += write.events;
        opts.onStored?.({ ...write, total: stored });
      },
    });
    const tools = incidentTools({
      before: async (name, signal) => {
        process.check();
        const fault = armed.takeToolFault(name);
        if (fault !== undefined) throw fault;
        await process.wait(TOOL_MS[name], signal);
      },
      onPage: (team, summary) => {
        const page = { team, summary, generation };
        pages.push(page);
        emit({ type: 'page', page });
      },
    });
    const model = (script: typeof TRIAGE, log: RequestLog) =>
      pacedModel({
        script,
        process,
        faults: armed,
        log,
        ...(opts.pace === undefined ? {} : { pace: opts.pace }),
      });
    const agents = incidentAgents({
      models: { triage: model(TRIAGE, requests.triage), analyst: model(ANALYST, requests.analyst) },
      tools,
      persistence: process.persistence,
      clock: wallClock(scheduler),
    });
    const system = createActorSystem({
      name: 'incident-demo',
      scheduler,
      // Each process gets its own stream of chance, all from the one seed.
      random: seededRandom(seed * 1_000 + generation),
      logger,
    });
    return { process, system, agents, handles: new Map() };
  };

  /** Asks again about any call the journal says is still waiting, once a run has recovered. */
  const recovered = async (life: Incarnation, runId: string, seq: number): Promise<void> => {
    const waiting = waitingApprovals(await readRun(readerOf(runId), runId, { upTo: seq }));
    if (!life.process.alive || waiting.length === 0) return;
    for (const call of waiting) {
      cards.set(`${runId} ${call.callId}`, {
        runId,
        callId: call.callId,
        tool: call.name,
        input: call.input,
        question: questionFor(call.name, call.input),
      });
    }
    cardsChanged();
  };

  const heard = (life: Incarnation, progress: RunProgress): void => {
    // A killed process is heard no more: whatever it still says never leaves it.
    if (!life.process.alive) return;
    emit({ type: 'progress', progress });
    for (const told of narration.narrate(progress)) emit({ type: 'narration', narration: told });
    const { runId } = progress;
    if (progress.type === 'resumed') {
      if (progress.seq > 0) void recovered(life, runId, progress.seq);
      return;
    }
    if (progress.type !== 'journaled') return;
    const { event } = progress;
    if (event.type === 'approvalRequested') {
      cards.set(`${runId} ${event.callId}`, {
        runId,
        callId: event.callId,
        tool: event.tool,
        input: event.input,
        question: questionFor(event.tool, event.input),
      });
      cardsChanged();
    } else if (event.type === 'approvalDecided') {
      if (cards.delete(`${runId} ${event.callId}`)) cardsChanged();
    } else if (event.type === 'runFinished') {
      let changed = false;
      for (const [key, card] of cards) {
        if (card.runId === runId) changed = cards.delete(key) || changed;
      }
      if (changed) cardsChanged();
    }
  };

  const host = (life: Incarnation, runId: string): void => {
    const handle = startRun(life.system, life.agents.triage, runId, {
      input: INPUT,
      onProgress: (progress) => {
        heard(life, progress);
      },
    });
    life.handles.set(runId, handle);
    handle.done.then(
      (report) => {
        if (!life.process.alive) return;
        finished.add(runId);
        emit({ type: 'finished', runId, outcome: report.outcome });
      },
      // The system stopped first, by a kill: the next process resumes the run.
      () => undefined,
    );
  };

  let life = incarnate(0);
  let generation = 0;
  let disposed = false;

  const running = (): string | undefined => incidents.find((id) => !finished.has(id));

  // Starts the next process, in the clock's turn, at the due time DOWN_MS after a kill.
  const restart = (): void => {
    if (disposed) return;
    generation++;
    life = incarnate(generation);
    for (const watcher of watchers) watcher(life.system);
    emit({ type: 'process', up: true, generation });
    for (const runId of incidents) if (!finished.has(runId)) host(life, runId);
  };

  // Every press runs in the clock's turn, between due times, never in the middle of a settle, so
  // where it lands in the story depends only on the virtual time.
  const press = <T>(task: () => T): Promise<T> => clock.run(() => Promise.resolve(task()));
  // An ask, made in the clock's turn and answered as time passes, so the turn ends at once.
  const query = <T>(ask: () => Promise<T>): Promise<T> =>
    clock.run(() => Promise.resolve({ answer: ask() })).then(({ answer }) => answer);

  const kill = (): Promise<void> => {
    if (!life.process.alive) return Promise.resolve();
    // At once, wherever the system is: nothing it does from here reaches the outside world.
    const dying = life;
    dying.process.kill();
    if (cards.size > 0) {
      cards.clear();
      cardsChanged();
    }
    emit({ type: 'process', up: false, generation });
    return clock.run(async ({ settle }) => {
      await settleUntil(dying.system.terminate(), settle);
      scheduler.setTimer(restart, DOWN_MS);
    });
  };

  return {
    clock,
    persistence,
    readers,
    get system() {
      return life.system;
    },
    get up() {
      return life.process.alive;
    },
    get generation() {
      return generation;
    },
    incidents,
    get running() {
      return running();
    },
    get approvals() {
      return [...cards.values()];
    },
    pages,
    requests,
    faults: armed,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onSystem(listener) {
      watchers.add(listener);
      listener(life.system);
      return () => {
        watchers.delete(listener);
      };
    },
    start: () =>
      press(() => {
        if (!life.process.alive) throw new Error('The process is down');
        const now = running();
        if (now !== undefined) throw new Error(`${now} is still running`);
        const runId = `incident-${String(FIRST_INCIDENT + incidents.length)}`;
        incidents.push(runId);
        host(life, runId);
        return runId;
      }),
    rateLimit: () =>
      press(() => {
        armed.rateLimit();
      }),
    toolOutage: () =>
      press(() => {
        armed.toolOutage();
      }),
    kill,
    decide: (runId, callId, approved) =>
      query(() => {
        const handle = life.process.alive ? life.handles.get(rootOf(runId)) : undefined;
        if (handle === undefined) {
          return Promise.resolve<DecideReply>({ ok: false, reason: 'unknownRun' });
        }
        // A decision the process was killed before answering may not have been taken. The card
        // comes back with the new process if it wasn't.
        return handle
          .decide({ runId, callId, approved, by: VISITOR, note: VISITOR_NOTE })
          .catch((): DecideReply => ({ ok: false, reason: 'unknownRun' }));
      }),
    cancel: () =>
      press(() => {
        const now = running();
        if (now === undefined || !life.process.alive) return;
        life.handles.get(now)?.cancel('The visitor cancelled the incident.');
      }),
    dispose: () =>
      clock.run(async ({ settle }) => {
        disposed = true;
        life.process.kill();
        await settleUntil(life.system.terminate(), settle);
      }),
  };
}

// Settles until `promise` resolves. Terminating needs no time to pass, only settling, and each
// settle already waits out many turns of the event loop, so a few are plenty.
async function settleUntil(promise: Promise<void>, settle: () => Promise<void>): Promise<void> {
  // An object, since TypeScript can't see the callback change a plain local.
  const stopped = { done: false };
  void promise.then(() => {
    stopped.done = true;
  });
  for (let i = 0; i < 10 && !stopped.done; i++) await settle();
  if (!stopped.done) throw new SettleError('the system did not stop without time passing');
  await promise;
}
