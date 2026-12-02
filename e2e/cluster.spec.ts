// The cluster page in Chromium (milestone 5, T7): 300 incident runs on three nodes in the page, at
// 4×. Killing a node greys its runs and moves them to the others a lease later, with the counter
// saying what the kill cost; a graceful leave moves runs with nothing repeated or interrupted; and
// a run opened in the run view has each node it ran on marked on its timeline. Nothing leaves the
// site, and nothing fails.

import { expect, test as base, type Page } from '@playwright/test';
import { SITE_HOST } from './site.ts';

/** Opens the cluster page at 4× with nothing leaving the site, then checks nothing failed. */
const test = base.extend<{ cluster: Page }>({
  cluster: async ({ page }, use) => {
    const offsite: string[] = [];
    const errors: string[] = [];
    await page.route(
      (url) => url.hostname !== SITE_HOST,
      async (route) => {
        offsite.push(route.request().url());
        await route.abort();
      },
    );
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto('cluster/');
    await page.getByRole('radio', { name: '4×' }).check();
    await use(page);
    expect(offsite).toEqual([]);
    expect(errors).toEqual([]);
    await expect(page.getByRole('alert')).toHaveCount(0);
  },
});

/** Long enough at 4× for a wave or two, a failover, or every run to finish. */
const STORY_MS = 60_000;

const node = (page: Page, n: number) => page.getByRole('region', { name: `Node ${String(n)}` });
const dots = (page: Page, n: number) =>
  page.getByRole('list', { name: `Runs on Node ${String(n)}` }).getByRole('button');
const pane = (page: Page, name: string) => page.getByRole('tabpanel', { name });
const status = (page: Page) => page.getByRole('status');

/** Waits until 100 runs have started, so every node has some. */
async function busy(page: Page): Promise<void> {
  await expect(status(page)).toHaveText(/(1\d\d|2\d\d) still to start/, { timeout: STORY_MS });
  await expect(status(page)).toHaveText(/1\d\d still to start/, { timeout: STORY_MS });
}

test('runs 300 runs on three nodes, and a killed node’s runs carry on elsewhere', async ({
  cluster: page,
}) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Steadfast: many runs across nodes',
  );
  await busy(page);
  for (const n of [1, 2, 3]) expect(await dots(page, n).count()).toBeGreaterThan(5);

  await page.getByRole('button', { name: 'Kill Node 2' }).click();
  await expect(node(page, 2)).toContainText('Killed');
  // At once, every run on it is on a dead node.
  const lost = await dots(page, 2).count();
  expect(lost).toBeGreaterThan(5);
  await expect(dots(page, 2).and(page.locator('.spot-lost'))).toHaveCount(lost);
  // A lease later, they're all back on the others.
  await expect(dots(page, 2)).toHaveCount(0, { timeout: STORY_MS });

  const cost = pane(page, 'What it cost');
  await expect(cost.getByRole('list', { name: 'Presses, newest first' })).toContainText(
    `Node 2 was killed with ${String(lost)} runs on it. ${String(lost)} came back on the other nodes`,
  );
  await expect(cost).toContainText(
    /\d+ model calls? and \d+ tool calls? made again, \d+ calls interrupted, no page sent twice\./,
  );

  await expect(status(page)).toHaveText(/^300 of 300 runs finished/, { timeout: 2 * STORY_MS });
  await expect(page.getByRole('heading', { name: 'Finished: 300' })).toBeVisible();
});

test('a graceful leave moves its runs with nothing repeated or interrupted', async ({
  cluster: page,
}) => {
  await busy(page);
  await page.getByRole('button', { name: 'Leave gracefully: Node 3' }).click();
  await expect(node(page, 3)).toContainText(/Leaving|Left/);
  await expect(node(page, 3)).toContainText('Left', { timeout: STORY_MS });
  await expect(dots(page, 3)).toHaveCount(0);
  const presses = pane(page, 'What it cost').getByRole('list', { name: 'Presses, newest first' });
  await expect(presses).toContainText(/Node 3 left gracefully with \d+ runs on it\. \d+ moved/);
  await expect(presses).toContainText('No call made twice, none interrupted, no page sent twice.');

  await page.getByRole('button', { name: 'Restart Node 3' }).click();
  await expect(node(page, 3)).toContainText('Up, started again', { timeout: STORY_MS });
  await expect(presses).toContainText(/Node 3 started again\. \d+ runs? moved to it/, {
    timeout: STORY_MS,
  });
});

test('a run opened in the run view marks each node it ran on', async ({ cluster: page }) => {
  await busy(page);
  const run = dots(page, 2).and(page.locator('.spot-model')).first();
  const name = (await run.getAttribute('aria-label'))?.split(':')[0] ?? '';
  expect(name).toMatch(/^incident-\d{3}$/);
  await run.click();
  const view = pane(page, 'Run');
  await expect(view.getByRole('heading', { level: 2 })).toHaveText(name);
  const events = view.getByRole('list', { name: 'Events' });
  await expect(events).toContainText('runStarted');
  await expect(events.locator('.rv-mark')).toHaveText(['On Node 2']);

  await page.getByRole('button', { name: 'Kill Node 2' }).click();
  // The run comes back on another node, and its next events are marked with it.
  await expect(events.locator('.rv-mark')).toHaveText(['On Node 2', /^On Node [13]$/], {
    timeout: STORY_MS,
  });
  await expect(events).toContainText('runFinished', { timeout: STORY_MS });
  await expect(view).toContainText(/Finished, last on Node [13]/);
});

test('adds nodes up to five', async ({ cluster: page }) => {
  await busy(page);
  const add = page.getByRole('button', { name: 'Add a node' });
  await add.click();
  await expect(node(page, 4)).toBeVisible();
  await add.click();
  await expect(node(page, 5)).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(dots(page, 5).first()).toBeVisible({ timeout: STORY_MS });
});
