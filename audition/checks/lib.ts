// What every check shares. A check is a module with `entry`, the file of the solution it imports,
// and `check(solution)`, which throws an AssertionError when the solution's behaviour is wrong.
// Checks use only node:assert and the packages, so a run's folder needs nothing else to run them.
// From Troupe's audition (its decision 0048), with models and services a check controls (0030).
import assert from 'node:assert/strict';
import type { Model, ModelRequest, ModelResponse, ToolResult } from '@kylewillett/steadfast';

/** A solution: the module a task asked for, as imported. */
export type Solution = Readonly<Record<string, unknown>>;

/** A check: the file it imports from the run's folder, and the test of its behaviour. */
export interface Check {
  readonly entry: string;
  check(solution: Solution): Promise<void>;
}

/** The export `name`, which must be a function. Its caller says what type it should have. */
export function fn(solution: Solution, name: string): unknown {
  const value = solution[name];
  assert.equal(typeof value, 'function', `the solution must export a function \`${name}\``);
  return value;
}

/**
 * Settles `promise` while `advance` moves virtual time forward in steps, for a call that needs time
 * to pass, such as a retry's backoff. Fails if it hasn't settled after `withinMs`.
 */
export async function whileAdvancing<T>(
  promise: Promise<T>,
  advance: (ms: number) => Promise<void>,
  what: string,
  withinMs = 120_000,
  stepMs = 100,
): Promise<T> {
  const state = { settled: false };
  const watched = promise.finally(() => {
    state.settled = true;
  });
  // Rejections are seen through `watched`, below. This keeps an early one from being unhandled.
  watched.catch(() => undefined);
  for (let waited = 0; !state.settled && waited < withinMs; waited += stepMs) await advance(stepMs);
  // A few real turns, for a promise that settles a microtask or two after the last step.
  for (let i = 0; !state.settled && i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  assert.ok(state.settled, `${what} didn't settle within ${String(withinMs)} ms of virtual time`);
  return watched;
}

/** Moves virtual time forward in steps until `holds` does. Fails if it doesn't within `withinMs`. */
export async function advanceUntil(
  holds: () => boolean,
  advance: (ms: number) => Promise<void>,
  what: string,
  withinMs = 60_000,
  stepMs = 100,
): Promise<void> {
  for (let waited = 0; !holds() && waited < withinMs; waited += stepMs) await advance(stepMs);
  assert.ok(holds(), `${what} didn't happen within ${String(withinMs)} ms of virtual time`);
}

/** A model a check scripts by step, and the requests it was sent. */
export interface StepModel extends Model {
  readonly requests: ModelRequest[];
}

/**
 * A model that answers each request by the step it's for, counted from the assistant turns in its
 * transcript, so a run resumed in another system, with another copy of the model, gets the same
 * answer for the same step. Past the script's end it repeats the last entry.
 */
export function stepModel(
  script: readonly ((request: ModelRequest) => ModelResponse)[],
  name = 'check',
): StepModel {
  const requests: ModelRequest[] = [];
  return {
    name,
    requests,
    call(request) {
      requests.push(request);
      const step = request.transcript.filter((t) => t.role === 'assistant').length;
      const entry = script[Math.min(step, script.length - 1)];
      assert.ok(entry !== undefined, 'a step model needs a script');
      return Promise.resolve(entry(request));
    },
  };
}

/** The result the model was sent for the call with `callId`, in any of `requests`. */
export function resultFor(
  requests: readonly ModelRequest[],
  callId: string,
): ToolResult | undefined {
  for (const request of requests) {
    for (const turn of request.transcript) {
      if (turn.role !== 'toolResults') continue;
      const found = turn.results.find((r) => r.callId === callId);
      if (found !== undefined) return found.result;
    }
  }
  return undefined;
}

/** Tasks 1 to 3's order, as `lookupOrder` returns it. */
export interface Order {
  orderId: string;
  total: number;
  status: 'paid' | 'refunded';
}

/** A refund `issueRefund` was asked for. */
export interface RefundCall {
  readonly orderId: string;
  readonly amount: number;
  readonly idempotencyKey: string;
}

/** Tasks 1 to 3's services, faked: what they were asked, and how they answer. */
export interface Shop {
  readonly services: {
    lookupOrder(orderId: string): Promise<Order>;
    issueRefund(
      orderId: string,
      amount: number,
      idempotencyKey: string,
    ): Promise<{ refundId: string }>;
  };
  readonly lookups: string[];
  readonly refunds: RefundCall[];
}

/** How a fake shop answers: each call's answer, by its place among its kind's calls. */
export interface ShopScript {
  /** Lookups that throw, by their index among lookups. */
  readonly failLookups?: readonly number[];
  /** Refunds that throw, by their index among refunds. */
  readonly failRefunds?: readonly number[];
  /** Refunds that never settle, by their index among refunds, as one cut off by a kill. */
  readonly hangRefunds?: readonly number[];
  /** Lookups that never settle, by their index among lookups. */
  readonly hangLookups?: readonly number[];
}

const ORDERS: Readonly<Record<string, Order>> = {
  'A-100': { orderId: 'A-100', total: 250, status: 'paid' },
  'A-200': { orderId: 'A-200', total: 40, status: 'paid' },
};

export function shop(script: ShopScript = {}): Shop {
  const lookups: string[] = [];
  const refunds: RefundCall[] = [];
  const never = new Promise<never>(() => undefined);
  return {
    lookups,
    refunds,
    services: {
      lookupOrder(orderId) {
        const n = lookups.push(orderId) - 1;
        if (script.hangLookups?.includes(n) === true) return never;
        if (script.failLookups?.includes(n) === true)
          return Promise.reject(new Error('orders: connection reset'));
        const order = ORDERS[orderId];
        return order === undefined
          ? Promise.reject(new Error(`no order ${orderId}`))
          : Promise.resolve({ ...order });
      },
      issueRefund(orderId, amount, idempotencyKey) {
        const n = refunds.push({ orderId, amount, idempotencyKey }) - 1;
        if (script.hangRefunds?.includes(n) === true) return never;
        if (script.failRefunds?.includes(n) === true)
          return Promise.reject(new Error('payments: card declined'));
        return Promise.resolve({ refundId: `re_${String(n + 1)}` });
      },
    },
  };
}

/** A promise and the functions that settle it, for a service a check holds in flight. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
