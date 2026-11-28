// Backstage for incident 4211: one in-process source per system. "Kill the process" makes a new
// system, so the client closes the old source, attaches a new one before the new system's runs
// spawn, and connects everyone again, which hands each of them a fresh hello, as Backstage's UI
// expects of a new system (Troupe's 0045). The same shape as Troupe's demo's `nightClient`.

import {
  backstage,
  type BackstageClient,
  type BackstageSource,
  type Frame,
} from '@kylewillett/troupe/backstage';
import type { IncidentDemo } from './incident-demo.ts';

/** A {@link BackstageClient} that follows the demo across kills. */
export interface DemoClient extends BackstageClient {
  /** Closes the source. Every connection ends. */
  close(): void;
}

/** Attaches Backstage to `demo`'s system now, and to each new one a kill starts. */
export function demoClient(demo: Pick<IncidentDemo, 'onSystem'>): DemoClient {
  const connections = new Map<(frame: Frame) => void, () => void>();
  let source: BackstageSource | undefined;
  const stop = demo.onSystem((system) => {
    source?.close();
    const next = backstage(system);
    source = next;
    for (const listener of connections.keys()) connections.set(listener, next.connect(listener));
  });
  const current = (): BackstageSource => {
    // onSystem calls back at once, so there's always a source.
    if (source === undefined) throw new Error('demoClient: no system yet');
    return source;
  };

  return {
    connect(listener) {
      // A copy per connection, so connecting one listener twice gives two connections.
      const own = (frame: Frame) => {
        listener(frame);
      };
      connections.set(own, current().connect(own));
      return () => {
        connections.get(own)?.();
        connections.delete(own);
      };
    },
    request: (req) => current().request(req),
    close() {
      stop();
      for (const end of connections.values()) end();
      connections.clear();
      source?.close();
    },
  };
}
