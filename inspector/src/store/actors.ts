// Which actor is which run, from what Backstage tells any inspector. A run's actor is persistent,
// and its persistence id is the run's stream id, so the page can link a run in the run view to its
// actor in Backstage, and back, from Backstage's frames alone (decision 0012). A new `hello` means
// a new system, or a new connection, and the index starts over from it.

import type { BackstageClient, Frame } from '@kylewillett/troupe/backstage';

/** Actor paths and the streams of the persistent ones, kept up to date from Backstage's frames. */
export interface ActorIndex {
  /** Takes one frame, in the order the client sent them. */
  frame(frame: Frame): void;
  /** The path of the live actor whose stream is `streamId`, if there is one. */
  pathOf(streamId: string): string | undefined;
  /**
   * The stream of the actor at `path`, or of the nearest persistent actor above it, so a run's
   * step children name their run. `undefined` when there's none.
   */
  streamOf(path: string): string | undefined;
  /** Goes up whenever what the index knows changes. */
  readonly version: number;
  /** Calls `listener` after every change. Returns a function that stops it. */
  subscribe(listener: () => void): () => void;
  /** Feeds the index from `client`. Returns a function that ends the connection. */
  connect(client: BackstageClient): () => void;
}

/** An empty index. Feed it with {@link ActorIndex.connect} or {@link ActorIndex.frame}. */
export function createActorIndex(): ActorIndex {
  const streams = new Map<string, string>();
  const paths = new Map<string, string>();
  const listeners = new Set<() => void>();
  let version = 0;

  const changed = (): void => {
    version++;
    for (const listener of [...listeners]) listener();
  };
  const set = (path: string, streamId: string): boolean => {
    if (streams.get(path) === streamId) return false;
    const old = streams.get(path);
    if (old !== undefined) paths.delete(old);
    streams.set(path, streamId);
    paths.set(streamId, path);
    return true;
  };
  const remove = (path: string): boolean => {
    const streamId = streams.get(path);
    if (streamId === undefined) return false;
    streams.delete(path);
    if (paths.get(streamId) === path) paths.delete(streamId);
    return true;
  };

  const index: ActorIndex = {
    frame(frame) {
      if (frame.type === 'hello') {
        streams.clear();
        paths.clear();
        for (const actor of frame.actors) {
          if (actor.persistenceId !== undefined) set(actor.path, actor.persistenceId);
        }
        changed();
        return;
      }
      if (frame.type !== 'event') return;
      const { event } = frame;
      let didChange = false;
      if (event.type === 'recovered' || event.type === 'persisted') {
        didChange = set(event.path, event.persistenceId);
      } else if (event.type === 'stopped') {
        // An actor's children stop before it does, so each removes itself.
        didChange = remove(event.path);
      }
      if (didChange) changed();
    },
    pathOf: (streamId) => paths.get(streamId),
    streamOf(path) {
      for (let at = path; at !== ''; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
        const streamId = streams.get(at);
        if (streamId !== undefined) return streamId;
      }
      return undefined;
    },
    get version() {
      return version;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: (client) =>
      client.connect((frame) => {
        index.frame(frame);
      }),
  };
  return index;
}
