/**
 * Selftests for silhouette metrics (synthetic shapes).
 *   node tools/visual-diff/selftest.mjs
 *
 * Cases:
 *  1) identical circles → Chamfer ~0, IoU ~1
 *  2) circle vs slightly larger circle → Chamfer ≈ Δr, sectors mostly result-outside
 *  3) rounded-rects with different radius → nonzero contour offset concentrated at corners
 */
import { createRgba } from './lib/image.mjs';
import { foregroundMask } from './lib/mask.mjs';
import { silhouetteMetrics, extractContour } from './lib/silhouette.mjs';
import { compareVisual } from './index.mjs';
import { maskCentroid } from './lib/mask.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePng } from './lib/render.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(root, '../../out/visual-diff-selftest');
fs.mkdirSync(tmp, { recursive: true });

function fillCircle(img, cx, cy, r, rgb) {
  const { width: w, height: h, data } = img;
  const r2 = r * r;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
    if (dx * dx + dy * dy <= r2) {
      const i = (y * w + x) * 4;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
    }
  }
}

function fillRoundedRect(img, x0, y0, ww, hh, rad, rgb) {
  const { width: w, height: h, data } = img;
  const x1 = x0 + ww - 1, y1 = y0 + hh - 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    let inside = true;
    // corner checks
    const corners = [
      [x0 + rad, y0 + rad, x < x0 + rad && y < y0 + rad],
      [x1 - rad, y0 + rad, x > x1 - rad && y < y0 + rad],
      [x0 + rad, y1 - rad, x < x0 + rad && y > y1 - rad],
      [x1 - rad, y1 - rad, x > x1 - rad && y > y1 - rad],
    ];
    for (const [cx, cy, inCorner] of corners) {
      if (!inCorner) continue;
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy > rad * rad) inside = false;
    }
    if (!inside) continue;
    const i = (y * w + x) * 4;
    data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const W = 256, H = 256;
const BG = [40, 40, 40], FG = [220, 120, 40];

check('identical circles → Chamfer≈0 IoU≈1', () => {
  const a = createRgba(W, H, [...BG, 255]);
  const b = createRgba(W, H, [...BG, 255]);
  fillCircle(a, 128, 128, 60, FG);
  fillCircle(b, 128, 128, 60, FG);
  const report = compareVisual(a, b, { outDir: path.join(tmp, 'same-circle'), writeImages: true });
  assert(report.silhouette.iou >= 0.98, `IoU ${report.silhouette.iou}`);
  assert(report.silhouette.chamferMeanPx <= 0.75, `Chamfer mean ${report.silhouette.chamferMeanPx}`);
});

check('larger circle → Chamfer≈Δr, result-outside', () => {
  const a = createRgba(W, H, [...BG, 255]);
  const b = createRgba(W, H, [...BG, 255]);
  fillCircle(a, 128, 128, 50, FG);
  fillCircle(b, 128, 128, 58, FG); // +8px
  const mA = foregroundMask(a.data, W, H);
  const mB = foregroundMask(b.data, W, H);
  const c = maskCentroid(mA.mask, W, H);
  const sil = silhouetteMetrics(mA.mask, mB.mask, W, H, c);
  assert(sil.silhouetteIoU < 0.95, `IoU should drop, got ${sil.silhouetteIoU}`);
  assert(sil.chamferMeanPx >= 4 && sil.chamferMeanPx <= 12, `Chamfer mean expected ~8, got ${sil.chamferMeanPx}`);
  const outs = Object.values(sil.sectors).filter((s) => s.direction === 'result-outside').length;
  assert(outs >= 4, `expected most sectors result-outside, got ${outs}`);
  writePng(path.join(tmp, 'larger-circle-target.png'), a);
  writePng(path.join(tmp, 'larger-circle-result.png'), b);
});

check('rounded-rect radius change → corner-local offset', () => {
  const a = createRgba(W, H, [...BG, 255]);
  const b = createRgba(W, H, [...BG, 255]);
  // same outer box; different corner radius
  fillRoundedRect(a, 48, 48, 160, 160, 20, FG);
  fillRoundedRect(b, 48, 48, 160, 160, 48, FG);
  const mA = foregroundMask(a.data, W, H);
  const mB = foregroundMask(b.data, W, H);
  const c = maskCentroid(mA.mask, W, H);
  const sil = silhouetteMetrics(mA.mask, mB.mask, W, H, c);
  assert(sil.chamferMeanPx > 1.0, `expected nonzero Chamfer, got ${sil.chamferMeanPx}`);

  // Cardinal mid-sides should be more aligned than diagonals (corners).
  const card = ['top', 'right', 'bottom', 'left'].map((k) => Math.abs(sil.sectors[k].signedOffsetPx ?? 0));
  const diag = ['top-right', 'bottom-right', 'bottom-left', 'top-left'].map((k) => Math.abs(sil.sectors[k].signedOffsetPx ?? 0));
  const cardMean = card.reduce((s, v) => s + v, 0) / card.length;
  const diagMean = diag.reduce((s, v) => s + v, 0) / diag.length;
  assert(diagMean > cardMean * 1.15 || diagMean - cardMean > 1.0,
    `corners should dominate: card=${cardMean.toFixed(2)} diag=${diagMean.toFixed(2)} sectors=${JSON.stringify(
      Object.fromEntries(Object.entries(sil.sectors).map(([k, v]) => [k, v.signedOffsetPx])),
    )}`);
  // Also verify contour points exist near corners more mismatched via compareVisual worst regions
  const report = compareVisual(a, b, { outDir: path.join(tmp, 'rrect'), writeImages: true, tile: 64, topK: 4 });
  assert(report.worstRegions.length >= 1, 'expected worst regions');
  assert(report.worstRegions.some((r) => r.kind === 'silhouette'), 'expected silhouette worst region');
});

check('extractContour nonempty for filled shape', () => {
  const a = createRgba(64, 64, [...BG, 255]);
  fillCircle(a, 32, 32, 18, FG);
  const m = foregroundMask(a.data, 64, 64);
  const pts = extractContour(m.mask, 64, 64);
  assert(pts.length > 20, `contour len ${pts.length}`);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
