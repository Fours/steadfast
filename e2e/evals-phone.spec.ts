// The evals page at 375 px (milestone 4, T6): one panel at a time, the seeds among them, and
// nothing scrolls sideways, the replay line and the changed tool's results included. Runs in the
// phone project only.

import { expect, test, type Page } from '@playwright/test';

const tab = (page: Page, name: string) =>
  page.getByRole('tablist', { name: 'Panels' }).getByRole('tab', { name, exact: true });
const pane = (page: Page, name: string) => page.getByRole('tabpanel', { name });
const width = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);

test('shows one panel at a time, finds a planted bug, and nothing scrolls sideways', async ({
  page,
}) => {
  await page.goto('evals/');
  await expect(tab(page, 'Seeds')).toHaveAttribute('aria-selected', 'true');
  await expect(pane(page, 'Seeds')).toBeVisible();
  for (const hidden of ['Run', 'Change a tool', 'What’s checked']) {
    await expect(pane(page, hidden)).toBeHidden();
  }

  await page.getByLabel('Flat out').check();
  await page.getByLabel('Page twice after a crash').check();
  const found = page.getByRole('region', { name: /^Found: seed 142/ });
  await expect(found).toBeVisible({ timeout: 30_000 });
  expect(await width(page)).toBeLessThanOrEqual(375);

  await found.getByRole('button', { name: 'See seed 142’s run' }).click();
  await expect(tab(page, 'Run')).toHaveAttribute('aria-selected', 'true');
  await expect(pane(page, 'Seeds')).toBeHidden();
  await expect(pane(page, 'Run').getByText(/^Event 10 of \d+$/)).toBeVisible();
  expect(await width(page)).toBeLessThanOrEqual(375);

  await tab(page, 'Change a tool').click();
  await page.getByRole('button', { name: 'Round query_metrics, and replay' }).click();
  await expect(pane(page, 'Change a tool')).toContainText('left its recording at step 2');
  expect(await width(page)).toBeLessThanOrEqual(375);
});
