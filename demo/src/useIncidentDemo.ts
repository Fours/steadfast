// Runs incident 4211 for the page: creates the demo with Backstage and the run view's store
// attached, drives its clock from animation frames, and gathers what the page shows besides the
// run view: the process, the cards and the plain-words log. Everything is created in the effect,
// so React's strict-mode double run makes and disposes a whole demo, rather than sharing one that
// was disposed.

import { useCallback, useEffect, useRef, useState } from 'react';
import { readRun } from '@kylewillett/steadfast';
import { createActorIndex, type ActorIndex } from '../../inspector/src/store/actors.ts';
import { createRunStore, type RunStore } from '../../inspector/src/store/store.ts';
import { demoClient, type DemoClient } from './domain/backstage-client.ts';
import type { Speed } from './domain/clock.ts';
import { incidentDemo, type ApprovalCard, type IncidentDemo } from './domain/incident-demo.ts';
import { messageChannelYield } from './domain/yield.ts';

/** One line of the plain-words log. */
export interface LogLine {
  readonly id: number;
  /** The run it's about, or `''` for news about the process. */
  readonly runId: string;
  readonly words: string;
  /** The event as the journal has it, a click away. */
  readonly detail: readonly string[];
}

/** How many lines the log keeps. */
export const LOG_LINES = 120;

/** What the page shows besides the run view, redrawn at most once per frame. */
export interface PageState {
  readonly up: boolean;
  readonly generation: number;
  readonly running: string | undefined;
  readonly everFinished: boolean;
  readonly rateLimits: number;
  readonly outageCalls: number;
  readonly cards: readonly ApprovalCard[];
  /** Newest first. */
  readonly lines: readonly LogLine[];
  readonly errors: readonly string[];
}

/** The demo, and what the page watches it with. */
export interface Running {
  readonly demo: IncidentDemo;
  readonly store: RunStore;
  readonly client: DemoClient;
  readonly actors: ActorIndex;
}

const EMPTY: PageState = {
  up: true,
  generation: 0,
  running: undefined,
  everFinished: false,
  rateLimits: 0,
  outageCalls: 0,
  cards: [],
  lines: [],
  errors: [],
};

/** Incident 4211, running in the page at `speed`. */
export function useIncidentDemo(speed: Speed) {
  const [running, setRunning] = useState<Running>();
  const [page, setPage] = useState<PageState>(EMPTY);
  // Set whenever something the page shows changes, so a frame redraws only then.
  const dirty = useRef(true);
  const errors = useRef<string[]>([]);
  // Read by each frame, so the clock's speed changes in the frame after the visitor picks it.
  const speedRef = useRef(speed);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const channel = messageChannelYield();
    const demo = incidentDemo({ yieldToEventLoop: channel.yieldToEventLoop });
    // Before the clock first moves, so Backstage and the index see every spawn.
    const client = demoClient(demo);
    const actors = createActorIndex();
    const stopActors = actors.connect(client);
    const { triage, analyst } = demo.readers;
    // Reads go to the storage every process shares, so they work while the process is down.
    const store = createRunStore({
      agents: [triage, analyst],
      read: (agent, runId, upTo) => readRun(agent, runId, upTo === undefined ? {} : { upTo }),
    });

    let lines: readonly LogLine[] = [];
    let cards: readonly ApprovalCard[] = [];
    let everFinished = false;
    let nextId = 0;
    const log = (runId: string, words: string, detail: readonly string[] = []) => {
      lines = [{ id: nextId++, runId, words, detail }, ...lines].slice(0, LOG_LINES);
    };
    const unsubscribe = demo.subscribe((event) => {
      switch (event.type) {
        case 'progress':
          store.progress(event.progress);
          return;
        case 'narration':
          // Model text streams into the run view's preview, not the log.
          if (event.narration.kind === 'line') {
            log(event.narration.runId, event.narration.words, event.narration.detail);
          }
          break;
        case 'approvals':
          cards = event.cards;
          break;
        case 'process':
          log(
            '',
            event.up
              ? 'A new process starts, on the same journal.'
              : 'The process was killed. Whatever it was doing stopped mid-step.',
          );
          break;
        case 'page':
          log('', `📟 Payments' on-call is paged: “${event.page.summary}”`);
          break;
        case 'finished':
          everFinished = true;
          break;
      }
      dirty.current = true;
    });

    let frame = 0;
    let last: number | undefined;
    // Real time owed while a tick was still running, given to the next one.
    let owed = 0;
    let busy = false;
    let armed = '';
    const loop = (time: number) => {
      frame = requestAnimationFrame(loop);
      owed += last === undefined ? 0 : time - last;
      last = time;
      if (busy) return;
      busy = true;
      demo.clock.speed = speedRef.current;
      const realMs = owed;
      owed = 0;
      demo.clock.tick(realMs).then(
        () => {
          busy = false;
          const { rateLimits, outageCalls } = demo.faults.armed;
          const nowArmed = `${String(rateLimits)} ${String(outageCalls)}`;
          if (nowArmed !== armed) dirty.current = true;
          armed = nowArmed;
          if (!dirty.current) return;
          dirty.current = false;
          setPage({
            up: demo.up,
            generation: demo.generation,
            running: demo.running,
            everFinished,
            rateLimits,
            outageCalls,
            cards,
            lines,
            errors: [...errors.current],
          });
        },
        (error: unknown) => {
          cancelAnimationFrame(frame);
          errors.current.push(`The demo stopped: ${String(error)}`);
          setPage((p) => ({ ...p, errors: [...errors.current] }));
        },
      );
    };
    frame = requestAnimationFrame(loop);
    setRunning({ demo, store, client, actors });

    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      stopActors();
      client.close();
      void demo.dispose().finally(() => {
        channel.close();
      });
    };
  }, []);

  /** Runs a press, and shows its failure, if it fails. */
  const press = useCallback((task: () => Promise<unknown>) => {
    task().then(
      () => {
        dirty.current = true;
      },
      (error: unknown) => {
        errors.current.push(
          `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
        );
        dirty.current = true;
      },
    );
  }, []);

  return { running, page, press };
}
