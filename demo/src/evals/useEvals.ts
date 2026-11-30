// The evals page's worker, for React. The worker is made in the effect, so React's strict-mode
// double run makes and ends a whole one, and it starts on clean seeds at once. Everything the page
// shows is domain/page.ts's state; this only carries messages both ways.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FromWorker, Pace, ToWorker } from './domain/messages.ts';
import * as page from './domain/page.ts';
import type { PagePlant } from './domain/plants.ts';

export function useEvals() {
  const worker = useRef<Worker | undefined>(undefined);
  const state = useRef<page.EvalsState>(page.INITIAL);
  const [shown, setShown] = useState<page.EvalsState>(page.INITIAL);

  const apply = useCallback((next: page.Next) => {
    state.current = next.state;
    for (const m of next.send) worker.current?.postMessage(m satisfies ToWorker);
    setShown(next.state);
  }, []);

  useEffect(() => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    state.current = page.INITIAL;
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      apply(page.received(state.current, e.data));
    };
    w.onerror = (e) => {
      apply({ state: { ...state.current, error: e.message, running: false }, send: [] });
    };
    apply(page.start(state.current, undefined));
    return () => {
      w.terminate();
      worker.current = undefined;
    };
  }, [apply]);

  return {
    state: shown,
    plant: useCallback(
      (plant: PagePlant | undefined) => {
        apply(page.start(state.current, plant));
      },
      [apply],
    ),
    pause: useCallback(() => {
      apply(page.pause(state.current));
    }, [apply]),
    pace: useCallback(
      (pace: Pace) => {
        apply(page.setPace(state.current, pace));
      },
      [apply],
    ),
    open: useCallback(
      (seed: number) => {
        apply(page.open(state.current, seed));
      },
      [apply],
    ),
    changeTool: useCallback(() => {
      apply(page.changeTool(state.current));
    }, [apply]),
  };
}
