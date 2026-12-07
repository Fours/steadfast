// Milestone 6, T3: each Audition check passes on its task's reference solution and fails on a
// broken one, for the broken one's reason (0030). Here the solutions import the package from src/,
// through Vitest's aliases; a run imports it from npm.
import { AssertionError } from 'node:assert';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Check } from '../../audition/checks/lib.ts';

const AUDITION = new URL('../../audition/', import.meta.url);
const TASKS = readdirSync(new URL('tasks/', AUDITION))
  .filter((f) => f.endsWith('.md'))
  .map((f) => f.slice(0, -'.md'.length))
  .sort();

// What each broken solution gets wrong, which its check must name when it fails.
const BROKEN: Readonly<Record<string, string>> = {
  '1-support-agent': 'a refund that fails is never issued again',
  '2-recovery': 'issued again after the restart',
  '3-approval': 'before anyone approved it',
  '4-sub-agent': 'the analyst stops after 3 model calls',
  '5-replay': 'a changed system prompt leaves the recording',
  '6-cluster': 'a graceful leave cut a log read off',
  '7-long-run': 'more than its 200,000-token window',
};

const load = async (task: string): Promise<Check> =>
  ((await import(new URL(`checks/${task}.ts`, AUDITION).href)) as { default: Check }).default;
const solution = async (kind: 'reference' | 'broken', task: string, entry: string) =>
  (await import(new URL(`${kind}/${task}/${entry}`, AUDITION).href)) as Record<string, unknown>;

describe('Audition checks', () => {
  it('has seven tasks, each with a check, a reference solution and a broken one', () => {
    expect(TASKS).toEqual(Object.keys(BROKEN));
    for (const task of TASKS) {
      expect(readdirSync(new URL('checks/', AUDITION))).toContain(`${task}.ts`);
      expect(readdirSync(new URL(`reference/${task}/`, AUDITION))).not.toEqual([]);
      expect(readdirSync(new URL(`broken/${task}/`, AUDITION))).not.toEqual([]);
    }
  });

  describe.each(TASKS)('%s', { timeout: 60_000 }, (task) => {
    it('passes on the reference solution', async () => {
      const check = await load(task);
      await check.check(await solution('reference', task, check.entry));
    });

    it('fails on the broken one', async () => {
      const check = await load(task);
      const failure = await check.check(await solution('broken', task, check.entry)).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(AssertionError);
      expect((failure as AssertionError).message).toContain(BROKEN[task]);
    });
  });

  // Round one's checks passed solutions they shouldn't have, and were made stricter; each of
  // these is the mistake a check let through, which it now names (0030's Evidence).
  it('5-replay fails on a stand-in model not named as the recorded one', async () => {
    const check = await load('5-replay');
    const failure = await check.check(await solution('broken', '5-replay', 'stand-in.ts')).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AssertionError);
    expect((failure as AssertionError).message).toContain('the model is now scripted');
  });

  it(
    '6-cluster fails on a shutdown that needs the caller to move time on',
    { timeout: 60_000 },
    async () => {
      const check = await load('6-cluster');
      const failure = await check
        .check(await solution('broken', '6-cluster', 'idle-shutdown.ts'))
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(AssertionError);
      expect((failure as AssertionError).message).toContain('shutdown, which must stop every node');
    },
  );

  // Task 7's other ways to get a long run wrong, each of which its check names.
  it.each([
    ['low.ts', 'is low for a 200,000-token window'],
    ['steps.ts', 'ran out of model calls after'],
  ])('7-long-run fails on broken/%s', { timeout: 60_000 }, async (file, reason) => {
    const check = await load('7-long-run');
    const failure = await check.check(await solution('broken', '7-long-run', file)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(AssertionError);
    expect((failure as AssertionError).message).toContain(reason);
  });
});
