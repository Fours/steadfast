// What the cluster page says, in plain words: what each dot means, what each press did, and what it
// cost. Pure, so the tests can read the page's sentences without a browser.
import type { Cost, Disruption } from './ledger.ts';
import type { NodeState, Spot } from './cluster-demo.ts';

/** What a dot's colour means, in the legend's order. */
export const SPOT_WORDS: Readonly<Record<Spot, string>> = {
  model: 'Waiting on the model',
  tool: 'Running a tool',
  person: 'Waiting on a person',
  moving: 'Moving to another node',
  lost: 'On a dead node',
  finished: 'Finished',
  waiting: 'Not started yet',
};

/** A node's state, as its card says it. */
export const STATE_WORDS: Readonly<Record<NodeState, string>> = {
  joining: 'Joining',
  up: 'Up',
  leaving: 'Leaving',
  left: 'Left',
  killed: 'Killed',
};

/** `node-2` as people say it: “Node 2”. */
export function nodeName(address: string): string {
  const n = /^node-(\d+)$/.exec(address)?.[1];
  return n === undefined ? address : `Node ${n}`;
}

/** A node incarnation, `node-2#2`, as a mark on a run's timeline says it. */
export function incarnationWords(node: string): string {
  const [address = node, incarnation = '1'] = node.split('#');
  const n = Number(incarnation);
  return n <= 1
    ? nodeName(address)
    : `${nodeName(address)}, started again${n > 2 ? ` (${String(n - 1)} times)` : ''}`;
}

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** What a press did, in a sentence. */
export function pressWords(d: Disruption): string {
  const node = nodeName(d.address);
  const back =
    d.backAfterMs === undefined ? '' : `, the last of them ${seconds(d.backAfterMs)} later`;
  switch (d.press) {
    case 'kill':
      return `${node} was killed with ${plural(d.runs, 'run')} on it. ${
        d.moved === 0
          ? 'None has come back yet.'
          : `${String(d.moved)} came back on the other nodes${back}.`
      }`;
    case 'leave':
      return `${node} left gracefully with ${plural(d.runs, 'run')} on it. ${
        d.moved === 0
          ? 'None has moved yet.'
          : `${String(d.moved)} moved to the other nodes${back}.`
      }`;
    case 'restart':
    case 'add':
      return `${node} ${d.press === 'add' ? 'joined' : 'started again'}. ${
        d.moved === 0
          ? 'No run has moved to it yet.'
          : `${plural(d.moved, 'run')} moved to it, each between steps${back}.`
      }`;
  }
}

/** What moving runs cost, in a sentence. */
export function costWords(cost: Cost): string {
  const { model, tool } = cost.repeated;
  const repeated =
    model + tool === 0
      ? 'No call made twice'
      : `${plural(model, 'model call')} and ${plural(tool, 'tool call')} made again`;
  const interrupted =
    cost.interrupted === 0 ? 'none interrupted' : `${plural(cost.interrupted, 'call')} interrupted`;
  const pages =
    cost.pagesTwice === 0 ? 'no page sent twice' : `${plural(cost.pagesTwice, 'page')} sent twice`;
  return `${repeated}, ${interrupted}, ${pages}.`;
}
