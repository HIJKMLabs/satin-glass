// Assert CSS custom properties actually change the render (corners / tint).
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'out', 'controls');
const W = 736, H = 920;
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(200);

async function shot(name, vars = null) {
  await page.evaluate((v) => {
    const el = document.querySelector('.satin-glass');
    if (!el) throw new Error('missing .satin-glass');
    el.removeAttribute('style');
    if (v) for (const [k, val] of Object.entries(v)) el.style.setProperty(k, val);
  }, vars);
  await page.waitForTimeout(80);
  const buf = await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } });
  const png = PNG.sync.read(buf);
  fs.writeFileSync(path.join(out, `${name}.png`), PNG.sync.write(png));
  return png;
}

function regionDiff(a, b, x0, y0, x1, y1, threshold = 0.05) {
  const w = x1 - x0, h = y1 - y0;
  const A = Buffer.alloc(w * h * 4);
  const B = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y0 + y) * W + (x0 + x)) * 4;
      const di = (y * w + x) * 4;
      A[di] = a.data[si]; A[di + 1] = a.data[si + 1]; A[di + 2] = a.data[si + 2]; A[di + 3] = a.data[si + 3];
      B[di] = b.data[si]; B[di + 1] = b.data[si + 1]; B[di + 2] = b.data[si + 2]; B[di + 3] = b.data[si + 3];
    }
  }
  const bad = pixelmatch(A, B, null, w, h, { threshold, includeAA: true });
  return { bad, total: w * h, pct: (bad / (w * h)) * 100 };
}

function meanRgb(png, x0, y0, x1, y1) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      r += png.data[i]; g += png.data[i + 1]; b += png.data[i + 2]; n++;
    }
  }
  return [r / n, g / n, b / n];
}

const card = await page.evaluate(() => {
  const el = document.querySelector('.satin-glass');
  if (!el) throw new Error('missing .satin-glass');
  const cs = getComputedStyle(el);
  return { x: parseFloat(cs.left) || 134, y: parseFloat(cs.top) || 168 };
});

const base = await shot('baseline');
const radius = await shot('radius-40', { '--radius': '40px' });
const tint = await shot('tint-blue', {
  '--tint-from': '#001833',
  '--tint-to': '#9ad0ff',
  '--accent-warm': '#2266aa',
  '--accent-mid': '#4488cc',
  '--accent-cool': '#66ccee',
});

await browser.close();

// Corner band near top-left of card: large radius fills this; 40px radius leaves more bg.
const corner = regionDiff(base, radius, card.x, card.y, card.x + 100, card.y + 100);
// Tint change: center of card should shift color substantially.
const c0 = meanRgb(base, 320, 420, 420, 520);
const c1 = meanRgb(tint, 320, 420, 420, 520);
const tintDelta = Math.abs(c0[0] - c1[0]) + Math.abs(c0[1] - c1[1]) + Math.abs(c0[2] - c1[2]);

const checks = [
  { id: 'radius-corner', pass: corner.pct >= 8, detail: `corner mismatch ${corner.pct.toFixed(2)}% (need >= 8%)` },
  { id: 'tint-center', pass: tintDelta >= 40, detail: `mean RGB L1 ${tintDelta.toFixed(1)} (need >= 40)` },
];

const summary = { pass: checks.every((c) => c.pass), checks, corner, tintDelta: +tintDelta.toFixed(2), colors: { base: c0.map((v) => +v.toFixed(1)), tint: c1.map((v) => +v.toFixed(1)) } };
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));

for (const c of checks) console.log(`controls ${c.id}: ${c.pass ? 'PASS' : 'FAIL'} — ${c.detail}`);
console.log(`controls: ${summary.pass ? 'PASS' : 'FAIL'}`);
process.exit(summary.pass ? 0 : 1);
