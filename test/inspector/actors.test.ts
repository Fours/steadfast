// T4: which actor is which run. The page links a run to its actor in Backstage, and an actor back
// to its run, from Backstage's frames alone, and keeps doing so across a kill, with no reload.

import type { Frame } from '@kylewillett/troupe/backstage';
import { afterEach, describe, expect, it } from 'vitest';
import { createActorIndex } from '../../inspector/src/store/actors.ts';
import { createRunStore } from '../../inspector/src/store/store.ts';
import { readRun } from '../../src/index.ts';
import { demoClient, type DemoClient } from '../../demo/src/domain/backstage-client.ts';
import type { IncidentDemo } from '../../demo/src/domain/incident-demo.ts';
import { streamsOf, testDemo, until } from './../demo/helpers.ts';

const open: { demo: IncidentDemo; client: DemoClient }[] = [];

afterEach(async () => {
  for (const { demo, client } of open.splice(0)) {
    client.close();
    await demo.dispose();
  }
});

function attached() {
  const { demo, events } = testDemo();
  const client = demoClient(demo);
  open.push({ demo, client });
  const index = createActorIndex();
  const frames: Frame[] = [];
  client.connect((frame) => frames.push(frame));
  index.connect(client);
  const store = createRunStore({
    agents: [demo.readers.triage, demo.readers.analyst],
    read: (agent, runId, upTo) => readRun(agent, runId, upTo === undefined ? {} : { upTo }),
  });
  demo.subscribe((event) => {
    if (event.type === 'progress') store.progress(event.progress);
  });
  return { demo, events, client, index, frames, store };
}

/** Every actor path a client has heard of, from hellos and spawns. */
function pathsIn(frames: readonly Frame[]): Set<string> {
  const paths = new Set<string>();
  for (const frame of frames) {
    if (frame.type === 'hello') for (const actor of frame.actors) paths.add(actor.path);
    if (frame.type === 'event' && frame.event.type === 'spawned') paths.add(frame.event.path);
  }
  return paths;
}

describe('the actor index', () => {
  it("maps each run's stream to its actor, and any actor under it back to the run", async () => {
    const { demo, index, frames, store } = attached();
    const runId = await demo.start();
    store.add(demo.readers.triage, runId);
    const streams = streamsOf(runId);
    await until(demo.clock, () => index.pathOf(streams.analyst) !== undefined);

    const triage = index.pathOf(streams.triage);
    const analyst = index.pathOf(streams.analyst);
    expect(triage).toBe(`/user/steadfast-${streams.triage}/run`);
    expect(analyst?.startsWith(`${String(triage)}/`)).toBe(true);
    expect(index.streamOf(String(triage))).toBe(streams.triage);
    expect(index.streamOf(String(analyst))).toBe(streams.analyst);

    // A step child names the run it works for, and so does anything under it.
    const child = [...pathsIn(frames)].find(
      (p) => p.startsWith(`${String(triage)}/`) && !p.startsWith(String(analyst)),
    );
    expect(child).toBeDefined();
    expect(index.streamOf(String(child))).toBe(streams.triage);
    expect(index.streamOf(`${String(child)}/deeper`)).toBe(streams.triage);
    // The host above the run is no run.
    expect(index.streamOf(`/user/steadfast-${streams.triage}`)).toBeUndefined();

    // And the store names the run from the stream, though the analyst's name has a `-`.
    expect(store.runForStream(streams.analyst)).toEqual({
      agent: 'log-analyst',
      runId: `${runId}/2.0`,
    });
    expect(store.runForStream(streams.triage)).toEqual({ agent: 'triage', runId });
  });

  it('starts over on the new system after a kill, and finds the same runs again', async () => {
    const { demo, index, frames } = attached();
    const runId = await demo.start();
    const streams = streamsOf(runId);
    await until(demo.clock, () => index.pathOf(streams.analyst) !== undefined);
    const before = index.pathOf(streams.analyst);
    const hellos = frames.filter((f) => f.type === 'hello').length;
    // What the index knew of the triage run at each change after the kill.
    const seen: (string | undefined)[] = [];
    index.subscribe(() => seen.push(index.pathOf(streams.triage)));

    await demo.kill();
    await until(demo.clock, () => demo.up);
    // The new system's hello comes before its runs spawn, so at first the index knows none.
    expect(frames.filter((f) => f.type === 'hello')).toHaveLength(hellos + 1);
    const hello = frames.findLast((f) => f.type === 'hello');
    expect(hello?.type === 'hello' ? hello.actors : undefined).toEqual([]);
    // The old system's runs stop first, then the new hello clears the rest.
    expect(seen).toContain(undefined);

    await until(demo.clock, () => index.pathOf(streams.analyst) !== undefined);
    expect(index.pathOf(streams.analyst)).toBe(before);
    expect(seen.at(-1)).toBe(`/user/steadfast-${streams.triage}/run`);
  });

  it('forgets an actor that stops, and tells its listeners only of changes', () => {
    const index = createActorIndex();
    let heard = 0;
    const stop = index.subscribe(() => heard++);
    const at = 0;
    index.frame({
      type: 'hello',
      protocol: 2,
      system: 's',
      now: 0,
      actors: [
        { path: '/user/a', status: 'running', depth: 0 },
        { path: '/user/a/run', status: 'running', depth: 0, persistenceId: 'run-x-1' },
      ],
      history: [],
      cluster: null,
    });
    expect(index.pathOf('run-x-1')).toBe('/user/a/run');
    expect(heard).toBe(1);
    index.frame({
      type: 'event',
      event: { type: 'persisted', path: '/user/a/run', persistenceId: 'run-x-1', at },
    } as unknown as Frame);
    expect(heard).toBe(1);
    index.frame({
      type: 'event',
      event: { type: 'stopped', path: '/user/a/run', at },
    } as unknown as Frame);
    expect(index.pathOf('run-x-1')).toBeUndefined();
    expect(index.streamOf('/user/a/run/step')).toBeUndefined();
    expect(heard).toBe(2);
    expect(index.version).toBe(2);
    stop();
    index.frame({
      type: 'event',
      event: { type: 'recovered', path: '/user/b', persistenceId: 'run-x-2', at },
    } as unknown as Frame);
    expect(index.pathOf('run-x-2')).toBe('/user/b');
    expect(heard).toBe(2);
  });

  it('starts over on a hello, as after a reconnect that heard no stops', () => {
    const index = createActorIndex();
    const hello = (actors: { path: string; persistenceId?: string }[]): Frame => ({
      type: 'hello',
      protocol: 2,
      system: 's',
      now: 0,
      actors: actors.map((a) => ({ ...a, status: 'running' as const, depth: 0 })),
      history: [],
      cluster: null,
    });
    index.frame(hello([{ path: '/user/a/run', persistenceId: 'run-x-1' }]));
    index.frame(hello([{ path: '/user/b/run', persistenceId: 'run-x-2' }]));
    expect(index.pathOf('run-x-1')).toBeUndefined();
    expect(index.streamOf('/user/a/run')).toBeUndefined();
    expect(index.pathOf('run-x-2')).toBe('/user/b/run');
  });
});
