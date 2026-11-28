// At 375 px (milestone 3's open question 5): one panel at a time, picked with tabs under the
// demo's controls, and nothing scrolls sideways. Runs in the phone project only.

import { expect, panel, run, STORY_MS, test, untilAnalyst } from './fixtures.ts';

test('shows one panel at a time, picked with tabs, and nothing scrolls sideways', async ({
  demo: page,
}) => {
  const tabs = page.getByRole('tablist', { name: 'Panels' });
  await expect(tabs).toBeVisible();
  await expect(tabs.getByRole('tab', { name: 'Runs' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page, 'Runs')).toBeVisible();
  for (const hidden of [/^Steps/, 'Timeline', 'Backstage', "What's happening"]) {
    await expect(panel(page, hidden)).toBeHidden();
  }

  // The controls work here, and picking a run shows its steps.
  await untilAnalyst(page);
  await run(page, 'The log analyst').click();
  await expect(tabs.getByRole('tab', { name: 'Steps' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page, 'Steps: The log analyst')).toBeVisible();
  await expect(panel(page, 'Runs')).toBeHidden();

  await tabs.getByRole('tab', { name: 'Timeline' }).click();
  await expect(panel(page, 'Timeline').getByRole('slider', { name: 'Event' })).toBeVisible();
  await expect(panel(page, /^Steps/)).toBeHidden();

  // Backstage has tabs of its own at this width.
  await tabs.getByRole('tab', { name: 'Backstage' }).click();
  await expect(page.getByRole('tablist', { name: 'Backstage panels' })).toBeVisible();

  await tabs.getByRole('tab', { name: 'Log' }).click();
  await expect(panel(page, "What's happening")).toContainText('The log analyst', {
    timeout: STORY_MS,
  });

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
});
