import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOGO_VIEW_BOX, WORDMARK_PATH } from '../../demo/src/site/logo-paths.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// The logo lives in brand/, and the site bar draws it inline so it takes the page's colours.
describe('the logo', () => {
  it("draws the site bar's wordmark as brand/ does", () => {
    for (const file of ['brand/steadfast-logo.svg', 'brand/steadfast-logo-dark.svg']) {
      const svg = read(file);
      expect(svg).toContain(`d="${WORDMARK_PATH}"`);
      expect(svg).toContain(`viewBox="${LOGO_VIEW_BOX}"`);
    }
  });

  it('links both pages of the site to the favicon and the touch icon', () => {
    for (const page of ['', 'how-it-works/']) {
      const html = read(`demo/${page}index.html`);
      expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
      expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
    }
  });
});
