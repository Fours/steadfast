// What the cluster page says about nodes, presses and what they cost.

import { describe, expect, it } from 'vitest';
import type { Disruption } from '../../demo/src/cluster/domain/ledger.ts';
import {
  costWords,
  incarnationWords,
  nodeName,
  pressWords,
} from '../../demo/src/cluster/domain/words.ts';

const NONE = { repeated: { model: 0, tool: 0 }, interrupted: 0, pagesTwice: 0 };

const press = (over: Partial<Disruption>): Disruption => ({
  id: 0,
  at: 0,
  press: 'kill',
  address: 'node-2',
  from: ['node-2#1'],
  runs: 97,
  moved: 0,
  cost: NONE,
  ...over,
});

describe('the cluster page’s words', () => {
  it('name nodes and their incarnations as people would', () => {
    expect(nodeName('node-2')).toBe('Node 2');
    expect(nodeName('dispatcher')).toBe('dispatcher');
    expect(incarnationWords('node-2#1')).toBe('Node 2');
    expect(incarnationWords('node-2#2')).toBe('Node 2, started again');
    expect(incarnationWords('node-2#4')).toBe('Node 2, started again (3 times)');
  });

  it('say what each press did', () => {
    expect(pressWords(press({}))).toBe(
      'Node 2 was killed with 97 runs on it. None has come back yet.',
    );
    expect(pressWords(press({ moved: 97, backAfterMs: 5_430 }))).toBe(
      'Node 2 was killed with 97 runs on it. 97 came back on the other nodes, the last of them 5.4 s later.',
    );
    expect(pressWords(press({ press: 'leave', runs: 1, moved: 1, backAfterMs: 800 }))).toBe(
      'Node 2 left gracefully with 1 run on it. 1 moved to the other nodes, the last of them 0.8 s later.',
    );
    expect(pressWords(press({ press: 'restart', runs: 0 }))).toBe(
      'Node 2 started again. No run has moved to it yet.',
    );
    expect(pressWords(press({ press: 'add', address: 'node-4', moved: 12 }))).toBe(
      'Node 4 joined. 12 runs moved to it, each between steps.',
    );
  });

  it('say what it cost', () => {
    expect(costWords(NONE)).toBe('No call made twice, none interrupted, no page sent twice.');
    expect(costWords({ repeated: { model: 31, tool: 1 }, interrupted: 35, pagesTwice: 0 })).toBe(
      '31 model calls and 1 tool call made again, 35 calls interrupted, no page sent twice.',
    );
  });
});
