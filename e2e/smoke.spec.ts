// The built page in Chromium: incident 4211 runs at 4×, the process is killed while the log
// analyst works and comes back from the journal, the page to payments is approved on its card, and
// the incident finishes, with nothing leaving the site and nothing failing.

import { expect, log, processLine, STORY_MS, test } from './fixtures.ts';

test('runs incident 4211 to the end, through a kill, approved on its card', async ({
  demo: page,
}) => {
  await expect(page.getByRole('heading', { name: 'Steadfast: incident 4211' })).toBeVisible();
  await page.getByRole('button', { name: 'Start' }).click();

  await expect(log(page)).toContainText("The log analyst is reading checkout's log.", {
    timeout: STORY_MS,
  });
  await page.getByRole('button', { name: 'Kill the process' }).click();
  await expect(processLine(page)).toHaveText(/The process is down/);
  await expect(log(page)).toContainText('The log analyst comes back from its journal', {
    timeout: STORY_MS,
  });
  await expect(processLine(page)).toHaveText(/started again 1 time/);
  await expect(log(page)).toContainText("The log analyst is reading payments' log.", {
    timeout: STORY_MS,
  });
  await expect(page.getByText('Approve page_oncall to payments?')).toBeVisible({
    timeout: STORY_MS,
  });
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(log(page)).toContainText('The triage agent finished:', { timeout: STORY_MS });
  await expect(page.getByRole('button', { name: 'New incident' })).toBeEnabled();
});
