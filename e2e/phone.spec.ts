// At 375 px (milestone 3's open question 5): one panel at a time, picked with tabs under the
// demo's controls, the runs among them, and nothing scrolls sideways. Runs in the phone project
// only.

import { expect, panel, run, show, STORY_MS, tab, test, untilAnalyst } from './fixtures.ts';

test('shows one panel at a time, picked with tabs, and nothing scrolls sideways', async ({
  demo: page,
}) => {
  await expect(page.getByRole('tablist', { name: 'Panels' })).toBeVisible();
  await expect(tab(page, 'Story')).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page, 'Story')).toBeVisible();
  for (const hidden of ['Runs', 'Steps', 'Backstage']) {
    await expect(panel(page, hidden)).toBeHidden();
  }

  // The controls work here, and picking a run shows its steps, with its timeline under them.
  await show(page, 'Runs');
  await expect(panel(page, 'Story')).toBeHidden();
  await untilAnalyst(page);
  await run(page, 'The log analyst').click();
  await expect(tab(page, 'Steps')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Steps: The log analyst' })).toBeVisible();
  await expect(panel(page, 'Runs')).toBeHidden();
  const slider = page.getByRole('region', { name: 'Timeline' }).getByRole('slider', {
    name: 'Event',
  });
  await slider.scrollIntoViewIfNeeded();
  await expect(slider).toBeVisible();

  // Backstage has tabs of its own at this width.
  await show(page, 'Backstage');
  await expect(page.getByRole('tablist', { name: 'Backstage panels' })).toBeVisible();
  await expect(panel(page, 'Steps')).toBeHidden();

  await show(page, 'Story');
  await expect(panel(page, 'Story')).toContainText('The log analyst', { timeout: STORY_MS });

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
});
