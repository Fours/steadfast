// The cluster page's counter: calls keyed as the cluster example's table keys them, so a call made
// again after a failover is the same key twice, and each repeat or interruption is put down to the
// press that moved its run off the node it was on.

import { describe, expect, it } from 'vitest';
import { Ledger, modelKey, rootOf } from '../../demo/src/cluster/domain/ledger.ts';

const NONE = { repeated: { model: 0, tool: 0 }, interrupted: 0, pagesTwice: 0 };

describe('the ledger', () => {
  it('counts calls in flight by root, sub-runs included, until they end', () => {
    const ledger = new Ledger();
    const a = ledger.start('model', modelKey('incident-001', 1), 'node-1#1');
    const b = ledger.start('tool', 'incident-001/2-0:1:call_1', 'node-1#1');
    expect(ledger.inFlight('incident-001')).toEqual({ model: 1, tool: 1 });
    ledger.finish(a);
    ledger.finish(a);
    ledger.interrupt(b);
    expect(ledger.inFlight('incident-001')).toEqual({ model: 0, tool: 0 });
    expect(ledger.inFlight('incident-002')).toEqual({ model: 0, tool: 0 });
    expect(ledger.calls).toEqual({ model: 1, tool: 1 });
    expect(rootOf('incident-001/2-0')).toBe('incident-001');
  });

  it('puts a kill’s interruptions and repeats down to it, and nothing else', () => {
    const ledger = new Ledger();
    ledger.start('model', modelKey('incident-001', 1), 'node-2#1');
    ledger.start('model', modelKey('incident-002', 1), 'node-1#1');
    ledger.press(1_000, 'kill', 'node-2', ['node-2#1'], 1);
    ledger.killed('node-2#1');
    ledger.start('model', modelKey('incident-001', 1), 'node-1#1');
    ledger.moved('node-2#1', 5_000);
    const [kill] = ledger.disruptions();
    expect(kill?.cost).toEqual({ repeated: { model: 1, tool: 0 }, interrupted: 1, pagesTwice: 0 });
    expect(kill).toMatchObject({ moved: 1, backAfterMs: 4_000 });
    expect(ledger.total).toEqual(kill?.cost);
    // The call on node 1 is still in flight, and was never cut off.
    expect(ledger.inFlight('incident-002')).toEqual({ model: 1, tool: 0 });
  });

  it('counts a repeat no press explains in the total only', () => {
    const ledger = new Ledger();
    ledger.press(0, 'leave', 'node-3', ['node-3#1'], 0);
    ledger.start('tool', 'incident-001:2:call_1', 'node-1#1');
    ledger.start('tool', 'incident-001:2:call_1', 'node-1#1');
    expect(ledger.total.repeated).toEqual({ model: 0, tool: 1 });
    expect(ledger.disruptions()[0]?.cost).toEqual(NONE);
  });

  it('blames the latest press that moved runs off the node', () => {
    const ledger = new Ledger();
    ledger.press(0, 'kill', 'node-2', ['node-2#1'], 3);
    ledger.press(1_000, 'restart', 'node-2', ['node-1#1', 'node-3#1'], 0);
    const t = ledger.start('model', modelKey('incident-004', 2), 'node-1#1');
    ledger.interrupt(t);
    ledger.moved('node-1#1', 3_000);
    const [kill, restart] = ledger.disruptions();
    expect(kill?.cost).toEqual(NONE);
    expect(restart).toMatchObject({ moved: 1, backAfterMs: 2_000, cost: { interrupted: 1 } });
  });

  it('counts a page sent twice once, and a page per key', () => {
    const ledger = new Ledger();
    ledger.page('incident-001:4:call_9');
    ledger.page('incident-002:4:call_9');
    expect(ledger.total.pagesTwice).toBe(0);
    ledger.press(0, 'kill', 'node-1', ['node-1#1'], 0);
    ledger.page('incident-001:4:call_9');
    ledger.page('incident-001:4:call_9');
    expect(ledger.pages).toBe(2);
    expect(ledger.total.pagesTwice).toBe(1);
    expect(ledger.disruptions()[0]?.cost.pagesTwice).toBe(1);
  });
});
