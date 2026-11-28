// What the demo's fault buttons arm: a rate limit on the next model call anywhere in the tree,
// and an outage for the next two calls to a read-only tool. They live outside every process, so
// one armed before a kill still fires after it.

import { ModelError, RetryableToolError } from '@kylewillett/steadfast';
import type { ToolName } from '../../../examples/incident-triage/incident/tools.ts';

/** How long a rate-limited call must wait, as its `retry-after` says: 5 s. */
export const RETRY_AFTER_MS = 5_000;
/** How many calls an outage fails. The one after them works. */
export const OUTAGE_CALLS = 2;
/** The tools an outage takes down: the ones safe to try again. */
export const OUTAGE_TOOLS: readonly ToolName[] = ['read_log', 'query_metrics'];

/** The faults that are armed, and what takes them. */
export interface Faults {
  /** Rate-limits the next model call, wherever it is in the tree. */
  rateLimit(): void;
  /** Fails the next {@link OUTAGE_CALLS} calls to `read_log` or `query_metrics`. */
  toolOutage(): void;
  /** The error the model call starting now must throw, if a rate limit is armed. It's used up. */
  takeModelFault(): ModelError | undefined;
  /** The error the call to `name` starting now must throw, if an outage covers it. It's used up. */
  takeToolFault(name: ToolName): RetryableToolError | undefined;
  /** What's armed and not yet used. */
  readonly armed: { readonly rateLimits: number; readonly outageCalls: number };
}

/** Nothing armed. */
export function faults(): Faults {
  let rateLimits = 0;
  let outageCalls = 0;
  return {
    rateLimit() {
      rateLimits++;
    },
    toolOutage() {
      outageCalls = OUTAGE_CALLS;
    },
    takeModelFault() {
      if (rateLimits === 0) return undefined;
      rateLimits--;
      return new ModelError('Rate limited (429), retry-after: 5 s', {
        retryable: true,
        retryAfterMs: RETRY_AFTER_MS,
      });
    },
    takeToolFault(name) {
      if (outageCalls === 0 || !OUTAGE_TOOLS.includes(name)) return undefined;
      outageCalls--;
      return new RetryableToolError(`${name} is down (503)`);
    },
    get armed() {
      return { rateLimits, outageCalls };
    },
  };
}
