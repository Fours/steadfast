import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHECKED, COMPARISON } from '../../demo/src/writeup/comparison.ts';

// Milestone 3, T6: the comparison is checked before it's public. Every row links to the project's
// own docs and says when it was checked, and the README's table is the same table.

const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');

/** The README's table, under "How it compares", as [project, link, what, differs] rows. */
function readmeRows(): string[][] {
  const start = README.indexOf('## How it compares');
  expect(start).toBeGreaterThan(-1);
  const section = README.slice(start, README.indexOf('\n## ', start + 1));
  return section
    .split('\n')
    .filter((line) => line.startsWith('| ['))
    .map((line) => {
      const cells = line
        .slice(1, -1)
        .split(' | ')
        .map((c) => c.trim());
      const link = /^\[(.+)\]\((https:[^)]+)\)$/.exec(cells[0] ?? '');
      return [link?.[1] ?? '', link?.[2] ?? '', cells[1] ?? '', cells[2] ?? ''];
    });
}

/** The page sets apostrophes; the README keeps them plain. */
const plain = (s: string) => s.replaceAll('’', "'");

describe('the comparison', () => {
  it('links every row to an https page, and dates when it was checked', () => {
    expect(COMPARISON.length).toBeGreaterThanOrEqual(7);
    for (const row of COMPARISON) {
      expect(new URL(row.link).protocol, row.project).toBe('https:');
      expect(row.checked, row.project).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(row.checked)), row.project).toBe(false);
      expect(row.checked <= CHECKED, row.project).toBe(true);
    }
  });

  it('is the same table in the README, row for row', () => {
    expect(readmeRows()).toEqual(
      COMPARISON.map((r) => [plain(r.project), r.link, plain(r.what), plain(r.differs)]),
    );
  });

  it('says in the README when it was checked', () => {
    expect(README).toContain(`checked against each project's own docs on ${CHECKED}`);
  });
});
