# SPEC: satin glass "aurō"

Build a static page that looks like `target/target.jpg` (736x920).

## Requirements
- Files: `index.html` + CSS (`style.css` or inline). No JS needed.
- Renders at **exactly 736x920** (viewport 736x920, scale 1).
- Look: warm brown-taupe background; centered rounded-rect satin glass panel with soft glowing edges;
  panel gradient: dark brown/black upper-left, orange left edge, teal/gray upper-right, cream/peach bottom;
  fine grain over everything.
- Text "aurō" centered, white, **real editable HTML text** (not an image, not SVG paths),
  in a rounded sans font. Font: free OFL rounded sans, bundled in `fonts/` (placeholder uses Nunito, OFL).
  You may swap in a closer OFL font (add its file + OFL.txt).
- Allowed: HTML/CSS only (gradients, backdrop-filter, SVG filters such as feTurbulence for noise, blur).
- **Forbidden:** embedding or referencing the target raster (or any raster derived from it) in any form
  (img, background-image, canvas, data URI, SVG `<image>`).
- No network access at render time. Everything is in the repo.

## Done = pixel diff <= 2%
Metric (see `scripts/diff.mjs`):
1. Screenshot `index.html` with Playwright Chromium at 736x920, deviceScaleFactor 1 -> `out/result.png`.
2. Decode `target/target.jpg` to RGBA.
3. `pixelmatch(target, result, diff, 736, 920, { threshold: 0.2, includeAA: true })` counts mismatched pixels
   (threshold = per-pixel YIQ colour-distance tolerance; no anti-alias forgiveness).
4. `diff % = mismatched / (736*920) * 100`. Pass if <= 2.
5. Outputs: `out/target.png`, `out/result.png`, `out/diff.png` (red = mismatch), `out/summary.json`.

Run: `npm ci && npx playwright install chromium && npm run diff` (exit code 1 if > 2%).

## PR rules
- Work on a fork branch, open a PR to `main`. Do not edit `target/`, `scripts/`, `.github/`, or the metric.
- CI (`diff` workflow) runs the script and a trusted `comment` workflow posts target / result / diff
  side by side with the diff % as a PR comment. Every PR must show it.
