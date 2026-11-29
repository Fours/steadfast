// The page keeps up: a rate limit during a rush of text at 4×, with the steps drawing and
// Backstage keeping up behind its tab, and no animation frame takes longer than 50 ms. Chromium's long-animation-frame
// entries time every frame that runs past 50 ms, from its first task to its paint, which is what
// a visitor would feel as a stutter. Run as a project of its own, after the others, since frames
// slow down for want of a CPU while other tests run beside it (Troupe's T5).

import { expect, show, steps, STORY_MS, test } from './fixtures.ts';

/** The budget for one frame, in ms. */
const BUDGET_MS = 50;

test(`a rate limit during a rush of text at 4× keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  demo: page,
}) => {
  await page.getByRole('button', { name: 'Start' }).click();
  await show(page, 'Steps');
  // The model is writing, a word every ~110 ms of real time at 4×.
  await expect(steps(page).getByText('Writing:')).toBeVisible({ timeout: STORY_MS });
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await page.getByRole('button', { name: 'Rate limit' }).click();
  // The next call is rate limited and waits its 5 s, which at 4× is about a second, then writes
  // again: five seconds covers the 429, the restart and the text after it.
  await page.waitForTimeout(5_000);
  await expect(steps(page).getByText(/Attempt 1 failed: .*429/)).toBeVisible();
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  // Every entry is past 50 ms by definition, so there should be none.
  expect(long).toEqual([]);
});
