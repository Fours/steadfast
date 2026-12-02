// The pages keep up. The demo: a rate limit during a rush of text at 4×, with the steps drawing and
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

// The evals page keeps up too (decision 0019): seeds flat out in its worker, a planted bug found
// and its run opened, while the page scrolls through the seeds, and no frame takes 50 ms or more.
test(`the evals page rehearsing flat out keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  page,
}) => {
  await page.goto('evals/');
  await expect(page.getByRole('status')).toHaveText(/seeds run/, { timeout: 10_000 });
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await page.getByLabel('Flat out').check();
  await page.getByLabel('Page twice after a crash').check();
  await expect(
    page.getByRole('heading', { name: 'Seed 142’s run, at the moment it broke' }),
  ).toBeVisible({
    timeout: 30_000,
  });
  // Seeds go on flat out while the page scrolls down through the strip and the run, and back.
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, i < 5 ? 400 : -400);
    await page.waitForTimeout(200);
  }
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  expect(long).toEqual([]);
});

// The cluster page keeps up too (decision 0025): 300 runs on three nodes on the page's own thread at
// 4×, a node killed and its runs recovering on the others at once, a run open in the run view, and
// no frame takes 50 ms or more.
test(`the cluster page through a kill at 4× keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  page,
}) => {
  await page.goto('cluster/');
  await page.getByRole('radio', { name: '4×' }).check();
  await expect(page.getByRole('status')).toHaveText(/1\d\d still to start/, { timeout: 60_000 });
  await page.getByRole('list', { name: 'Runs on Node 1' }).getByRole('button').first().click();
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await page.getByRole('button', { name: 'Kill Node 2' }).click();
  // The lease runs out about a second later at 4×, and the runs come back on the others.
  await expect(page.getByRole('list', { name: 'Runs on Node 2' }).getByRole('button')).toHaveCount(
    0,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(2_000);
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  expect(long).toEqual([]);
});
