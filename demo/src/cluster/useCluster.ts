// Runs the cluster for the page (decision 0025): creates it, drives its clock from animation frames,
// and gathers what to draw, as Troupe's festival page does. Made in the effect, so React's
// strict-mode double run makes and disposes a whole one. The selected run gets a run view store of
// its own, which reads the journal every node shares and hears the run's progress as the
// dispatcher does.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RunProgress } from '@kylewillett/steadfast';
import { createRunStore, type RunStore } from '../../../inspector/src/store/store.ts';
import type { Speed } from '../domain/clock.ts';
import { messageChannelYield } from '../domain/yield.ts';
import {
  clusterDemo,
  type ClusterDemo,
  type ClusterView,
  type Mark,
} from './domain/cluster-demo.ts';
import { rootOf } from './domain/ledger.ts';

/** A button that moves runs between nodes, and the node it's pressed on. */
export type PressMsg =
  | { readonly press: 'kill' | 'restart' | 'leave'; readonly address: string }
  | { readonly press: 'add' };

/** What the page draws, redrawn at most once per 100 ms of virtual time, or after a press. */
export interface ClusterPage {
  /** Missing until the first frame. */
  readonly view?: ClusterView;
  /** The selected run's tree: who wrote each stretch of each run's journal. */
  readonly marks: Readonly<Record<string, readonly Mark[]>>;
  readonly error?: string;
}

/** How much virtual time passes between redraws, in ms, unless something was pressed. */
const REDRAW_MS = 100;

const EMPTY: ClusterPage = { marks: {} };

export function useCluster(speed: Speed, selected: string | undefined) {
  const [demo, setDemo] = useState<ClusterDemo>();
  const [page, setPage] = useState<ClusterPage>(EMPTY);
  const store = useRef<RunStore | undefined>(undefined);
  const chosen = useRef<string | undefined>(undefined);
  const pressed = useRef(true);
  // Read by each frame, so the clock's speed changes in the frame after the visitor picks it.
  const speedRef = useRef(speed);
  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    const channel = messageChannelYield();
    const running = clusterDemo({ yieldToEventLoop: channel.yieldToEventLoop });
    const stopProgress = running.onProgress((progress: RunProgress) => {
      if (chosen.current !== undefined && rootOf(progress.runId) === chosen.current) {
        store.current?.progress(progress);
      }
    });
    let frame = 0;
    let last: number | undefined;
    let owed = 0;
    let busy = false;
    let drawnAt = -Infinity;
    const loop = (time: number) => {
      frame = requestAnimationFrame(loop);
      owed += last === undefined ? 0 : time - last;
      last = time;
      if (busy) return;
      busy = true;
      const realMs = owed;
      owed = 0;
      running.clock.speed = speedRef.current;
      running.clock.tick(realMs).then(
        () => {
          busy = false;
          const now = running.clock.now();
          if (!pressed.current && now - drawnAt < REDRAW_MS) return;
          pressed.current = false;
          drawnAt = now;
          const runId = chosen.current;
          setPage({
            view: running.view(),
            marks: runId === undefined ? {} : running.marks(runId),
          });
        },
        (error: unknown) => {
          cancelAnimationFrame(frame);
          setPage((p) => ({ ...p, error: String(error) }));
        },
      );
    };
    frame = requestAnimationFrame(loop);
    setDemo(running);
    return () => {
      cancelAnimationFrame(frame);
      stopProgress();
      setDemo(undefined);
      setPage(EMPTY);
      void running.dispose().finally(() => {
        channel.close();
      });
    };
  }, []);

  // A store of its own for each selected run, so the view never mixes two runs' events.
  const runStore = useMemo(
    () =>
      demo === undefined || selected === undefined
        ? undefined
        : createRunStore({
            agents: [demo.agents.triage, demo.agents.analyst],
            read: (agent, runId, upTo) => demo.read(agent.name, runId, upTo),
          }),
    [demo, selected],
  );
  useEffect(() => {
    store.current = runStore;
    chosen.current = selected;
    pressed.current = true;
    if (demo !== undefined && runStore !== undefined && selected !== undefined) {
      runStore.add(demo.agents.triage, selected);
      runStore.select(selected);
    }
  }, [demo, runStore, selected]);

  const press = useCallback(
    (message: PressMsg) => {
      if (demo === undefined) return;
      const done = message.press === 'add' ? demo.add() : demo[message.press](message.address);
      void done.then(() => {
        pressed.current = true;
      });
    },
    [demo],
  );

  return { page, press, store: runStore };
}
