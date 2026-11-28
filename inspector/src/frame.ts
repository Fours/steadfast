// The view redraws at most once per animation frame, however fast progress comes: the store takes
// every message at once, outside React, and only the redraw waits (milestone 3's "It keeps up").

/** Schedules a callback for the next frame, and cancels one. `requestAnimationFrame` in a page. */
export interface Frames {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

/** A listener that runs at most once per frame. */
export interface FrameListener {
  /** Asks for the listener to run in the next frame. Asking again before then does nothing. */
  (): void;
  /** Drops a run that was asked for. */
  stop(): void;
}

/** `listener`, called in the next frame after any number of calls before it. */
export function onceAFrame(listener: () => void, frames: Frames): FrameListener {
  let handle: number | undefined;
  const asked = (() => {
    if (handle !== undefined) return;
    handle = frames.request(() => {
      handle = undefined;
      listener();
    });
  }) as FrameListener;
  asked.stop = () => {
    if (handle !== undefined) frames.cancel(handle);
    handle = undefined;
  };
  return asked;
}
