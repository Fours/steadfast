import { expect, test } from '@playwright/test';

// The write-up at 375 px (milestone 3, T6): nothing scrolls sideways, the diagrams fit, and the
// comparison is a card per project. Runs in the phone project only.

test('nothing scrolls sideways, and the diagrams and comparison fit', async ({ page }) => {
  await page.goto('how-it-works/');
  await expect(page.getByRole('heading', { level: 1, name: 'How Steadfast works' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'In short' })).toBeVisible();

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);

  // Every diagram's text is inside its drawing, and every drawing inside the page.
  const overflow = await page.locator('svg.diagram').evaluateAll((svgs) =>
    svgs.flatMap((svg) => {
      const view = (svg as SVGSVGElement).viewBox.baseVal;
      const box = svg.getBoundingClientRect();
      const texts = [...svg.querySelectorAll('text')].filter((t) => {
        const b = t.getBBox();
        return b.x < 0 || b.x + b.width > view.width;
      });
      return [
        ...(box.right > window.innerWidth ? ['a drawing'] : []),
        ...texts.map((t) => t.textContent),
      ];
    }),
  );
  expect(overflow).toEqual([]);

  // A card per project: the header row is hidden, and each cell says what it is.
  const table = page.locator('#others table');
  await expect(table.locator('thead')).toHaveCSS('position', 'absolute');
  await expect(table.locator('tbody td').first()).toHaveCSS('display', 'block');
  const tableBox = await table.boundingBox();
  expect((tableBox?.x ?? 0) + (tableBox?.width ?? 0)).toBeLessThanOrEqual(375);
});
