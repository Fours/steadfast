// T4: the run view on the demo page, with Backstage behind a tab beside it. The tree, the steps and
// the timeline live, scrubbing by mouse and keyboard, the selection linked both ways, each button,
// a kill that both views follow with no reload, and the approval card across a kill.

import {
  actor,
  ANALYST_ACTOR,
  expect,
  log,
  panel,
  processLine,
  run,
  runs,
  show,
  steps,
  STORY_MS,
  tab,
  test,
  timeline as timelineOf,
  untilAnalyst,
} from './fixtures.ts';

test('shows the tree, the steps and the timeline live, with the text streaming', async ({
  demo: page,
}) => {
  await expect(runs(page)).toHaveCount(0);
  // The story comes first, and the other panels wait behind their tabs.
  await expect(tab(page, 'Story')).toHaveAttribute('aria-selected', 'true');
  await expect(panel(page, 'Story')).toBeVisible();
  await expect(panel(page, 'Steps')).toBeHidden();
  await expect(panel(page, 'Backstage')).toBeHidden();
  await page.getByRole('button', { name: 'Start' }).click();
  // Starting selects the new run.
  await expect(run(page, 'The triage agent')).toHaveAttribute('aria-current', 'true');
  await show(page, 'Steps');
  // The model's words appear as they're written, before its answer is journaled.
  await expect(steps(page).getByText('Writing:')).toBeVisible({ timeout: STORY_MS });
  await expect(steps(page).getByRole('listitem', { name: 'Step 1' })).toContainText(
    "I'll start with checkout's error rate.",
    { timeout: STORY_MS },
  );
  const timeline = timelineOf(page);
  await expect(timeline.getByText(/^Live: event \d+ of \d+$/)).toBeVisible();
  await expect(timeline.getByRole('list', { name: 'Events' })).toContainText('runStarted');

  // The analyst appears under the step that handed it the logs, and its own steps stream too.
  await expect(run(page, 'The log analyst')).toContainText(', from step 2.', {
    timeout: STORY_MS,
  });
  await run(page, 'The log analyst').click();
  await expect(steps(page).getByRole('heading', { name: 'Steps: The log analyst' })).toBeVisible();
  await expect(steps(page).getByText('Writing:')).toBeVisible({ timeout: STORY_MS });
  // And the triage step that started it links to it.
  await run(page, 'The triage agent').click();
  await steps(page).getByRole('button', { name: "Open The log analyst's run" }).click();
  await expect(run(page, 'The log analyst')).toHaveAttribute('aria-current', 'true');

  // What the model was asked, and what it sent, are a click away.
  const first = steps(page).getByRole('listitem', { name: 'Step 1' });
  await first.getByText('What the model was asked').click();
  await expect(first.getByRole('heading', { name: 'System prompt' })).toBeVisible();
  await expect(
    first.getByText("The system prompt and tools are the agent's as it is now"),
  ).toBeVisible();
  await first.getByText('The response as the provider sent it').click();
  await expect(first.getByText('"scripted": {')).toBeVisible();
});

test('scrubs the timeline by mouse and keyboard, marks what changed, and comes back live', async ({
  demo: page,
}) => {
  await untilAnalyst(page);
  await run(page, 'The triage agent').click();
  // Paused, so the run holds still while it's scrubbed.
  await page.getByRole('radio', { name: 'Pause' }).check();
  const timeline = timelineOf(page);
  const events = timeline.getByRole('list', { name: 'Events' });
  await expect(events.getByRole('listitem')).not.toHaveCount(2, { timeout: STORY_MS });

  // Picking event 2 shows the run as it was after it, with step 1's model call marked.
  await events.getByRole('button', { name: /^2 modelResponded/ }).click();
  await expect(timeline.getByText(/^Event 2 of \d+$/)).toBeVisible();
  await expect(steps(page).getByRole('note')).toContainText(
    'As it was after event 2: The model answered step 1, and asked for query_metrics',
  );
  await expect(steps(page).getByRole('listitem', { name: /^Step/ })).toHaveCount(1);
  await expect(steps(page).getByRole('region', { name: "Step 1's model call" })).toHaveAttribute(
    'data-changed',
    '',
  );

  // The arrow keys move one event at a time. Event 3 is the metrics query's result.
  const slider = timeline.getByRole('slider', { name: 'Event' });
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(timeline.getByText(/^Event 3 of \d+$/)).toBeVisible();
  await expect(steps(page).getByRole('note')).toContainText('query_metrics returned');
  await expect(steps(page).getByRole('listitem', { name: 'query_metrics' })).toHaveAttribute(
    'data-changed',
    '',
  );
  // One press at a time: the view redraws once a frame, as a held key's repeats allow.
  await page.keyboard.press('ArrowLeft');
  await expect(timeline.getByText(/^Event 2 of \d+$/)).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(timeline.getByText(/^Event 1 of \d+$/)).toBeVisible();
  await expect(steps(page).getByRole('note')).toContainText('The run started');

  // Dragging the slider to its right end shows the last event.
  const box = await slider.boundingBox();
  if (box === null) throw new Error('The slider has no box');
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 20, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(timeline.getByText(/^Event (\d+) of \1$/)).toBeVisible();

  await timeline.getByRole('button', { name: 'Live' }).click();
  await expect(timeline.getByText(/^Live: event \d+ of \d+$/)).toBeVisible();
  await expect(steps(page).getByRole('note')).toHaveCount(0);
  await expect(timeline.getByRole('button', { name: 'Live' })).toBeDisabled();
});

test('links a run to its actor in Backstage, and an actor to its run', async ({ demo: page }) => {
  await untilAnalyst(page);
  // Paused, so the analyst's actor and its children stay while they're picked.
  await page.getByRole('radio', { name: 'Pause' }).check();
  await show(page, 'Backstage');
  // The triage run is selected, so Backstage selects its actor.
  await expect(actor(page, 'run')).toHaveAttribute('aria-selected', 'true');

  // Picking a run while Backstage shows picks its actor, and Backstage stays.
  await run(page, 'The log analyst').click();
  await expect(tab(page, 'Backstage')).toHaveAttribute('aria-selected', 'true');
  await expect(actor(page, ANALYST_ACTOR)).toHaveAttribute('aria-selected', 'true');
  await expect(actor(page, 'run')).toHaveAttribute('aria-selected', 'false');

  // Picking the triage run's actor selects the run.
  await actor(page, 'run').click();
  await expect(run(page, 'The triage agent')).toHaveAttribute('aria-current', 'true');
  await expect(
    steps(page).getByRole('heading', { name: 'Steps: The triage agent', includeHidden: true }),
  ).toBeAttached();

  // Picking the analyst's actor selects its run.
  await actor(page, ANALYST_ACTOR).click();
  await expect(run(page, 'The log analyst')).toHaveAttribute('aria-current', 'true');
  await expect(actor(page, ANALYST_ACTOR)).toHaveAttribute('aria-selected', 'true');

  // A step child names its run too, and stays picked in Backstage. The triage run waits on the
  // analyst, so a step child still running is the analyst's. Stopped ones stay in the tree.
  await run(page, 'The triage agent').click();
  await expect(actor(page, 'run')).toHaveAttribute('aria-selected', 'true');
  const child = actor(page, /^(model|tool)-\d+[^,]*, running, /).first();
  await child.click();
  await expect(child).toHaveAttribute('aria-selected', 'true');
  await expect(run(page, 'The log analyst')).toHaveAttribute('aria-current', 'true');
});

test('after a kill, the run view and Backstage follow the new process, with no reload', async ({
  demo: page,
}) => {
  await untilAnalyst(page);
  await run(page, 'The log analyst').click();
  await expect(actor(page, ANALYST_ACTOR)).toHaveAttribute('aria-selected', 'true');
  const answered = async () =>
    Number(
      /(\d+) steps? answered/.exec(
        (await steps(page).locator('.rv-run-line').textContent()) ?? '',
      )?.[1],
    );
  const before = await answered();

  await page.getByRole('button', { name: 'Kill the process' }).click();
  await expect(processLine(page)).toHaveText(/The process is down/);
  await expect(processLine(page)).toHaveText(/started again 1 time/, { timeout: STORY_MS });
  // Backstage starts over on the new system, and finds the analyst's actor again.
  await expect(actor(page, ANALYST_ACTOR)).toHaveAttribute('aria-selected', 'true', {
    timeout: STORY_MS,
  });
  await expect(log(page)).toContainText('The log analyst comes back from its journal');
  // The run view carries on from the journal: more steps, none lost.
  await expect.poll(answered, { timeout: STORY_MS }).toBeGreaterThan(before);
  await expect(run(page, 'The log analyst')).toContainText('Finished', { timeout: STORY_MS });
});

test('the approval card comes back after a kill, and approving it finishes the run', async ({
  demo: page,
}) => {
  await page.getByRole('button', { name: 'Start' }).click();
  await show(page, 'Steps');
  const card = page.getByText('Approve page_oncall to payments?');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(run(page, 'The triage agent')).toContainText('Waiting for a person');
  await expect(steps(page).getByText(/Still waiting\./)).toBeVisible();

  await page.getByRole('button', { name: 'Kill the process' }).click();
  await expect(card).toBeHidden();
  await expect(card).toBeVisible({ timeout: STORY_MS });
  await expect(run(page, 'The triage agent')).toContainText('Waiting for a person');

  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(run(page, 'The triage agent')).toContainText('Finished', { timeout: STORY_MS });
  await expect(steps(page).getByText(/Approved by visitor/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New incident' })).toBeEnabled();
});

test('each button: rate limit, tool outage, cancel and a new incident', async ({ demo: page }) => {
  // The rate limit fails the first model call, and the step tries again.
  await page.getByRole('button', { name: 'Rate limit' }).click();
  await expect(page.getByText('Armed: the next model call will be rate limited.')).toBeVisible();
  // The outage fails the first two metric or log reads, and each restarts with backoff.
  await page.getByRole('button', { name: 'Tool outage' }).click();
  await page.getByRole('button', { name: 'Start' }).click();
  await show(page, 'Steps');
  const step1 = steps(page).getByRole('listitem', { name: 'Step 1' });
  await expect(step1.getByText(/^Attempt 1 failed: .*429/)).toBeVisible({ timeout: STORY_MS });
  await expect(step1).toContainText("I'll start with checkout's error rate.", {
    timeout: STORY_MS,
  });
  const query = step1.getByRole('listitem', { name: 'query_metrics' });
  await expect(query.getByText(/^Attempt 2 failed/)).toBeVisible({ timeout: STORY_MS });
  await expect(query.getByText('Returned')).toBeVisible({ timeout: STORY_MS });

  // Cancel finishes every run in the tree cancelled.
  await expect(run(page, 'The log analyst')).toBeVisible({ timeout: STORY_MS });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(run(page, 'The triage agent')).toContainText('Cancelled', { timeout: STORY_MS });
  await expect(run(page, 'The log analyst')).toContainText('Cancelled', { timeout: STORY_MS });

  // A new incident joins the tree, and the old one stays to scrub.
  await page.getByRole('button', { name: 'New incident' }).click();
  await expect(runs(page)).toContainText('incident-4212');
  await expect(runs(page)).toContainText('incident-4211');
  await expect(runs(page).getByRole('button', { name: /incident-4212\./ })).toHaveAttribute(
    'aria-current',
    'true',
  );
});
