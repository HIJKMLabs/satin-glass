// Fit squircle (radius + superellipse n) and blur to target; emit crops + scores.
// Usage: node scripts/fit-shape-blur.mjs
import jpeg from 'jpeg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { analyze } from './lib/analyze.mjs';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = 736, H = 920;
const CARD = { x: 134, y: 168, w: 474, h: 586 };
const t = jpeg.decode(fs.readFileSync(path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'SPEC.md'), 'utf8').match(/<!-- thresholds:begin -->\s*```json\s*([\s\S]*?)```/)[1]);
const outDir = path.join(root, 'out');
const docsDir = path.join(root, 'docs', 'pr5');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });

function rgbAt(fx, fy, rad = 7) {
  const cx = Math.round(fx * CARD.w), cy = Math.round(fy * CARD.h);
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -rad; dy <= rad; dy += 2) {
    for (let dx = -rad; dx <= rad; dx += 2) {
      const x = CARD.x + cx + dx, y = CARD.y + cy + dy;
      if (x < CARD.x || y < CARD.y || x >= CARD.x + CARD.w || y >= CARD.y + CARD.h) continue;
      const s = (y * W + x) * 4;
      r += t.data[s]; g += t.data[s + 1]; b += t.data[s + 2]; n++;
    }
  }
  return n ? [r / n, g / n, b / n] : [95, 71, 62];
}
const hex = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

function makePts(cols, rows, gain = 1.28) {
  const pts = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const fx = (i + 0.5) / cols, fy = (j + 0.5) / rows;
      // blend with neighbors for smoother hue mixing
      const samples = [rgbAt(fx, fy, 8)];
      for (const [dx, dy] of [[-0.04, 0], [0.04, 0], [0, -0.035], [0, 0.035]]) {
        samples.push(rgbAt(Math.min(1, Math.max(0, fx + dx)), Math.min(1, Math.max(0, fy + dy)), 6));
      }
      const avg = [0, 1, 2].map((c) => samples.reduce((s, p) => s + p[c], 0) / samples.length);
      const rgb = avg.map((v) => Math.min(255, Math.max(0, 128 + (v - 128) * gain)));
      pts.push({ fx, fy, rgb, rx: (100 / cols) * 1.55, ry: (100 / rows) * 1.55, solid: 38, end: 100 });
    }
  }
  return pts;
}

function fieldCss(pts) {
  return pts.map((p) => {
    const c = hex(p.rgb);
    // two-stop soft falloff for smoother blends
    return `radial-gradient(ellipse ${p.rx.toFixed(1)}% ${p.ry.toFixed(1)}% at ${(p.fx * 100).toFixed(1)}% ${(p.fy * 100).toFixed(1)}%,${c} 0%,${c} ${p.solid}%,${c}88 ${Math.round(p.solid + (100 - p.solid) * 0.35)}%,transparent ${p.end}%)`;
  }).join(',');
}

function writeCss({
  pts, sharp = [], radius = 178, squircleN = 2.5, blurPx = 28, blurFactor = 0.55,
  tintStrength = 34, afterOp = 0.65, highlight = 0.12, grain = 0.08,
}) {
  const field = fieldCss(pts);
  const sharpCss = sharp.map((p) => {
    const c = hex(p.rgb);
    return `radial-gradient(ellipse ${p.rx}% ${p.ry}% at ${(p.fx * 100).toFixed(1)}% ${(p.fy * 100).toFixed(1)}%,${c}/${p.op ?? 0.85} 0%,transparent ${p.end}%)`;
  });
  const controls = [
    `radial-gradient(ellipse 80% 50% at 50% 100%,color-mix(in srgb,var(--tint-to) 12%,transparent),transparent 70%)`,
    `radial-gradient(ellipse 55% 70% at 0% 45%,color-mix(in srgb,var(--accent-warm) 10%,transparent),transparent 70%)`,
    `radial-gradient(ellipse 60% 45% at 90% 10%,color-mix(in srgb,var(--accent-cool) 9%,transparent),transparent 70%)`,
    `radial-gradient(ellipse 70% 50% at 30% 5%,color-mix(in srgb,var(--tint-from) 14%,transparent),transparent 70%)`,
  ];
  // mid-band elliptical mixes for warmer→cream transition
  const bridges = [
    `radial-gradient(ellipse 110% 55% at 40% 48%,color-mix(in srgb,#e89120 55%,var(--accent-warm)) 0%,transparent 70%)`,
    `radial-gradient(ellipse 100% 48% at 55% 58%,color-mix(in srgb,#f5c878 60%,var(--tint-to)) 0%,transparent 72%)`,
    `radial-gradient(ellipse 70% 60% at 85% 22%,color-mix(in srgb,#8aadb0 50%,var(--accent-cool)) 0%,transparent 68%)`,
  ];
  const mains = [...sharpCss, ...bridges, ...controls,
    `linear-gradient(var(--angle),var(--tint-from) 0%,color-mix(in srgb,var(--tint-from) 42%,var(--accent-mid)) 22%,var(--accent-mid) 40%,color-mix(in srgb,var(--tint-to) 55%,var(--accent-warm)) 64%,var(--tint-to) 100%)`];
  const tintLayer = `linear-gradient(var(--angle),color-mix(in srgb,var(--tint-from) ${tintStrength}%,transparent),color-mix(in srgb,var(--accent-mid) ${Math.round(tintStrength * 0.7)}%,transparent) 50%,color-mix(in srgb,var(--tint-to) ${tintStrength}%,transparent))`;

  return `@font-face{font-family:"Nunito";src:url("fonts/Nunito.ttf");font-weight:200 1000}
:root{--radius:${radius}px;--squircle-n:${squircleN};--tint-from:#0e0202;--tint-to:#fedeac;--accent-warm:#e98000;--accent-mid:#c45a0c;--accent-cool:#7c9da2;--angle:170deg;--blur:${blurPx}px;--highlight:rgba(255,244,228,${highlight});--grain:${grain};--card-w:474px;--card-h:586px;--card-x:134px;--card-y:168px;--bg:#5f473e;--text:#fff}
*,*::before,*::after{box-sizing:border-box}html,body{margin:0;width:736px;height:920px;overflow:hidden}
body{position:relative;font-family:"Nunito",system-ui,sans-serif;background:var(--bg)}
.satin-glass{position:absolute;left:var(--card-x);top:var(--card-y);width:var(--card-w);height:var(--card-h);border-radius:var(--radius);corner-shape:superellipse(var(--squircle-n));display:grid;place-items:center;isolation:isolate;overflow:hidden;box-shadow:0 10px 30px color-mix(in srgb,var(--tint-to) 12%,transparent),-8px 2px 24px color-mix(in srgb,var(--accent-warm) 8%,transparent);background:${mains.join(',')}}
@supports not (corner-shape:squircle){.satin-glass,.satin-glass::before,.satin-glass::after{corner-shape:initial}}
.satin-glass::before{content:"";position:absolute;inset:0;z-index:0;border-radius:inherit;corner-shape:inherit;background:${field};filter:blur(calc(var(--blur)*${blurFactor}));opacity:1;pointer-events:none;mix-blend-mode:normal}
.satin-glass::after{content:"";position:absolute;inset:0;border-radius:inherit;corner-shape:inherit;pointer-events:none;z-index:1;background:${tintLayer},linear-gradient(185deg,color-mix(in srgb,var(--highlight) 24%,transparent),transparent 16%),repeating-radial-gradient(circle at 22% 28%,color-mix(in srgb,white calc(var(--grain)*70%),transparent) 0 .45px,transparent .7px 2.2px);background-size:auto,auto,3px 3px;mix-blend-mode:hue;opacity:${afterOp};box-shadow:inset 0 1px 0 color-mix(in srgb,var(--highlight) 50%,white),inset 0 0 24px var(--highlight)}
.satin-glass h1{position:relative;z-index:2;margin:0 0 .04em;color:var(--text);font-size:88px;font-weight:600;letter-spacing:-.01em;line-height:1;text-shadow:0 2px 14px rgba(40,8,0,.18)}
`;
}

function crop(png, x, y, w, h) {
  const out = new PNG({ width: w, height: h });
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const si = ((y + j) * W + (x + i)) * 4;
      const di = (j * w + i) * 4;
      out.data[di] = png.data[si]; out.data[di + 1] = png.data[si + 1];
      out.data[di + 2] = png.data[si + 2]; out.data[di + 3] = png.data[si + 3];
    }
  }
  return out;
}

function regionPm(a, b, x, y, w, h, threshold = 0.05) {
  const A = crop(a, x, y, w, h), B = crop(b, x, y, w, h);
  const bad = pixelmatch(A.data, B.data, null, w, h, { threshold, includeAA: true });
  return { pct: (bad / (w * h)) * 100, bad, total: w * h };
}

function edgeSoftnessScore(shot) {
  // Compare luminance ramp along TL diagonal vs target (d=35..60)
  let e = 0, n = 0;
  for (let d = 30; d <= 70; d++) {
    const ti = ((CARD.y + d) * W + (CARD.x + d)) * 4;
    const si = ti;
    const tL = 0.2126 * t.data[ti] + 0.7152 * t.data[ti + 1] + 0.0722 * t.data[ti + 2];
    const sL = 0.2126 * shot.data[si] + 0.7152 * shot.data[si + 1] + 0.0722 * shot.data[si + 2];
    e += (tL - sL) ** 2; n++;
  }
  return e / n;
}

async function screenshot(browser) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href + '?t=' + Date.now());
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(90);
  const shot = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
  await page.close();
  return shot;
}

async function measure(css, browser) {
  if (css.length >= 20 * 1024) return { pm: 99, ssim: 0, bytes: css.length, oversize: true };
  fs.writeFileSync(path.join(root, 'style.css'), css);
  const shot = await screenshot(browser);
  const target = new PNG({ width: W, height: H });
  Buffer.from(t.data).copy(target.data);
  const bad = pixelmatch(target.data, shot.data, null, W, H, { threshold: 0.05, includeAA: true });
  const { out: A } = analyze(target.data, shot.data, W, H, cfg);
  const corner = regionPm(target, shot, CARD.x, CARD.y, 160, 160);
  const soft = edgeSoftnessScore(shot);
  return {
    pm: (bad / (W * H)) * 100,
    ssim: A.metrics.ssim,
    bytes: Buffer.byteLength(css, 'utf8'),
    cornerPm: corner.pct,
    soft,
    shot,
    target,
  };
}

function meanShot(shot, fx, fy, rad = 6) {
  const cx = CARD.x + Math.round(fx * CARD.w), cy = CARD.y + Math.round(fy * CARD.h);
  let r = 0, g = 0, b = 0, n = 0;
  for (let dy = -rad; dy <= rad; dy += 2) {
    for (let dx = -rad; dx <= rad; dx += 2) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4;
      r += shot.data[i]; g += shot.data[i + 1]; b += shot.data[i + 2]; n++;
    }
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}
const clone = (pts) => pts.map((p) => ({ ...p, rgb: [...p.rgb] }));

function saveCrops(target, shot, tag) {
  const cx = CARD.x, cy = CARD.y;
  const tCorner = crop(target, cx, cy, 160, 160);
  const sCorner = crop(shot, cx, cy, 160, 160);
  const dCorner = new PNG({ width: 160, height: 160 });
  pixelmatch(tCorner.data, sCorner.data, dCorner.data, 160, 160, { threshold: 0.05, includeAA: true });
  // blur/edge crop along TL: wider band covering soft edge
  const tEdge = crop(target, cx, cy, 200, 120);
  const sEdge = crop(shot, cx, cy, 200, 120);
  const dEdge = new PNG({ width: 200, height: 120 });
  pixelmatch(tEdge.data, sEdge.data, dEdge.data, 200, 120, { threshold: 0.05, includeAA: true });
  for (const [name, png] of [
    [`corner-target${tag}.png`, tCorner],
    [`corner-result${tag}.png`, sCorner],
    [`corner-diff${tag}.png`, dCorner],
    [`blur-edge-target${tag}.png`, tEdge],
    [`blur-edge-result${tag}.png`, sEdge],
    [`blur-edge-diff${tag}.png`, dEdge],
  ]) {
    const buf = PNG.sync.write(png);
    fs.writeFileSync(path.join(outDir, name), buf);
    fs.writeFileSync(path.join(docsDir, name), buf);
  }
}

const browser = await chromium.launch();
const report = { cornerSweep: [], blurSweep: [], joint: [], best: null };

// --- 1) Corner sweep (fixed field, vary R & n) ---
console.log('=== CORNER SWEEP ===');
let pts = makePts(11, 14, 1.28);
let baseBlur = 28, baseBf = 0.55;
for (const R of [150, 160, 170, 175, 178, 180, 185, 190]) {
  for (const n of [2, 2.2, 2.4, 2.5, 2.6, 2.8, 3, 3.5, 4]) {
    const css = writeCss({ pts, radius: R, squircleN: n, blurPx: baseBlur, blurFactor: baseBf, tintStrength: 0, afterOp: 0.5 });
    if (css.length >= 20480) continue;
    const m = await measure(css, browser);
    const row = { R, n, pm: +m.pm.toFixed(3), ssim: +m.ssim.toFixed(4), cornerPm: +m.cornerPm.toFixed(3), soft: +m.soft.toFixed(2) };
    report.cornerSweep.push(row);
    console.log(`R=${R} n=${n} pm=${row.pm} corner=${row.cornerPm} soft=${row.soft}`);
  }
}
report.cornerSweep.sort((a, b) => a.cornerPm - b.cornerPm || a.pm - b.pm);
const bestCorner = report.cornerSweep[0];
console.log('best corner', bestCorner);

// --- 2) Blur sweep at best corner ---
console.log('=== BLUR SWEEP ===');
for (const blurPx of [16, 20, 24, 28, 32, 36, 40]) {
  for (const bf of [0.35, 0.45, 0.55, 0.65, 0.75, 0.9]) {
    const css = writeCss({
      pts, radius: bestCorner.R, squircleN: bestCorner.n,
      blurPx, blurFactor: bf, tintStrength: 0, afterOp: 0.5,
    });
    if (css.length >= 20480) continue;
    const m = await measure(css, browser);
    const row = {
      blurPx, bf, effective: +(blurPx * bf).toFixed(1),
      pm: +m.pm.toFixed(3), ssim: +m.ssim.toFixed(4),
      cornerPm: +m.cornerPm.toFixed(3), soft: +m.soft.toFixed(2),
    };
    report.blurSweep.push(row);
    console.log(`blur=${blurPx}*${bf}=${row.effective} pm=${row.pm} soft=${row.soft} corner=${row.cornerPm}`);
  }
}
report.blurSweep.sort((a, b) => a.soft - b.soft || a.pm - b.pm);
const bestBlur = report.blurSweep[0];
console.log('best blur', bestBlur);

// --- 3) Joint climb: colors + residual + refine R/n/blur ---
console.log('=== JOINT CLIMB ===');
let state = {
  pts: clone(pts),
  sharp: [],
  radius: bestCorner.R,
  squircleN: bestCorner.n,
  blurPx: bestBlur.blurPx,
  blurFactor: bestBlur.bf,
  tintStrength: 0,
  afterOp: 0.5,
};
let css = writeCss(state);
fs.writeFileSync(path.join(root, 'style.css'), css);
let best = await measure(css, browser);
console.log(`joint seed pm=${best.pm.toFixed(3)} ssim=${best.ssim.toFixed(4)} corner=${best.cornerPm.toFixed(3)}`);

for (let round = 0; round < 24; round++) {
  const trialPts = clone(state.pts);
  const trialSharp = state.sharp.map((p) => ({ ...p, rgb: [...p.rgb] }));
  let trial = { ...state, pts: trialPts, sharp: trialSharp };
  const shot = best.shot;
  const g = 0.5 * (1 - round / 26);

  for (const p of trialPts) {
    const got = meanShot(shot, p.fx, p.fy, 6);
    const want = rgbAt(p.fx, p.fy, 6);
    // blend correction with neighbor average for smoother hues
    const nb = rgbAt(Math.min(1, p.fx + 0.03), p.fy, 5);
    const want2 = [0, 1, 2].map((i) => want[i] * 0.7 + nb[i] * 0.3);
    p.rgb = [0, 1, 2].map((i) => Math.min(255, Math.max(0, p.rgb[i] + (want2[i] - got[i]) * g)));
  }

  if (round % 2 === 1) {
    const cand = [];
    for (let j = 0; j < 10; j++) {
      for (let i = 0; i < 8; i++) {
        const fx = (i + 0.5) / 8, fy = (j + 0.5) / 10;
        const got = meanShot(shot, fx, fy, 6);
        const want = rgbAt(fx, fy, 6);
        const err = Math.abs(want[0] - got[0]) + Math.abs(want[1] - got[1]) + Math.abs(want[2] - got[2]);
        cand.push({ fx, fy, err, want, got });
      }
    }
    cand.sort((a, b) => b.err - a.err);
    for (const x of cand.slice(0, 8)) {
      if (x.err < 14) continue;
      trialSharp.push({
        fx: x.fx, fy: x.fy, rx: 32, ry: 28, end: 64, op: 0.82,
        rgb: [0, 1, 2].map((i) => Math.min(255, Math.max(0, x.want[i] + (x.want[i] - x.got[i]) * 0.85))),
      });
    }
    while (trialSharp.length > 16) trialSharp.shift();
  }

  // occasional shape/blur nudges
  if (round % 4 === 3) {
    trial.radius = Math.min(195, Math.max(155, trial.radius + (Math.random() < 0.5 ? -2 : 2)));
    trial.squircleN = Math.min(3.5, Math.max(2, +(trial.squircleN + (Math.random() - 0.5) * 0.15).toFixed(2)));
    trial.blurFactor = Math.min(0.85, Math.max(0.35, +(trial.blurFactor + (Math.random() - 0.5) * 0.08).toFixed(2)));
  }

  css = writeCss(trial);
  if (css.length >= 20000) continue;
  fs.writeFileSync(path.join(root, 'style.css'), css);
  const m = await measure(css, browser);
  // score: prioritize pm, then corner, then soft
  const score = m.pm + m.cornerPm * 0.15 + Math.sqrt(m.soft) * 0.02;
  const bestScore = best.pm + best.cornerPm * 0.15 + Math.sqrt(best.soft) * 0.02;
  const better = score < bestScore - 0.01;
  console.log(`r${round + 1} pm=${m.pm.toFixed(3)} corner=${m.cornerPm.toFixed(2)} soft=${m.soft.toFixed(1)} R=${trial.radius} n=${trial.squircleN} bf=${trial.blurFactor} ${better ? 'KEEP' : 'skip'}`);
  if (better) {
    best = m;
    state = trial;
    report.joint.push({
      round: round + 1, pm: +m.pm.toFixed(3), ssim: +m.ssim.toFixed(4),
      cornerPm: +m.cornerPm.toFixed(3), soft: +m.soft.toFixed(2),
      R: trial.radius, n: trial.squircleN, blurPx: trial.blurPx, bf: trial.blurFactor,
    });
  }
}

// Attach minimal hue tint for controls
console.log('=== CONTROLS TINT ===');
let winner = null;
for (const [ts, op] of [[28, 0.75], [32, 0.7], [34, 0.65], [36, 0.65], [30, 0.8], [38, 0.6]]) {
  const trial = { ...state, tintStrength: ts, afterOp: op };
  css = writeCss(trial);
  if (css.length >= 20480) continue;
  fs.writeFileSync(path.join(root, 'style.css'), css);
  const ctrl = spawnSync('node', [path.join(root, 'scripts/controls.mjs')], { encoding: 'utf8' });
  const m = await measure(css, browser);
  const pass = ctrl.status === 0;
  console.log(`tint ${ts}/${op} pm=${m.pm.toFixed(3)} controls=${pass ? 'PASS' : 'FAIL'}`);
  if (pass && (!winner || m.pm < winner.pm)) {
    winner = { ...m, ...trial, css, ts, op };
  }
}

if (!winner) {
  // fall back to field-only (controls may fail)
  css = writeCss(state);
  fs.writeFileSync(path.join(root, 'style.css'), css);
  winner = { ...(await measure(css, browser)), ...state, css, ts: 0, op: state.afterOp };
  console.log('WARNING: no controls-passing tint; keeping field-only');
} else {
  fs.writeFileSync(path.join(root, 'style.css'), winner.css);
}

const final = await measure(winner.css, browser);
saveCrops(final.target, final.shot, '');
// also save full result/diff
const diff = new PNG({ width: W, height: H });
pixelmatch(final.target.data, final.shot.data, diff.data, W, H, { threshold: 0.05, includeAA: true });
fs.writeFileSync(path.join(outDir, 'result.png'), PNG.sync.write(final.shot));
fs.writeFileSync(path.join(outDir, 'diff.png'), PNG.sync.write(diff));
fs.writeFileSync(path.join(outDir, 'target.png'), PNG.sync.write(final.target));
fs.writeFileSync(path.join(docsDir, 'result.png'), PNG.sync.write(final.shot));
fs.writeFileSync(path.join(docsDir, 'diff.png'), PNG.sync.write(diff));
fs.writeFileSync(path.join(docsDir, 'target.png'), PNG.sync.write(final.target));

// control shots
spawnSync('node', [path.join(root, 'scripts/controls.mjs')], { encoding: 'utf8' });
for (const [src, dst] of [
  ['out/controls/radius-40.png', 'docs/pr5/control-radius.png'],
  ['out/controls/tint-blue.png', 'docs/pr5/control-tint.png'],
]) {
  if (fs.existsSync(path.join(root, src))) fs.copyFileSync(path.join(root, src), path.join(root, dst));
}

report.best = {
  pm: +final.pm.toFixed(3),
  ssim: +final.ssim.toFixed(4),
  cornerPm: +final.cornerPm.toFixed(3),
  soft: +final.soft.toFixed(2),
  bytes: final.bytes,
  radius: winner.radius,
  squircleN: winner.squircleN,
  blurPx: winner.blurPx,
  blurFactor: winner.blurFactor,
  effectiveBlur: +(winner.blurPx * winner.blurFactor).toFixed(1),
  tintStrength: winner.ts,
  afterOp: winner.op,
};
report.cornerTop5 = report.cornerSweep.slice(0, 5);
report.blurTop5 = report.blurSweep.slice(0, 5);

fs.writeFileSync(path.join(outDir, 'fit-report.json'), JSON.stringify(report, null, 2));
console.log('FINAL', report.best);

await browser.close();

// budget check
spawnSync('node', [path.join(root, 'scripts/budget.mjs')], { stdio: 'inherit' });
spawnSync('node', [path.join(root, 'scripts/controls.mjs')], { stdio: 'inherit' });
