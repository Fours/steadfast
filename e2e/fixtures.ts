// What every test of the demo shares: the page opened with nothing leaving the site, at 4× so a
// lot happens in a few seconds, and checks afterwards that nothing failed. And ways to find the
// run view's and Backstage's parts, as a visitor would, by role and name.

import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { SITE_HOST } from './site.ts';

export { expect };

/** How long a test waits for the story to reach a point, at 4×. */
export const STORY_MS = 45_000;

/** Opens the demo at 4×, hands the page to the test, then checks nothing left the site or failed. */
async function opened(page: Page, use: (page: Page) => Promise<void>) {
  const offsite: string[] = [];
  const errors: string[] = [];
  // The demo has no backend: record and block anything that leaves the site.
  await page.route(
    (url) => url.hostname !== SITE_HOST,
    async (route) => {
      offsite.push(route.request().url());
      await route.abort();
    },
  );
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();
  await page.getByRole('radio', { name: '4×' }).check();

  await use(page);

  expect(offsite).toEqual([]);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
}

export const test = base.extend<{ demo: Page }>({
  demo: async ({ page }, use) => {
    await opened(page, use);
  },
});

/** One of the pane's panels, by its tab: Story, Steps or Backstage, and Runs on a phone. */
export const panel = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('tabpanel', { name });

/** The page's tab called `name`. */
export const tab = (page: Page, name: string): Locator =>
  page.getByRole('tablist', { name: 'Panels' }).getByRole('tab', { name, exact: true });

/** Shows the panel behind the tab called `name`. */
export async function show(page: Page, name: string): Promise<void> {
  await tab(page, name).click();
  await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
}

/** The run view's tree of runs. */
export const runs = (page: Page): Locator => page.getByRole('list', { name: 'Runs' });

/** The tree's button for the run of `who`, such as "The log analyst". */
export const run = (page: Page, who: string): Locator =>
  runs(page).getByRole('button', { name: new RegExp(`^${who}`) });

/** The selected run's steps, found behind their tab too, so a test can check what they hold. */
export const steps = (page: Page): Locator =>
  page.getByRole('tabpanel', { name: 'Steps', includeHidden: true });

/** The selected run's timeline, beside its steps. */
export const timeline = (page: Page): Locator => page.getByRole('region', { name: 'Timeline' });

/** The plain-words log, the Story tab's, found behind its tab too. */
export const log = (page: Page): Locator =>
  page.getByRole('list', { name: "What's happening", includeHidden: true });

/** The process line under the buttons. */
export const processLine = (page: Page): Locator => page.locator('#process');

/** Backstage's actor tree, found behind its tab too, so a test can check what it selects. */
export const actors = (page: Page): Locator =>
  page.getByRole('tree', { name: 'Actors', includeHidden: true });

/** Backstage's row for the actor called `name`. */
export const actor = (page: Page, name: string | RegExp): Locator =>
  actors(page).getByRole('treeitem', {
    name: typeof name === 'string' ? new RegExp(`^${name}, `) : name,
    includeHidden: true,
  });

/** The analyst's actor: the triage run's child for its delegation. */
export const ANALYST_ACTOR = /^sub-\d+-[^,]+, /;

/** Starts incident 4211 and waits for the log analyst to be at work. */
export async function untilAnalyst(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(run(page, 'The log analyst')).toBeVisible({ timeout: STORY_MS });
}
