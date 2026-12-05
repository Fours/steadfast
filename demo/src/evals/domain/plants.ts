// The bugs the evals page can plant (milestone 4, T6), in plain words. They're src/'s planted bugs
// (src/internal/plants.ts), never exported from the package, so nobody can plant one through it.
// The page carries them so a visitor can watch the invariants find one (decision 0019).
import { PLANTS, type OneNodePlant } from '../../../../src/internal/plants.ts';

/**
 * The bugs the page can plant. `ignore-deadline` needs a case with a deadline that fires,
 * `key-per-attempt` changes how nearly every seed's run ends, since the tools' results carry their
 * keys, so its strip would say only that, before the key itself is caught, and
 * `compact-mid-round` needs a case that compacts, which the page's cases don't.
 */
export type PagePlant = Exclude<
  OneNodePlant,
  'ignore-deadline' | 'key-per-attempt' | 'compact-mid-round'
>;

/** The page's plants, in the order it offers them. */
export const PAGE_PLANTS: readonly PagePlant[] = [
  'retry-unsafe-tool',
  'forget-response',
  'forget-approval',
];

/** Each plant's mistake, in plain words, and the invariant that must find it. */
export const PLANT_WORDS: Readonly<Record<PagePlant, { label: string; mistake: string }>> = {
  'retry-unsafe-tool': {
    label: 'Page twice after a crash',
    mistake:
      'After a crash, the agent runs a tool that isn’t safe to repeat again, instead of telling the model it may already have run.',
  },
  'forget-response': {
    label: 'Forget the model’s answer',
    mistake:
      'After a crash, the agent forgets an answer it had already written down, and asks the model for it again.',
  },
  'forget-approval': {
    label: 'Forget a pending approval',
    mistake:
      'After a crash, the agent forgets it was waiting for a person, and runs the tool without their say-so.',
  },
};

/** The invariant each plant must break. */
export const invariantFor = (plant: PagePlant): string => PLANTS[plant];
