// The store, for React: the view model, redrawn at most once per animation frame however fast
// progress comes in. The store takes every message at once, outside React, so nothing is lost
// while a redraw waits (milestone 3's "It keeps up").

import { useCallback, useSyncExternalStore } from 'react';
import { onceAFrame, type Frames } from './frame.ts';
import type { RunStore, RunViewModel } from './store/store.ts';

/** The page's animation frames. */
export const animationFrames: Frames = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => {
    cancelAnimationFrame(handle);
  },
};

/** Anything with a version and change listeners, such as the actor index. */
export interface Watched {
  subscribe(listener: () => void): () => void;
}

/** Subscribes `listener` to `source`, at most once a frame. */
function framed(source: Watched, listener: () => void): () => void {
  const asked = onceAFrame(listener, animationFrames);
  const stop = source.subscribe(asked);
  return () => {
    stop();
    asked.stop();
  };
}

/** The store's view model, redrawn at most once per frame. */
export function useRunStore(store: RunStore): RunViewModel {
  const subscribe = useCallback((listener: () => void) => framed(store, listener), [store]);
  return useSyncExternalStore(subscribe, () => store.view());
}

/** A value read from `source`, redrawn at most once per frame after it changes. */
export function useWatched<T>(source: Watched, read: () => T): T {
  const subscribe = useCallback((listener: () => void) => framed(source, listener), [source]);
  return useSyncExternalStore(subscribe, read);
}
