// Corner-only sweep: measure target curve-start (±0.5px from straight edge),
// sweep radius/shape, score curve-start error + corner-crop pixel% (not global).
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyze } from './lib/analyze.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = 736, H = 920;
const CARD = { x: 134, y: 168, w: 474, h: 586 };
const CROP = { x: CARD.x, y: CARD.y, w: 180, h: 180 };
const outDir = path.join(root, 'out');
const docsDir = path.join(root, 'docs/pr5');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });

const jpg = jpeg.decode(fs.readFileSync(path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
const target = new PNG({ width: W, height: H });
Buffer.from(jpg.data).copy(target.data);

const luma = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
const distBg = (d, i, bg) => {
  const dr = d[i] - bg[0], dg = d[i + 1] - bg[1], db = d[i + 2] - bg[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
};

// Page bg sample (outside card, TL of canvas)
function sampleBg(png) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 8; y < 40; y++) {
    for (let x = 8; x < 40; x++) {
      const i = (y * W + x) * 4;
      r += png.data[i]; g += png.data[i + 1]; b += png.data[i + 2]; n++;
    }
  }
  return [r / n, g / n, b / n];
}

/** Soft-edge → hard edge position: find mid-crossing of Δbg along a scan. */
function edgeYAtX(png, x, y0, y1, bg, thr) {
  // scan downward from outside toward interior; return subpixel where dist crosses thr
  let prev = distBg(png.data, (y0 * W + x) * 4, bg);
  for (let y = y0 + 1; y <= y1; y++) {
    const cur = distBg(png.data, (y * W + x) * 4, bg);
    if (prev < thr && cur >= thr) {
      const t = (thr - prev) / Math.max(1e-6, cur - prev);
      return y - 1 + t;
    }
    prev = cur;
  }
  // fallback: max gradient
  let bestY = y0, bestG = -1;
  for (let y = y0 + 1; y < y1; y++) {
    const a = distBg(png.data, ((y - 1) * W + x) * 4, bg);
    const b = distBg(png.data, ((y + 1) * W + x) * 4, bg);
    const g = Math.abs(b - a);
    if (g > bestG) { bestG = g; bestY = y; }
  }
  return bestY;
}

function edgeXAtY(png, y, x0, x1, bg, thr) {
  let prev = distBg(png.data, (y * W + x0) * 4, bg);
  for (let x = x0 + 1; x <= x1; x++) {
    const cur = distBg(png.data, (y * W + x) * 4, bg);
    if (prev < thr && cur >= thr) {
      const t = (thr - prev) / Math.max(1e-6, cur - prev);
      return x - 1 + t;
    }
    prev = cur;
  }
  let bestX = x0, bestG = -1;
  for (let x = x0 + 1; x < x1; x++) {
    const a = distBg(png.data, (y * W + (x - 1)) * 4, bg);
    const b = distBg(png.data, (y * W + (x + 1)) * 4, bg);
    const g = Math.abs(b - a);
    if (g > bestG) { bestG = g; bestX = x; }
  }
  return bestX;
}

/**
 * Measure curve-start on top edge (TL corner): walk from mid-top toward left.
 * Returns { topTanX, leftTanY, Rh, Rv } in absolute coords / relative to card TL.
 */
function measureCurveStart(png, bg) {
  // Auto threshold: mid of bg vs interior near card center-top
  const midTop = [
    CARD.x + Math.floor(CARD.w / 2),
    CARD.y + 40,
  ];
  const interior = distBg(png.data, (midTop[1] * W + midTop[0]) * 4, bg);
  const thr = Math.max(18, interior * 0.35);

  // Sample straight top edge far from corner (x in [cx+220 .. cx+320])
  const xs = [];
  const ys = [];
  for (let x = CARD.x + 220; x <= CARD.x + 320; x += 2) {
    const ey = edgeYAtX(png, x, CARD.y - 12, CARD.y + 80, bg, thr);
    xs.push(x); ys.push(ey);
  }
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;

  // Walk left from x=CARD.x+220 toward CARD.x; first where |edgeY - meanY| > 0.5
  let topTanX = CARD.x;
  for (let x = CARD.x + 220; x >= CARD.x; x--) {
    const ey = edgeYAtX(png, x, CARD.y - 12, CARD.y + 120, bg, thr);
    if (Math.abs(ey - meanY) > 0.5) {
      topTanX = x;
      // continue a bit to find first sustained deviation (avoid noise): require next 3 also
      let ok = true;
      for (let k = 1; k <= 3; k++) {
        const ey2 = edgeYAtX(png, x - k, CARD.y - 12, CARD.y + 120, bg, thr);
        if (Math.abs(ey2 - meanY) <= 0.5) { ok = false; break; }
      }
      if (ok) break;
    }
  }

  // Left edge straight reference
  const ysL = [];
  for (let y = CARD.y + 220; y <= CARD.y + 320; y += 2) {
    ysL.push(edgeXAtY(png, y, CARD.x - 12, CARD.x + 80, bg, thr));
  }
  const meanX = ysL.reduce((a, b) => a + b, 0) / ysL.length;

  let leftTanY = CARD.y;
  for (let y = CARD.y + 220; y >= CARD.y; y--) {
    const ex = edgeXAtY(png, y, CARD.x - 12, CARD.x + 120, bg, thr);
    if (Math.abs(ex - meanX) > 0.5) {
      leftTanY = y;
      let ok = true;
      for (let k = 1; k <= 3; k++) {
        const ex2 = edgeXAtY(png, y - k, CARD.x - 12, CARD.x + 120, bg, thr);
        if (Math.abs(ex2 - meanX) <= 0.5) { ok = false; break; }
      }
      if (ok) break;
    }
  }

  const Rh = Math.max(0, topTanX - meanX); // horizontal distance from left straight edge to top tangent
  const Rv = Math.max(0, leftTanY - meanY); // vertical distance from top straight edge to left tangent
  // More intuitive: distance from card's straight-edge end:
  // topTan relative to rightward start of curve from left exterior:
  // Rh ≈ topTanX - leftEdgeX, Rv ≈ leftTanY - topEdgeY
  return {
    thr: +thr.toFixed(2),
    topEdgeY: +meanY.toFixed(2),
    leftEdgeX: +meanX.toFixed(2),
    topTanX: +topTanX.toFixed(2),
    leftTanY: +leftTanY.toFixed(2),
    Rh: +(topTanX - meanX).toFixed(2),
    Rv: +(leftTanY - meanY).toFixed(2),
  };
}

/** Outline polyline in TL crop for overlay (edge points). */
function outlineInCrop(png, bg, thr, crop = CROP) {
  const pts = [];
  // top edge of crop → walk x, record edgeY
  for (let x = crop.x; x < crop.x + crop.w; x++) {
    const ey = edgeYAtX(png, x, crop.y - 4, crop.y + crop.h - 1, bg, thr);
    if (ey >= crop.y && ey < crop.y + crop.h) pts.push([x - crop.x, ey - crop.y]);
  }
  // left edge walk y
  for (let y = crop.y; y < crop.y + crop.h; y++) {
    const ex = edgeXAtY(png, y, crop.x - 4, crop.x + crop.w - 1, bg, thr);
    if (ex >= crop.x && ex < crop.x + crop.w) pts.push([ex - crop.x, y - crop.y]);
  }
  return pts;
}

function drawOverlay(tPts, rPts, w, h) {
  const out = new PNG({ width: w, height: h });
  // dark bg
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 20; out.data[i + 1] = 18; out.data[i + 2] = 16; out.data[i + 3] = 255;
  }
  const put = (x, y, rgb) => {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= w || yi >= h) return;
    const i = (yi * w + xi) * 4;
    out.data[i] = rgb[0]; out.data[i + 1] = rgb[1]; out.data[i + 2] = rgb[2]; out.data[i + 3] = 255;
  };
  for (const [x, y] of tPts) put(x, y, [0, 220, 255]); // cyan target
  for (const [x, y] of rPts) put(x, y, [255, 40, 200]); // magenta result
  return out;
}

function cropPng(png, x, y, w, h) {
  const out = new PNG({ width: w, height: h });
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const si = ((y + j) * W + (x + i)) * 4;
      const di = (j * w + i) * 4;
      out.data[di] = png.data[si];
      out.data[di + 1] = png.data[si + 1];
      out.data[di + 2] = png.data[si + 2];
      out.data[di + 3] = png.data[si + 3];
    }
  }
  return out;
}

function regionPm(a, b, x, y, w, h) {
  const A = cropPng(a, x, y, w, h), B = cropPng(b, x, y, w, h);
  const bad = pixelmatch(A.data, B.data, null, w, h, { threshold: 0.05, includeAA: true });
  return +(bad / (w * h) * 100).toFixed(3);
}

function outlineMae(tPts, rPts) {
  // For each target point, nearest result point distance; mean
  if (!tPts.length || !rPts.length) return 999;
  let s = 0;
  for (const [tx, ty] of tPts) {
    let best = 1e9;
    for (const [rx, ry] of rPts) {
      const d = Math.hypot(tx - rx, ty - ry);
      if (d < best) best = d;
    }
    s += best;
  }
  return +(s / tPts.length).toFixed(3);
}

const tBg = sampleBg(target);
const tCurve = measureCurveStart(target, tBg);
console.log('TARGET curve-start', tCurve);

const shapes = [
  { id: 'round', css: 'round' },
  { id: 'squircle', css: 'squircle' },
  ...[1.5, 1.75, 2, 2.25, 2.5, 2.75, 3].map((n) => ({ id: `se${n}`, css: `superellipse(${n})`, n })),
];

// Radius sweep: uniform + a few elliptical near measured Rh/Rv
const radii = [];
for (let r = 130; r <= 200; r += 5) radii.push({ Rh: r, Rv: r, label: `${r}` });
// elliptical around measured
for (const Rh of [140, 145, 150, 152, 155, 160, 165, 170]) {
  for (const Rv of [135, 140, 142, 145, 150, 155, 160]) {
    if (Rh === Rv && radii.some((x) => x.Rh === Rh && x.Rv === Rv)) continue;
    radii.push({ Rh, Rv, label: `${Rh}/${Rv}` });
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(200);

async function shotWith(Rh, Rv, shapeCss) {
  await page.evaluate(({ Rh, Rv, shapeCss }) => {
    const rootEl = document.documentElement;
    rootEl.style.setProperty('--radius', `${Rh}px`);
    const el = document.querySelector('.satin-glass');
    if (Rh === Rv) {
      el.style.removeProperty('border-radius');
    } else {
      el.style.setProperty('border-radius', `${Rh}px / ${Rv}px`);
    }
    el.style.setProperty('corner-shape', shapeCss);
  }, { Rh, Rv, shapeCss });
  await page.waitForTimeout(40);
  return PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
}

const rows = [];
let best = null;
const total = radii.length * shapes.length;
let i = 0;
for (const rad of radii) {
  for (const sh of shapes) {
    i++;
    const shot = await shotWith(rad.Rh, rad.Rv, sh.css);
    const bg = sampleBg(shot);
    const curve = measureCurveStart(shot, bg);
    const errTop = Math.abs(curve.topTanX - tCurve.topTanX);
    const errLeft = Math.abs(curve.leftTanY - tCurve.leftTanY);
    const errRh = Math.abs(curve.Rh - tCurve.Rh);
    const errRv = Math.abs(curve.Rv - tCurve.Rv);
    const curveErr = Math.max(errTop, errLeft);
    const cornerPm = regionPm(target, shot, CROP.x, CROP.y, CROP.w, CROP.h);
    const tPts = outlineInCrop(target, tBg, tCurve.thr);
    const rPts = outlineInCrop(shot, bg, curve.thr);
    const mae = outlineMae(tPts, rPts);
    const row = {
      Rh: rad.Rh, Rv: rad.Rv, shape: sh.id, shapeCss: sh.css, n: sh.n ?? null,
      topTanX: curve.topTanX, leftTanY: curve.leftTanY,
      mRh: curve.Rh, mRv: curve.Rv,
      errTop: +errTop.toFixed(2), errLeft: +errLeft.toFixed(2),
      errRh: +errRh.toFixed(2), errRv: +errRv.toFixed(2),
      curveErr: +curveErr.toFixed(2),
      cornerPm, outlineMae: mae,
      within2: curveErr <= 2,
    };
    rows.push(row);
    const score = (row.within2 ? 0 : 100) + curveErr * 10 + mae * 5 + cornerPm;
    if (!best || score < best.score) best = { ...row, score, shot };
    if (i % 25 === 0 || row.within2) {
      console.log(`[${i}/${total}] R=${rad.label} ${sh.id} curveErr=${row.curveErr} mae=${mae} cPm=${cornerPm}${row.within2 ? ' ✓' : ''}`);
    }
  }
}

rows.sort((a, b) => {
  // prefer within2, then curveErr, then outlineMae, then cornerPm
  if (a.within2 !== b.within2) return a.within2 ? -1 : 1;
  return a.curveErr - b.curveErr || a.outlineMae - b.outlineMae || a.cornerPm - b.cornerPm;
});

console.log('\n=== TOP 15 ===');
for (const r of rows.slice(0, 15)) {
  console.log(`R=${r.Rh}/${r.Rv} ${r.shape} curveErr=${r.curveErr} (top ${r.errTop}/left ${r.errLeft}) mae=${r.outlineMae} cPm=${r.cornerPm} within2=${r.within2}`);
}

// Baseline 195 / se2 for overlay compare
const oldShot = await shotWith(195, 195, 'superellipse(2)');
const oldBg = sampleBg(oldShot);
const oldCurve = measureCurveStart(oldShot, oldBg);
const oldPm = regionPm(target, oldShot, CROP.x, CROP.y, CROP.w, CROP.h);
const tPts = outlineInCrop(target, tBg, tCurve.thr);
const oldPts = outlineInCrop(oldShot, oldBg, oldCurve.thr);
const pick = best;
const pickPts = outlineInCrop(pick.shot, sampleBg(pick.shot), measureCurveStart(pick.shot, sampleBg(pick.shot)).thr);

const overlayOld = drawOverlay(tPts, oldPts, CROP.w, CROP.h);
const overlayPick = drawOverlay(tPts, pickPts, CROP.w, CROP.h);
const cornerTarget = cropPng(target, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerOld = cropPng(oldShot, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerPick = cropPng(pick.shot, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerDiff = new PNG({ width: CROP.w, height: CROP.h });
pixelmatch(cornerTarget.data, cornerPick.data, cornerDiff.data, CROP.w, CROP.h, { threshold: 0.05, includeAA: true });

for (const [name, png] of [
  ['corner-overlay-old195.png', overlayOld],
  ['corner-overlay-pick.png', overlayPick],
  ['corner-target.png', cornerTarget],
  ['corner-old195.png', cornerOld],
  ['corner-after.png', cornerPick],
  ['corner-diff.png', cornerDiff],
]) {
  const buf = PNG.sync.write(png);
  fs.writeFileSync(path.join(outDir, name), buf);
  fs.writeFileSync(path.join(docsDir, name), buf);
}

// Global metrics for pick — apply to style.css first then re-shot clean
const cssPath = path.join(root, 'style.css');
let css = fs.readFileSync(cssPath, 'utf8');
const pickN = pick.n != null ? pick.n : (String(pick.shape).startsWith('se') ? Number(String(pick.shape).slice(2)) : 2);
const pickRadiusCss = pick.Rh === pick.Rv
  ? 'border-radius:var(--radius)'
  : `border-radius:${pick.Rh}px / ${pick.Rv}px`;
let pickShapeCss = 'corner-shape:superellipse(var(--squircle-n))';
if (pick.shape === 'round') pickShapeCss = 'corner-shape:round';
else if (pick.shape === 'squircle') pickShapeCss = 'corner-shape:squircle';
css = css.replace(/--radius:\s*[^;]+;/, `--radius:${pick.Rh}px;`);
css = css.replace(/--squircle-n:\s*[^;]+;/, `--squircle-n:${pickN};`);
css = css.replace(
  /border-radius:[^;]+;corner-shape:[^;]+;/,
  `${pickRadiusCss};${pickShapeCss};`
);
fs.writeFileSync(cssPath, css);

// Clean reload for final global
await page.goto(pathToFileURL(path.join(root, 'index.html')).href + '?final=' + Date.now());
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(250);
const finalShot = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
const finalCurve = measureCurveStart(finalShot, sampleBg(finalShot));
const bad = pixelmatch(target.data, finalShot.data, null, W, H, { threshold: 0.05, includeAA: true });
const spec = fs.readFileSync(path.join(root, 'SPEC.md'), 'utf8');
const m = spec.match(/<!-- thresholds:begin -->\s*```json\s*([\s\S]*?)```\s*<!-- thresholds:end -->/);
const cfg = JSON.parse(m[1]);
const { out: A } = analyze(target.data, finalShot.data, W, H, cfg);
const pm = +(bad / (W * H) * 100).toFixed(2);
const ssim = +A.metrics.ssim.toFixed(4);

const diffFull = new PNG({ width: W, height: H });
pixelmatch(target.data, finalShot.data, diffFull.data, W, H, { threshold: 0.05, includeAA: true });
for (const [name, png] of [
  ['result.png', finalShot],
  ['target.png', target],
  ['diff.png', diffFull],
  ['corner-overlay-after.png', drawOverlay(tPts, outlineInCrop(finalShot, sampleBg(finalShot), finalCurve.thr), CROP.w, CROP.h)],
]) {
  const buf = PNG.sync.write(png);
  fs.writeFileSync(path.join(outDir, name), buf);
  fs.writeFileSync(path.join(docsDir, name), buf);
}

const report = {
  target: tCurve,
  old195: {
    Rh: 195, Rv: 195, shape: 'superellipse(2)',
    curve: oldCurve,
    errTop: +Math.abs(oldCurve.topTanX - tCurve.topTanX).toFixed(2),
    errLeft: +Math.abs(oldCurve.leftTanY - tCurve.leftTanY).toFixed(2),
    curveErr: +Math.max(Math.abs(oldCurve.topTanX - tCurve.topTanX), Math.abs(oldCurve.leftTanY - tCurve.leftTanY)).toFixed(2),
    cornerPm: oldPm,
  },
  pick: {
    Rh: pick.Rh, Rv: pick.Rv, shape: pick.shape, shapeCss: pick.shapeCss,
    curve: { topTanX: pick.topTanX, leftTanY: pick.leftTanY, Rh: pick.mRh, Rv: pick.mRv },
    errTop: pick.errTop, errLeft: pick.errLeft, curveErr: pick.curveErr,
    outlineMae: pick.outlineMae, cornerPm: pick.cornerPm, within2: pick.within2,
  },
  final: { pm, ssim, curve: finalCurve, bytes: Buffer.byteLength(css, 'utf8') },
  sweepTop: rows.slice(0, 40),
  sweepAll: rows,
};
fs.writeFileSync(path.join(outDir, 'corner-sweep.json'), JSON.stringify(report, null, 2));
console.log('\nPICK', report.pick);
console.log('OLD195', report.old195);
console.log('FINAL', report.final);
await browser.close();
