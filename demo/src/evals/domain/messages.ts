// What the evals page and its worker say to each other. The worker does one thing at a time, and a
// request from the page is taken before the next seed.
import type { PagePlant } from './plants.ts';
import type { Found, Opened, SeedResult, ToolChange } from './rehearser.ts';

/** How fast seeds run: about twenty a second, so a person can follow them, or as fast as it can. */
export type Pace = 'steady' | 'flat';

/** Seeds a second at the steady pace. */
export const STEADY_PER_SECOND = 20;

/** What the page asks its worker. */
export type ToWorker =
  /**
   * Runs seeds from `from`, with `plant` planted if it's given, until told to stop. `session`
   * names this start in the seeds it posts, so the page can drop those of an earlier one.
   */
  | {
      readonly t: 'start';
      readonly session: number;
      readonly from: number;
      readonly plant?: PagePlant;
      readonly pace: Pace;
    }
  | { readonly t: 'stop' }
  | { readonly t: 'pace'; readonly pace: Pace }
  /** Shrinks a failing seed. */
  | { readonly t: 'hunt'; readonly seed: number; readonly plant?: PagePlant }
  /** Runs a seed again for the run view. */
  | { readonly t: 'open'; readonly seed: number; readonly plant?: PagePlant }
  /** Replays the recording against the changed `query_metrics`. */
  | { readonly t: 'change' };

/** What the worker answers. */
export type FromWorker =
  | {
      readonly t: 'seeds';
      /** The `start` they belong to. */
      readonly session: number;
      /** The seeds run since the last message, in order. */
      readonly results: readonly SeedResult[];
      /** Whether it's still running seeds. */
      readonly running: boolean;
    }
  | { readonly t: 'found'; readonly found: Found }
  | { readonly t: 'opened'; readonly opened: Opened }
  | { readonly t: 'changed'; readonly change: ToolChange }
  | { readonly t: 'failed'; readonly message: string };
