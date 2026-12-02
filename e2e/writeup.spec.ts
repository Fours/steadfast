import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { SITE_HOST } from './site.ts';

// The write-up, "How Steadfast works", at how-it-works/ (milestone 3, T6). It opens with a
// summary, cites a decision record in every section, draws its three diagrams, carries the checked
// comparison, and loads none of the demo. writeup-phone.spec.ts checks it at a phone's width.

const RECORD_IDS = readdirSync(fileURLToPath(new URL('../docs/decisions/', import.meta.url)))
  .filter((f) => /^\d{4}-.+\.md$/.test(f))
  .map((f) => f.slice(0, 4))
  .sort();

const RECORD_URL =
  /^https:\/\/github\.com\/Fours\/steadfast\/blob\/main\/docs\/decisions\/(\d{4})-[a-z0-9-]+\.md$/;

/** Opens the write-up with nothing leaving the site, and records the scripts it loads. */
async function open(page: Page) {
  const offsite: string[] = [];
  const scripts: string[] = [];
  const errors: string[] = [];
  await page.route(
    (url) => url.hostname !== SITE_HOST,
    async (route) => {
      offsite.push(route.request().url());
      await route.abort();
    },
  );
  page.on('request', (req) => {
    if (req.resourceType() === 'script') scripts.push(new URL(req.url()).pathname);
  });
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('how-it-works/');
  await expect(page.getByRole('heading', { level: 1, name: 'How Steadfast works' })).toBeVisible();
  return { offsite, scripts, errors };
}

test('opens with a summary anyone can read, before the first section', async ({ page }) => {
  const { offsite, errors } = await open(page);
  await expect(page).toHaveTitle('How Steadfast works');
  const summary = page.getByRole('region', { name: 'In short' });
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('diary');
  // The summary is for anyone: no code in it but the install command.
  await expect(summary.locator('code')).toHaveText(['npm install @kylewillett/steadfast']);
  const order = await page.locator('article h2').evaluateAll((hs) => hs.map((h) => h.textContent));
  expect(order[0]).toBe('In short');
  expect(order).toHaveLength(14);
  expect(offsite).toEqual([]);
  expect(errors).toEqual([]);
});

test('cites a decision record in every section, and every record somewhere', async ({ page }) => {
  await open(page);
  const sections = page.locator('article section[id]');
  await expect(sections).toHaveCount(13);
  for (const section of await sections.all()) {
    await expect(section.locator('a[data-record]').first()).toBeAttached();
  }
  const links = await page
    .locator('a[data-record]')
    .evaluateAll((as) => as.map((a) => [a.getAttribute('data-record'), a.getAttribute('href')]));
  for (const [id, href] of links) {
    const match = RECORD_URL.exec(href ?? '');
    expect(match?.[1], String(href)).toBe(id);
  }
  expect([...new Set(links.map(([id]) => id))].sort()).toEqual(RECORD_IDS);
});

test('the contents link to every section', async ({ page }) => {
  await open(page);
  const contents = page.getByRole('navigation', { name: 'Contents' }).getByRole('link');
  await expect(contents).toHaveCount(13);
  for (const link of await contents.all()) {
    const target = (await link.getAttribute('href')) ?? '';
    await expect(page.locator(`section${target}`)).toHaveCount(1);
  }
});

test('draws its three diagrams, each described in words', async ({ page }) => {
  await open(page);
  for (const name of ['A run tree', 'Recovery from a kill', 'An approval’s wait']) {
    const figure = page.getByRole('figure', { name });
    await expect(figure).toBeVisible();
    const drawing = figure.getByRole('img');
    await expect(drawing).toHaveAttribute('aria-label', /.{80,}/);
    const box = await drawing.boundingBox();
    expect(box?.height, name).toBeGreaterThan(150);
  }
});

test('carries the comparison, every row linked and dated', async ({ page }) => {
  await open(page);
  const table = page.locator('#others table');
  await expect(table.locator('caption')).toContainText('as of 2026-');
  const rows = table.locator('tbody tr');
  expect(await rows.count()).toBeGreaterThanOrEqual(7);
  for (const row of await rows.all()) {
    await expect(row.locator('th a')).toHaveAttribute('href', /^https:\/\//);
    await expect(row.locator('th')).toContainText(/Checked \d{4}-\d{2}-\d{2}/);
  }
});

test('loads none of the demo, and the site bar links the four pages', async ({ page }) => {
  const { scripts } = await open(page);
  expect(scripts.length).toBeGreaterThan(0);
  // Only its own chunk and what both pages share: a chunk of the demo's, or one the pages split
  // between them, would have another name.
  for (const path of scripts) expect(path).toMatch(/^\/assets\/(howItWorks|site)-[\w-]+\.js$/);

  const bar = page.getByRole('navigation', { name: 'Site' });
  await expect(bar.getByRole('link', { name: 'How it works' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(bar.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/Fours/steadfast',
  );
  await bar.getByRole('link', { name: 'Demo' }).click();
  await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();
  await page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Evals' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Steadfast: evals on replay' }),
  ).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Evals' }),
  ).toHaveAttribute('aria-current', 'page');
  await page
    .getByRole('navigation', { name: 'Site' })
    .getByRole('link', { name: 'Cluster' })
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Steadfast: many runs across nodes' }),
  ).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Site' }).getByRole('link', { name: 'Cluster' }),
  ).toHaveAttribute('aria-current', 'page');
  await page
    .getByRole('navigation', { name: 'Site' })
    .getByRole('link', { name: 'How it works' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'How Steadfast works' })).toBeVisible();
});
