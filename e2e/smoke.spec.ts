// The built page in Chromium: incident 4211 runs at 4×, the process is killed while the log
// analyst works and comes back from the journal, the page to payments is approved on its card, and
// the incident finishes, with nothing leaving the site and nothing failing.

import { expect, test } from '@playwright/test';

test('runs incident 4211 to the end, through a kill, approved on its card', async ({ page }) => {
  const offsite: string[] = [];
  const errors: string[] = [];
  // The demo has no backend: record and block anything that leaves the site.
  await page.route(
    (url) => url.hostname !== 'localhost',
    async (route) => {
      offsite.push(route.request().url());
      await route.abort();
    },
  );
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Steadfast: incident 4211' })).toBeVisible();
  await page.getByRole('radio', { name: '4×' }).check();
  await page.getByRole('button', { name: 'Start' }).click();

  const log = page.getByRole('list').filter({ hasText: 'takes incident-4211' });
  await expect(log).toContainText("The log analyst is reading checkout's log.", {
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Kill the process' }).click();
  await expect(page.getByRole('status')).toHaveText(/The process is down/);
  await expect(log).toContainText('The log analyst comes back from its journal', {
    timeout: 30_000,
  });
  await expect(page.getByRole('status')).toHaveText(/started again 1 time/);
  await expect(log).toContainText("The log analyst is reading payments' log.", {
    timeout: 30_000,
  });
  await expect(page.getByText('Approve page_oncall to payments?')).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(log).toContainText('The triage agent finished:', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'New incident' })).toBeEnabled();

  expect(offsite).toEqual([]);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});
