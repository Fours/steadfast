// Asks a run until it answers (decision 0021). Remoting is at most once, so an ask to a run on a
// cluster can be lost on its way there or back, by a kill or a broken connection, and the only
// sign is that nothing comes. Every message the handle asks with is safe to repeat: `start` is
// idempotent, the first decision wins, and cancelling a finished run changes nothing.

import {
  actor,
  type ActorContext,
  type ActorDef,
  type ActorRef,
  type Result,
} from '@kylewillett/troupe';
import type { RunMsg } from '../run/types.js';

/** How long the first attempt waits for its answer, in ms. Each one after waits twice as long. */
export const FIRST_ATTEMPT_MS = 1_000;
/** The longest an attempt waits, in ms. */
export const LAST_ATTEMPT_MS = 8_000;

/** How long attempt `n`, from 0, waits for its answer. */
export function attemptMs(n: number): number {
  return Math.min(FIRST_ATTEMPT_MS * 2 ** n, LAST_ATTEMPT_MS);
}

/** What {@link askAgain} takes. */
export interface AskAgainOptions<R> {
  /** The run to ask. */
  readonly to: ActorRef<RunMsg>;
  /** The message, given the ref its answer goes to. */
  readonly build: (replyTo: ActorRef<R>) => RunMsg;
  /** How long to go on asking, in ms, from the first attempt. */
  readonly timeoutMs: number;
  /** What it's asking, for the error if nothing answers. */
  readonly what: string;
  /** Called once: with the answer, or an error if none came in time or the asker stopped. */
  readonly settle: (result: Result<R>) => void;
}

type AskMsg<R> =
  | { readonly type: 'answered'; readonly attempt: number; readonly result: Result<R> }
  | { readonly type: 'again' };

interface AskState {
  /** The attempt in flight, from 0. */
  readonly attempt: number;
  /** When the first attempt began, on the system's clock. */
  readonly startedAt: number;
  /** When the attempt in flight began. */
  readonly attemptAt: number;
}

/**
 * An actor that asks `to` until it answers, waiting longer each time, for `timeoutMs` at most,
 * then calls `settle` and stops. The wait for an answer is the backoff: an attempt that fails at
 * once, rather than going unanswered, waits out its time before the next.
 */
export function askAgain<R>(opts: AskAgainOptions<R>): ActorDef<AskMsg<R>, AskState> {
  const { to, build, timeoutMs, what, settle } = opts;
  let settled = false;
  const finish = (result: Result<R>): void => {
    if (settled) return;
    settled = true;
    settle(result);
  };

  const ask = (state: AskState, ctx: ActorContext<AskMsg<R>>): AskState => {
    const now = ctx.now();
    const left = state.startedAt + timeoutMs - now;
    const asked = to.ask<R>(build, {
      timeoutMs: Math.max(1, Math.min(attemptMs(state.attempt), left)),
    });
    const { attempt } = state;
    ctx.pipeToSelf(asked, (result) => ({ type: 'answered', attempt, result }));
    return { ...state, attemptAt: now };
  };

  const initial = (ctx: ActorContext<AskMsg<R>>): AskState => {
    const now = ctx.now();
    return ask({ attempt: 0, startedAt: now, attemptAt: now }, ctx);
  };

  return actor<AskMsg<R>, AskState>({
    initial,
    receive: (state, msg, ctx) => {
      if (msg.type === 'again') return ask({ ...state, attempt: state.attempt + 1 }, ctx);
      // Any attempt's answer is the answer, even one that comes after a later attempt began.
      if (msg.result.ok) {
        finish(msg.result);
        ctx.stop();
        return state;
      }
      if (msg.attempt !== state.attempt) return state;
      const now = ctx.now();
      if (now - state.startedAt >= timeoutMs) {
        finish({
          ok: false,
          error: new Error(`${what}: no answer in ${String(timeoutMs)} ms`, {
            cause: msg.result.error,
          }),
        });
        ctx.stop();
        return state;
      }
      const wait = Math.min(
        state.attemptAt + attemptMs(state.attempt) - now,
        state.startedAt + timeoutMs - now,
      );
      if (wait > 0) {
        ctx.timers.startSingle('again', { type: 'again' }, wait);
        return state;
      }
      return ask({ ...state, attempt: state.attempt + 1 }, ctx);
    },
    onSignal: (state, signal) => {
      if (signal.type === 'postStop') {
        finish({ ok: false, error: new Error(`${what}: stopped before an answer came`) });
      }
      return state;
    },
  });
}
