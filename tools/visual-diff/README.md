# visual-diff

Reusable silhouette-aware image comparison (not satin-glass-specific).

## Why

Global pixel% / SSIM barely move for outline errors, and raw edge IoU mixes interior texture with the outer silhouette. This tool splits those signals and auto-zooms the worst regions.

## Install / deps

Uses the host project’s `pngjs` and (for JPEG inputs) `jpeg-js`. No extra install when run inside this repo.

## CLI

```bash
node tools/visual-diff/cli.mjs --target target.png --result result.png --out out/vd
```

Outputs:

- `report.json` — silhouette IoU, Chamfer mean/p95 (px), 8 angular signed offsets, interior edge IoU, worst-region list
- `mask-target.png` / `mask-result.png`
- `worst/region-*-{silhouette|interior}.png` — 4× upscaled crops with cyan (target) / magenta (result) outlines

## API

```js
import { compareVisual } from './index.mjs';
const report = compareVisual(targetImg, resultImg, { outDir: 'out/vd' });
```

Images are `{ width, height, data }` RGBA buffers.

## Masking (generic)

Foreground mask from border-estimated background color + adaptive distance threshold + open/close morphology + largest component. **No hardcoded object coordinates.**

## Metrics

| Metric | Meaning |
|---|---|
| `silhouette.iou` | Mask intersection-over-union |
| `silhouette.chamferMeanPx` / `chamferP95Px` | Symmetric contour Chamfer (px) |
| `silhouette.sectors.*.signedOffsetPx` | Result−target mean radius by angle; `+` = result outside |
| `interior.edgeIoU` | Edge IoU only inside eroded mask intersection |
| `worstRegions[]` | Top tiles by silhouette error (preferred) then interior ΔE |

`silhouetteChamferMean` is **informational only** (not a hard gate).

## Selftest

```bash
node tools/visual-diff/selftest.mjs
# or
npm run visual-diff:selftest
```

Synthetic cases: identical circles, circle vs larger circle, rounded-rect radius change (corner-local offset).
