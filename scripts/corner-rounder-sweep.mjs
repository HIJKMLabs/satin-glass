// Corner-only: bias ROUNDER / LARGER radius than target (earlier curve start).
// Keep text/color/blur from current style.css; only mutate radius + corner-shape.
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
const CROP = { x: CARD.x, y: CARD.y, w: 200, h: 200 };
const outDir = path.join(root, 'out');
const docsDir = path.join(root, 'docs/pr5');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });

const jpg = jpeg.decode(fs.readFileSync(path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
const target = new PNG({ width: W, height: H });
Buffer.from(jpg.data).copy(target.data);

const L = (d, x, y) => {
  const i = (y * W + x) * 4;
  return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
};

/** Strong-gradient edge Y at x (null if weak — dark TL). */
function edgeY(d, x, y0 = CARD.y - 10, y1 = CARD.y + 70) {
  let best = y0, bg = -1;
  for (let y = y0; y <= y1; y++) {
    const g = Math.abs(L(d, x, Math.min(H - 2, y + 1)) - L(d, x, Math.max(0, y - 1)));
    if (g > bg) { bg = g; best = y; }
  }
  return bg >= 6 ? { y: best, g: bg } : null;
}
function edgeX(d, y, x0 = CARD.x - 10, x1 = CARD.x + 70) {
  let best = x0, bg = -1;
  for (let x = x0; x <= x1; x++) {
    const g = Math.abs(L(d, Math.min(W - 2, x + 1), y) - L(d, Math.max(0, x - 1), y));
    if (g > bg) { bg = g; best = x; }
  }
  return bg >= 6 ? { x: best, g: bg } : null;
}

/** Outline samples in crop (strong-gradient only). */
function outlinePts(png) {
  const d = png.data;
  const pts = [];
  for (let x = CROP.x; x < CROP.x + CROP.w; x++) {
    const e = edgeY(d, x, CROP.y - 6, CROP.y + CROP.h - 2);
    if (e) pts.push([x - CROP.x, e.y - CROP.y]);
  }
  for (let y = CROP.y; y < CROP.y + CROP.h; y++) {
    const e = edgeX(d, y, CROP.x - 6, CROP.x + CROP.w - 2);
    if (e) pts.push([e.x - CROP.x, y - CROP.y]);
  }
  return pts;
}

function outlineMae(tPts, rPts) {
  if (!tPts.length || !rPts.length) return 999;
  let s = 0;
  for (const [tx, ty] of tPts) {
    let best = 1e9;
    for (const [rx, ry] of rPts) {
      const dd = (tx - rx) ** 2 + (ty - ry) ** 2;
      if (dd < best) best = dd;
    }
    s += Math.sqrt(best);
  }
  return +(s / tPts.length).toFixed(3);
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

function regionPm(a, b) {
  const A = cropPng(a, CROP.x, CROP.y, CROP.w, CROP.h);
  const B = cropPng(b, CROP.x, CROP.y, CROP.w, CROP.h);
  const bad = pixelmatch(A.data, B.data, null, CROP.w, CROP.h, { threshold: 0.05, includeAA: true });
  return +(bad / (CROP.w * CROP.h) * 100).toFixed(3);
}

function drawOverlay(tPts, rPts) {
  const out = new PNG({ width: CROP.w, height: CROP.h });
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = 18; out.data[i + 1] = 16; out.data[i + 2] = 14; out.data[i + 3] = 255;
  }
  const put = (x, y, rgb) => {
    const xi = Math.round(x), yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= CROP.w || yi >= CROP.h) return;
    const i = (yi * CROP.w + xi) * 4;
    out.data[i] = rgb[0]; out.data[i + 1] = rgb[1]; out.data[i + 2] = rgb[2]; out.data[i + 3] = 255;
  };
  for (const [x, y] of tPts) put(x, y, [0, 220, 255]);
  for (const [x, y] of rPts) put(x, y, [255, 50, 200]);
  return out;
}

// Rounder bias: larger R + rounder shapes (avoid high-n square)
const radii = [190, 195, 200, 205, 210, 215, 220, 225, 230, 240];
const shapes = [
  { id: 'round', css: 'round', roundness: 3 },
  { id: 'se1.5', css: 'superellipse(1.5)', n: 1.5, roundness: 2.5 },
  { id: 'se1.75', css: 'superellipse(1.75)', n: 1.75, roundness: 2.2 },
  { id: 'se2', css: 'superellipse(2)', n: 2, roundness: 2 },
  { id: 'squircle', css: 'squircle', roundness: 1.8 },
  { id: 'se2.25', css: 'superellipse(2.25)', n: 2.25, roundness: 1.5 },
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(200);

async function shotWith(R, shapeCss) {
  await page.evaluate(({ R, shapeCss }) => {
    document.documentElement.style.setProperty('--radius', `${R}px`);
    const el = document.querySelector('.satin-glass');
    el.style.removeProperty('border-radius');
    el.style.setProperty('corner-shape', shapeCss);
  }, { R, shapeCss });
  await page.waitForTimeout(50);
  return PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
}

const tPts = outlinePts(target);
const rows = [];
let best = null;
const total = radii.length * shapes.length;
let i = 0;

for (const R of radii) {
  for (const sh of shapes) {
    i++;
    const shot = await shotWith(R, sh.css);
    const cornerPm = regionPm(target, shot);
    const mae = outlineMae(tPts, outlinePts(shot));
    // Bias: among decent fits, prefer LARGER R and ROUNDER shape.
    // Primary: cornerPm + mae; subtract roundness/size bonus so rounder+larger wins ties.
    const score = cornerPm + mae * 2.5 - (R - 190) * 0.08 - sh.roundness * 0.6;
    const row = {
      R, shape: sh.id, shapeCss: sh.css, n: sh.n ?? null, roundness: sh.roundness,
      cornerPm, outlineMae: mae, score: +score.toFixed(3),
    };
    rows.push(row);
    if (!best || score < best.score) best = { ...row, shot };
    console.log(`[${i}/${total}] R=${R} ${sh.id} cPm=${cornerPm} mae=${mae} score=${score.toFixed(2)}`);
  }
}

rows.sort((a, b) => a.score - b.score);
console.log('\n=== TOP 12 (rounder-biased) ===');
for (const r of rows.slice(0, 12)) {
  console.log(`R=${r.R} ${r.shape} cPm=${r.cornerPm} mae=${r.outlineMae} score=${r.score}`);
}

// Baseline old 195/se2
const oldShot = await shotWith(195, 'superellipse(2)');
const oldRow = {
  R: 195, shape: 'se2',
  cornerPm: regionPm(target, oldShot),
  outlineMae: outlineMae(tPts, outlinePts(oldShot)),
};

const pick = best;
console.log('\nPICK', { R: pick.R, shape: pick.shape, cornerPm: pick.cornerPm, mae: pick.outlineMae, score: pick.score });
console.log('OLD195', oldRow);

// Apply pick to style.css (radius + shape only)
const cssPath = path.join(root, 'style.css');
let css = fs.readFileSync(cssPath, 'utf8');
css = css.replace(/--radius:\s*[^;]+;/, `--radius:${pick.R}px;`);
if (pick.n != null) {
  css = css.replace(/--squircle-n:\s*[^;]+;/, `--squircle-n:${pick.n};`);
}
let shapeDecl = 'corner-shape:superellipse(var(--squircle-n))';
if (pick.shape === 'round') shapeDecl = 'corner-shape:round';
else if (pick.shape === 'squircle') shapeDecl = 'corner-shape:squircle';
else if (pick.n != null) {
  css = css.replace(/--squircle-n:\s*[^;]+;/, `--squircle-n:${pick.n};`);
  shapeDecl = 'corner-shape:superellipse(var(--squircle-n))';
}
css = css.replace(/border-radius:[^;]+;corner-shape:[^;]+;/, `border-radius:var(--radius);${shapeDecl};`);
fs.writeFileSync(cssPath, css);

// Final clean reload
await page.goto(pathToFileURL(path.join(root, 'index.html')).href + '?r=' + Date.now());
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(280);
const finalShot = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
const finalPts = outlinePts(finalShot);
const oldPts = outlinePts(oldShot);

const diffFull = new PNG({ width: W, height: H });
const bad = pixelmatch(target.data, finalShot.data, diffFull.data, W, H, { threshold: 0.05, includeAA: true });
const spec = fs.readFileSync(path.join(root, 'SPEC.md'), 'utf8');
const m = spec.match(/<!-- thresholds:begin -->\s*```json\s*([\s\S]*?)```\s*<!-- thresholds:end -->/);
const cfg = JSON.parse(m[1]);
const { out: A } = analyze(target.data, finalShot.data, W, H, cfg);
const pm = +(bad / (W * H) * 100).toFixed(2);
const ssim = +A.metrics.ssim.toFixed(4);

const cornerTarget = cropPng(target, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerAfter = cropPng(finalShot, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerOld = cropPng(oldShot, CROP.x, CROP.y, CROP.w, CROP.h);
const cornerDiff = new PNG({ width: CROP.w, height: CROP.h });
pixelmatch(cornerTarget.data, cornerAfter.data, cornerDiff.data, CROP.w, CROP.h, { threshold: 0.05, includeAA: true });
const overlayPick = drawOverlay(tPts, finalPts);
const overlayOld = drawOverlay(tPts, oldPts);

for (const [name, png] of [
  ['result.png', finalShot],
  ['target.png', target],
  ['diff.png', diffFull],
  ['corner-target.png', cornerTarget],
  ['corner-after.png', cornerAfter],
  ['corner-old195.png', cornerOld],
  ['corner-diff.png', cornerDiff],
  ['corner-overlay-after.png', overlayPick],
  ['corner-overlay-pick.png', overlayPick],
  ['corner-overlay-old195.png', overlayOld],
]) {
  const buf = PNG.sync.write(png);
  fs.writeFileSync(path.join(outDir, name), buf);
  fs.writeFileSync(path.join(docsDir, name), buf);
}

const report = {
  bias: 'rounder/larger-than-target',
  old195: oldRow,
  pick: { R: pick.R, shape: pick.shape, shapeCss: pick.shapeCss, n: pick.n, cornerPm: pick.cornerPm, outlineMae: pick.outlineMae, score: pick.score },
  final: { pm, ssim, bytes: Buffer.byteLength(css, 'utf8'), cornerPm: regionPm(target, finalShot), outlineMae: outlineMae(tPts, finalPts) },
  sweepTop: rows.slice(0, 20),
  sweepAll: rows,
};
fs.writeFileSync(path.join(outDir, 'corner-rounder-sweep.json'), JSON.stringify(report, null, 2));
console.log('\nFINAL', report.final);
console.log('CSS bytes', report.final.bytes);

await browser.close();
