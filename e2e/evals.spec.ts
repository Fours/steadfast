// The evals page in Chromium (milestone 4, T6): incident 4211 rehearsed seed after seed in a
// worker, a planted bug found, shrunk and shown with its replay line, the failing seed's run opened
// at the moment it broke, the recording replayed against a changed tool, and a long run whose
// compactions the run view marks and opens (milestone 7, T5). Nothing leaves the site, and nothing
// fails.

import { expect, test as base, type Page } from '@playwright/test';
import { SITE_HOST } from './site.ts';

/** Opens the evals page with nothing leaving the site, then checks nothing left it or failed. */
const test = base.extend<{ evals: Page }>({
  evals: async ({ page }, use) => {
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
    await page.goto('evals/');
    await use(page);
    expect(offsite).toEqual([]);
    expect(errors).toEqual([]);
    await expect(page.getByRole('alert')).toHaveCount(0);
  },
});

/** Seed 142 is the first that `retry-unsafe-tool` breaks, as T4's hunt found it. */
const FOUND_MS = 30_000;

const status = (page: Page) => page.getByRole('status');
const pane = (page: Page, name: string) => page.getByRole('tabpanel', { name });

test('rehearses incident 4211 seed after seed, and every seed holds', async ({ evals: page }) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Steadfast: evals on replay');
  await expect(status(page)).toHaveText(/^(\d+) seeds run, and every one held/, {
    timeout: 10_000,
  });
  // At twenty a second, a few seconds is dozens of seeds, each drawn with its faults.
  await expect(async () => {
    const text = (await status(page).textContent()) ?? '';
    expect(Number(/^(\d+)/.exec(text)?.[1] ?? 0)).toBeGreaterThanOrEqual(40);
  }).toPass({ timeout: 10_000 });
  await expect(status(page)).toHaveText(/every one held/);
  const strip = page.getByRole('list', { name: 'Latest seeds' });
  await expect(strip.getByRole('button', { name: /^Seed \d+: \d+ faults, held$/ })).toHaveCount(24);
  await expect(page.getByRole('list', { name: 'Kinds of fault' })).toBeVisible();

  // Paused, it stops once the seed it was running is in.
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Run more seeds' })).toBeVisible();
  await page.waitForTimeout(500);
  const paused = await status(page).textContent();
  await page.waitForTimeout(1_000);
  await expect(status(page)).toHaveText(paused ?? '');
  // Run again, it carries on from the next seed rather than starting again from 1.
  const last = Number(/seed (\d+)\.$/.exec(paused ?? '')?.[1]);
  await page.getByRole('button', { name: 'Run more seeds' }).click();
  await expect(async () => {
    const latest = /seed (\d+)\.$/.exec((await status(page).textContent()) ?? '')?.[1];
    expect(Number(latest)).toBeGreaterThan(last);
  }).toPass({ timeout: 5_000 });
});

test('a planted bug is found, shrunk to one kill, shown with its replay line, and its run opens where it broke', async ({
  evals: page,
}) => {
  await page.getByLabel('Flat out').check();
  await page.getByLabel('Page twice after a crash').check();
  await expect(page.getByText('After a crash, the agent runs a tool')).toBeVisible();

  const found = page.getByRole('region', { name: /^Found: seed 142 breaks atMostOnceEffects$/ });
  await expect(found).toBeVisible({ timeout: FOUND_MS });
  await expect(found).toContainText("page_oncall, which isn't idempotent, ran again");
  await expect(found).toContainText(/Seed 142 drew \d+ faults/);
  await expect(found.getByRole('listitem')).toHaveCount(1);
  await expect(found.getByRole('listitem')).toContainText('The process is killed');

  // The replay line is Rehearsal's: the seed, the shrunk plan of one kill, and the violation.
  const command = (await found.locator('pre code').textContent()) ?? '';
  expect(command).toMatch(/^npm run rehearse -- --plant retry-unsafe-tool --replay '[\w-]+'$/);
  const line = /'([\w-]+)'/.exec(command)?.[1] ?? '';
  const decoded = JSON.parse(Buffer.from(line, 'base64url').toString('utf8')) as {
    seed: number;
    plan: { kill?: string }[];
    violation: { invariant: string };
  };
  expect(decoded.seed).toBe(142);
  expect(decoded.plan).toHaveLength(1);
  expect(decoded.plan[0]?.kill).toBe('node');
  expect(decoded.violation.invariant).toBe('atMostOnceEffects');

  // Its run opened on its own, at the last event it had journaled when the page went out again:
  // the person's approval, with the page's result not in yet.
  const run = pane(page, 'Run');
  await expect(
    run.getByRole('heading', { name: 'Seed 142’s run, at the moment it broke' }),
  ).toBeVisible();
  await expect(run.getByText(/^Event 10 of \d+$/)).toBeVisible();
  await expect(run).toContainText('As it was after event 10: oncall-lead approved page_oncall');

  // What happened outside the journal shows the bug: the page went out, the process was killed
  // before its result was written down, and the page went out again, where it broke.
  const happened = run.getByRole('list', { name: 'What happened' });
  await expect(happened.getByText(/^page_oncall did its work/)).toHaveCount(2);
  const broke = happened.locator('[data-broke]');
  await expect(broke).toHaveCount(1);
  await expect(broke).toContainText('page_oncall did its work again');
  await expect(broke).toContainText('broke atMostOnceEffects');
  await expect(happened.getByText('The process was killed')).toBeVisible();
  // The event the run view shows is marked, and picking another written one scrubs to it.
  await expect(happened.locator('[aria-current="step"]')).toContainText('10. oncall-lead approved');
  await happened.getByRole('button', { name: /^11\. page_oncall’s result$/ }).click();
  await expect(run.getByText(/^Event 11 of \d+$/)).toBeVisible();
  await expect(happened.locator('[aria-current="step"]')).toContainText('11. page_oncall’s result');

  // The whole run is there to scrub, and the tree has both runs.
  await expect(page.getByRole('list', { name: 'Runs' }).getByRole('button')).toHaveCount(2);
  const slider = run.getByRole('slider', { name: 'Event' });
  await slider.focus();
  await page.keyboard.press('End');
  await expect(run.getByText(/^Event (\d+) of \1$/)).toBeVisible();

  // The failing seeds are listed, every one breaking the plant's invariant.
  const failing = page.getByRole('region', { name: 'Seeds that broke something' });
  await expect(failing.getByRole('button', { name: 'Seed 142' })).toBeVisible();
});

test('picking a seed that held opens its run at its end', async ({ evals: page }) => {
  const seed = page
    .getByRole('list', { name: 'Latest seeds' })
    .getByRole('button', { name: /^Seed \d+: \d+ faults, held$/ })
    .last();
  await expect(seed).toBeVisible({ timeout: 10_000 });
  const n = /^Seed (\d+)/.exec((await seed.getAttribute('aria-label')) ?? '')?.[1] ?? '';
  await seed.click();
  const run = pane(page, 'Run');
  await expect(run.getByRole('heading', { name: `Seed ${n}’s run` })).toBeVisible();
  await expect(run).toContainText(`Seed ${n} held: every check passed.`);
  await expect(page.getByRole('list', { name: 'Runs' }).getByText('Finished')).toHaveCount(2);
});

test('the changed tool shows where the replay leaves the recording', async ({ evals: page }) => {
  await page
    .getByRole('tablist', { name: 'Panels' })
    .getByRole('tab', { name: 'Change a tool' })
    .click();
  await page.getByRole('button', { name: 'Round query_metrics, and replay' }).click();
  const change = pane(page, 'Change a tool');
  await expect(change).toContainText(
    'The triage agent left its recording at step 2: query_metrics returned a different result.',
  );
  await expect(change).toContainText('[0.001,0.002,0.001,0.31,0.44,0.47]');
  await expect(change).toContainText('[0,0,0,0.31,0.44,0.47]');
});

test('marks each compaction of a long run on its timeline, and opens its summary', async ({
  evals: page,
}) => {
  await page
    .getByRole('tablist', { name: 'Panels' })
    .getByRole('tab', { name: 'A long run' })
    .click();
  const long = pane(page, 'A long run');
  await long.getByRole('button', { name: 'Open incident 4318’s run' }).click();
  // The analyst, which compacts, is the run shown.
  await expect(long.getByRole('list', { name: 'Runs' }).getByText('The log analyst')).toBeVisible();
  const steps = long.getByRole('list', { name: 'Steps' });
  await expect(steps.getByRole('listitem', { name: /^Compaction before step / })).toHaveCount(2);
  const events = long.getByRole('list', { name: 'Events' });
  // Marked: a tag on each compaction's event, which no other event has.
  const marked = events
    .getByRole('listitem')
    .filter({ has: page.getByText('Compacted', { exact: true }) });
  await expect(marked).toHaveCount(2);
  await expect(marked.first()).toContainText('The transcript was compacted before step 8');

  // Picking the second compaction on the timeline shows the run as it was then, its summary open.
  await marked.nth(1).getByRole('button').click();
  await expect(long.getByRole('note')).toContainText('The transcript was compacted before step 15');
  const second = steps.getByRole('listitem', { name: 'Compaction before step 15' });
  const summary = second.locator('details').filter({
    has: page.getByText('The summary', { exact: true }),
  });
  await expect(summary).toHaveJSProperty('open', true);
  await expect(second.locator('.rv-summary')).toBeVisible();
  await expect(second.locator('.rv-summary')).toContainText('rates-cache');
  // Nothing after it has happened yet.
  await expect(steps.getByRole('listitem', { name: 'Step 15', exact: true })).toContainText(
    'The model never answered.',
  );
});

test('lists what every seed is checked for', async ({ evals: page }) => {
  await page
    .getByRole('tablist', { name: 'Panels' })
    .getByRole('tab', { name: 'What’s checked' })
    .click();
  const checks = pane(page, 'What’s checked').getByRole('listitem');
  await expect(checks).toHaveCount(9);
  await expect(checks.filter({ hasText: 'atMostOnceEffects' })).toContainText('never runs twice');
  await expect(checks.filter({ hasText: 'compactsCleanly' })).toContainText('only between steps');
});
