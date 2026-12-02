// The cluster page at 375 px (milestone 5, T7): one panel at a time, the nodes among them, and
// nothing scrolls sideways, through a kill and a run opened in the run view. Runs in the phone
// project only.

import { expect, test, type Page } from '@playwright/test';

const tab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: 'Panels' }).getByRole('tab', { name, exact: true });
const pane = (page: Page, name: string) => page.getByRole('tabpanel', { name });
const width = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

test('shows one panel at a time through a kill and a run, and nothing scrolls sideways', async ({
  page,
}) => {
  await page.goto('cluster/');
  await page.getByRole('radio', { name: '4×' }).check();
  await expect(tab(page, 'Nodes')).toHaveAttribute('aria-selected', 'true');
  await expect(pane(page, 'Nodes')).toBeVisible();
  for (const hidden of ['What it cost', 'Run']) await expect(pane(page, hidden)).toBeHidden();

  const runsOn2 = page.getByRole('list', { name: 'Runs on Node 2' }).getByRole('button');
  await expect(runsOn2.first()).toBeVisible({ timeout: 30_000 });
  expect(await width(page)).toBeLessThanOrEqual(375);

  await page.getByRole('button', { name: 'Kill Node 2' }).click();
  await expect(runsOn2).toHaveCount(0, { timeout: 60_000 });
  expect(await width(page)).toBeLessThanOrEqual(375);

  await tab(page, 'What it cost').click();
  await expect(pane(page, 'Nodes')).toBeHidden();
  await expect(pane(page, 'What it cost')).toContainText('Node 2 was killed');
  expect(await width(page)).toBeLessThanOrEqual(375);

  await tab(page, 'Nodes').click();
  await page.getByRole('list', { name: 'Runs on Node 1' }).getByRole('button').first().click();
  await expect(tab(page, 'Run')).toHaveAttribute('aria-selected', 'true');
  await expect(pane(page, 'Run').getByRole('list', { name: 'Events' })).toContainText('runStarted');
  expect(await width(page)).toBeLessThanOrEqual(375);
});
