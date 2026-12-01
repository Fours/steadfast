import { describe, expect, it } from 'vitest';
import { parseComposeLine } from '../../examples/cluster/compose.ts';
import { nodeName, Story } from '../../examples/cluster/story.ts';
import { rootOf } from '../../examples/cluster/tables.ts';

const line = (fields: object) => JSON.stringify(fields);

describe("the cluster's story", () => {
  it('tells a kill as runs going quiet, then carrying on from their journals elsewhere', () => {
    const story = new Story();
    const said: string[] = [];
    const read = (service: string, fields: object, at: number) => {
      said.push(...story.read(service, line(fields), at));
    };
    read('node-1', { ev: 'up', host: true }, 0);
    read('dispatcher', { ev: 'up', host: false }, 100);
    read('dispatcher', { ev: 'dispatching', runs: 2, startRate: 0 }, 100);
    read('node-2', { ev: 'call', run: 'incident-1', node: 'node-2:2552#1' }, 1_000);
    read('node-1', { ev: 'call', run: 'incident-2', node: 'node-1:2552#3' }, 1_000);
    read('dispatcher', { ev: 'allStarted', runs: 2, ms: 900, perSecond: 2 }, 1_000);
    read('node-1', { ev: 'reachability', address: 'node-2:2552', reachable: false }, 4_000);
    read('node-3', { ev: 'reachability', address: 'node-2:2552', reachable: false }, 4_000);
    read('node-1', { ev: 'memberDown', address: 'node-2:2552' }, 8_000);
    read('node-3', { ev: 'call', run: 'incident-1', node: 'node-3:2552#4' }, 11_000);
    expect(story.moves).toEqual([
      {
        run: 'incident-1',
        from: 'node-2',
        to: 'node-3',
        gapMs: 10_000,
        failover: true,
        at: 11_000,
      },
    ]);
    read('dispatcher', { ev: 'finished', run: 'incident-1' }, 13_000);
    read('dispatcher', { ev: 'finished', run: 'incident-2' }, 13_000);
    read(
      'dispatcher',
      {
        ev: 'summary',
        outcomes: { completed: 2 },
        pages: 2,
        pagesSentTwice: 0,
        calls: { model: 17, tool: 10 },
        repeated: { model: 1, tool: 0 },
        byNode: { 'node-1:2552': 1, 'node-2:2552': 1, 'node-3:2552': 1 },
      },
      14_000,
    );
    const text = said.join('\n');
    expect(text).toContain('node-1 is up, and hosts incident runs.');
    expect(text).toContain(
      'The dispatcher opens 2 incident runs, as fast as the cluster journals them.',
    );
    expect(text).toContain('node-2 stopped answering heartbeats.');
    expect(text.match(/stopped answering/g)).toHaveLength(1);
    expect(text).toContain('node-2 has been silent too long, and is marked down. Its 1 run will');
    expect(text).toContain('10.0s  2 of 2 runs started, 0 finished. Working: node-1 1, node-2 1.');
    expect(text).toContain(
      '1 run from node-2 carried on from their journals on node-3, a median 10.0 s after',
    );
    expect(text).toContain('All 2 runs have finished: 2 completed.');
    expect(text).toContain('Kills cost 1 model call made again');
    expect(text).toContain('2 pages went out, and none twice.');
    expect(story.problems).toEqual([]);
  });

  it('tells a graceful leave and a restart as handoffs, and flags a page sent twice', () => {
    const story = new Story();
    const said: string[] = [];
    const read = (service: string, fields: object, at: number) => {
      said.push(...story.read(service, line(fields), at));
    };
    read('node-1', { ev: 'memberUp', address: 'node-2:2552', uid: 1 }, 0);
    read('node-3', { ev: 'call', run: 'incident-1', node: 'node-3:2552#4' }, 0);
    read('node-3', { ev: 'leaving' }, 1_000);
    read('node-1', { ev: 'memberUp', address: 'node-2:2552', uid: 2 }, 1_500);
    read('node-2', { ev: 'call', run: 'incident-1', node: 'node-2:2552#2' }, 3_000);
    read('node-3', { ev: 'left' }, 3_500);
    read('node-1', { ev: 'log', level: 'error', msg: 'JournalConflictError: seq' }, 4_000);
    read(
      'dispatcher',
      {
        ev: 'summary',
        outcomes: { completed: 1 },
        pages: 1,
        pagesSentTwice: 1,
        calls: { model: 8, tool: 5 },
        repeated: { model: 0, tool: 0 },
        byNode: {},
      },
      5_000,
    );
    expect(story.read('postgres', 'not json', 6_000)).toEqual([]);
    const text = said.join('\n');
    expect(text).toContain('node-3 is leaving gracefully');
    expect(text).toContain('node-2 is back, as a new incarnation.');
    expect(text).toContain('1 run from node-3 were handed off to node-2 between steps');
    expect(text).toContain('node-3 has handed off its runs, and stopped.');
    expect(story.problems).toEqual([
      'node-1 hit a JournalConflictError: two incarnations of a run wrote at once.',
      '1 page went out twice.',
    ]);
  });

  it('reads compose logs, node names and root ids', () => {
    expect(parseComposeLine('node-2-1  | 2026-12-01T10:00:00.500Z {"ev":"up"}')).toEqual({
      service: 'node-2',
      at: Date.parse('2026-12-01T10:00:00.500Z'),
      text: '{"ev":"up"}',
    });
    expect(parseComposeLine('Attaching to node-1')).toBeUndefined();
    expect(nodeName('node-2:2552#123')).toBe('node-2');
    expect(nodeName('dispatcher')).toBe('dispatcher');
    expect(rootOf('incident-4/2.0:3:toolu_a1')).toBe('incident-4');
    expect(rootOf('incident-4:model:2')).toBe('incident-4');
  });
});
