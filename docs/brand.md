# Brand

Steadfast's logo is the journal mark beside the wordmark: a run's events as squares on a path, with the last one, where the run is now, in the accent. It was picked from the "Steadfast logo concepts" design, as "02 Journal" with the Electric purple.

| Colour | Hex | Use |
| --- | --- | --- |
| Ink | `#0E1726` | The mark and the wordmark on light |
| Paper | `#F3F1EC` | The mark and the wordmark on dark |
| Electric | `#7C4DFF` | The mark's last square. As text it's a little light, so the site's links use a deeper `#6236E0` on light and `#A98BFF` on dark (`demo/src/site/site.css`) |

## Files

`brand/` is the site's public folder, so each file is served at the site's root.

| File | What it is |
| --- | --- |
| `steadfast-logo.svg` | The lockup on light: ink, with the last square ringed in ink |
| `steadfast-logo-dark.svg` | The lockup on dark: paper, with the last square bare |
| `steadfast-mark.svg` | The mark alone, on light |
| `favicon.svg` | The mark drawn for 16 to 32 px: the path and the last square only, in paper on a dark tab bar |
| `steadfast-app-icon.svg` | The small mark on an ink square with rounded corners |
| `apple-touch-icon.png` | The same, 180 px and square, since iOS rounds the corners itself |

The wordmark is outlined, so nothing needs Space Grotesk to draw it: Space Grotesk at weight 600, 68 units, tracked -0.03em, beside the 100-unit mark, as the concepts set it. The site bar draws the same path inline (`demo/src/site/logo-paths.ts`), and `test/demo/logo.test.ts` checks the two match. Space Grotesk is under the SIL Open Font License, which allows outlining it.
