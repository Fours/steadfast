// The demo page: incident 4211's buttons, the approval cards and the plain-words log, on the
// demo's domain. T4 replaces the log with the run view, and puts Backstage beside it.

import './styles.css';
import type { Speed } from './domain/clock.ts';
import { incidentDemo, type ApprovalCard, type DemoEvent } from './domain/incident-demo.ts';
import { messageChannelYield } from './domain/yield.ts';
import { whoIs } from '../../examples/incident-triage/incident/narrate.ts';

function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`The page has no #${id}`);
  return element;
}

function buttonById(id: string): HTMLButtonElement {
  const element = byId(id);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`#${id} isn't a button`);
  return element;
}

const controls = {
  start: buttonById('start'),
  rateLimit: buttonById('rate-limit'),
  outage: buttonById('outage'),
  kill: buttonById('kill'),
  cancel: buttonById('cancel'),
};
const processLine = byId('process');
const armedLine = byId('armed');
const cards = byId('cards');
const noCards = byId('no-cards');
const lines = byId('lines');
const writing = byId('writing');
const errors = byId('errors');

const { yieldToEventLoop } = messageChannelYield();
const demo = incidentDemo({ yieldToEventLoop });
let everFinished = false;
// The text being written now, by run, with the attempt it belongs to.
const previews = new Map<string, { readonly key: string; text: string }>();

function fail(error: unknown): void {
  const alert = document.createElement('p');
  alert.setAttribute('role', 'alert');
  alert.textContent = `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
  errors.append(alert);
}

/** Runs a press, and shows its failure, if it fails. */
function pressed(press: () => Promise<unknown>): void {
  press().then(refresh, fail);
}

function refresh(): void {
  const running = demo.running;
  controls.start.textContent = everFinished ? 'New incident' : 'Start';
  controls.start.disabled = !demo.up || running !== undefined;
  controls.rateLimit.disabled = !demo.up;
  controls.outage.disabled = !demo.up;
  controls.kill.disabled = !demo.up;
  controls.cancel.disabled = !demo.up || running === undefined;
  processLine.textContent = demo.up
    ? `The process is running${demo.generation > 0 ? `, started again ${String(demo.generation)} ${demo.generation === 1 ? 'time' : 'times'}` : ''}.${running === undefined ? '' : ` Working on ${running}.`}`
    : 'The process is down. It starts again in 2 s, from the journal.';
  const { rateLimits, outageCalls } = demo.faults.armed;
  const armed = [
    rateLimits > 0 ? 'the next model call will be rate limited' : '',
    outageCalls > 0 ? `the next ${String(outageCalls)} metric or log reads will fail` : '',
  ].filter((s) => s !== '');
  armedLine.textContent = armed.length === 0 ? '' : `Armed: ${armed.join(', and ')}.`;
}

function showCards(list: readonly ApprovalCard[]): void {
  cards.replaceChildren(
    ...list.map((card) => {
      const item = document.createElement('li');
      item.className = 'card';
      const question = document.createElement('p');
      question.className = 'question';
      question.textContent = card.question;
      const detail = document.createElement('p');
      detail.className = 'quiet';
      detail.textContent = `${card.runId}, call ${card.callId}: ${JSON.stringify(card.input)}`;
      const decide = (approved: boolean) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = approved ? 'Approve' : 'Deny';
        button.addEventListener('click', () => {
          pressed(() => demo.decide(card.runId, card.callId, approved));
        });
        return button;
      };
      item.append(question, detail, decide(true), decide(false));
      return item;
    }),
  );
  noCards.hidden = list.length > 0;
}

function showPreview(): void {
  const live = [...previews.entries()].at(-1);
  writing.textContent =
    live === undefined ? '' : `${whoIs(live[0])} is writing: “${live[1].text.trim()}”`;
}

function addLine(runId: string, words: string, detail: readonly string[]): void {
  const item = document.createElement('li');
  if (runId.includes('/')) item.className = 'sub';
  if (detail.length === 0) {
    item.textContent = words;
  } else {
    const more = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = words;
    const pre = document.createElement('pre');
    pre.textContent = [runId, ...detail].join('\n');
    more.append(summary, pre);
    item.append(more);
  }
  lines.append(item);
  item.scrollIntoView({ block: 'nearest' });
}

function heard(event: DemoEvent): void {
  switch (event.type) {
    case 'narration': {
      const told = event.narration;
      if (told.kind === 'text') {
        const key = `${String(told.step)} ${String(told.attempt)}`;
        const preview = previews.get(told.runId);
        if (preview?.key === key) preview.text += told.text;
        else previews.set(told.runId, { key, text: told.text });
        showPreview();
        return;
      }
      // Anything journaled ends the run's preview: its response is in, or it moved on.
      previews.delete(told.runId);
      showPreview();
      addLine(told.runId, told.words, told.detail);
      return;
    }
    case 'approvals':
      showCards(event.cards);
      return;
    case 'process':
      if (!event.up) {
        previews.clear();
        showPreview();
        addLine('', 'The process was killed. Whatever it was doing stopped mid-step.', []);
      } else {
        addLine('', 'A new process starts, on the same journal.', []);
      }
      refresh();
      return;
    case 'page':
      addLine('', `📟 Payments' on-call is paged: “${event.page.summary}”`, []);
      return;
    case 'finished':
      everFinished = true;
      refresh();
      return;
    case 'progress':
      return;
  }
}

demo.subscribe(heard);
controls.start.addEventListener('click', () => {
  pressed(() => demo.start());
});
controls.rateLimit.addEventListener('click', () => {
  pressed(() => demo.rateLimit());
});
controls.outage.addEventListener('click', () => {
  pressed(() => demo.toolOutage());
});
controls.kill.addEventListener('click', () => {
  pressed(() => demo.kill());
});
controls.cancel.addEventListener('click', () => {
  pressed(() => demo.cancel());
});
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="speed"]')) {
  radio.addEventListener('change', () => {
    demo.clock.speed = Number(radio.value) as Speed;
  });
}

// Virtual time moves on with each animation frame, at the chosen speed (decision 0013).
let last: number | undefined;
let stopped = false;
function frame(now: number): void {
  const elapsed = last === undefined ? 0 : now - last;
  last = now;
  demo.clock.tick(elapsed).then(
    () => {
      if (!stopped) requestAnimationFrame(frame);
    },
    (error: unknown) => {
      stopped = true;
      fail(error);
    },
  );
}
showCards([]);
refresh();
requestAnimationFrame(frame);
