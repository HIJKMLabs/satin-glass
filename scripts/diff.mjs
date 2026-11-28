// Usage: node scripts/diff.mjs [--result file.png] [--target file.jpg] [--out dir]   (or: npm run diff)
// Screenshots index.html at 736x920 (unless --result is given), compares with target/target.jpg and
// writes out/{result,target,diff}.png, out/layers/*.png, out/contact-sheet.png, out/summary.json, out/report.md.
// Pass/fail = ALL gates in SPEC.md ("thresholds" JSON block). Exit code 1 on fail.
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { analyze } from './lib/analyze.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const W = 736, H = 920;
const out = path.resolve(arg('out') || path.join(root, 'out'));
const layersDir = path.join(out, 'layers');
fs.rmSync(layersDir, { recursive: true, force: true });
fs.mkdirSync(layersDir, { recursive: true });

// ---- thresholds live in SPEC.md only ----
const spec = fs.readFileSync(path.join(root, 'SPEC.md'), 'utf8');
const m = spec.match(/<!-- thresholds:begin -->\s*```json\s*([\s\S]*?)```\s*<!-- thresholds:end -->/);
if (!m) throw new Error('SPEC.md: thresholds JSON block not found');
const cfg = JSON.parse(m[1]);

// ---- result image ----
let browser = null;
let resultPng;
if (arg('result')) resultPng = PNG.sync.read(fs.readFileSync(arg('result')));
else {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  resultPng = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: W, height: H } }));
  await page.close();
}
if (resultPng.width !== W || resultPng.height !== H) throw new Error(`result must be ${W}x${H}, got ${resultPng.width}x${resultPng.height}`);
fs.writeFileSync(path.join(out, 'result.png'), PNG.sync.write(resultPng));

const t = jpeg.decode(fs.readFileSync(arg('target') || path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
if (t.width !== W || t.height !== H) throw new Error(`target must be ${W}x${H}, got ${t.width}x${t.height}`);
const target = new PNG({ width: W, height: H });
Buffer.from(t.data).copy(target.data);
fs.writeFileSync(path.join(out, 'target.png'), PNG.sync.write(target));

// ---- gate 1: pixelmatch ----
const G = cfg.gates;
const diff = new PNG({ width: W, height: H });
const bad = pixelmatch(target.data, resultPng.data, diff.data, W, H, { threshold: G.pixelmatch.threshold, includeAA: true });
fs.writeFileSync(path.join(out, 'diff.png'), PNG.sync.write(diff));
const pmPct = (bad / (W * H)) * 100;

// ---- layered analysis ----
const { out: A, images } = analyze(target.data, resultPng.data, W, H, cfg);
const M = A.metrics;
const gates = [
  { id: 'pixelmatch', label: `pixelmatch th ${G.pixelmatch.threshold} 불일치 %`, value: pmPct, op: '<=', limit: G.pixelmatch.maxPercent },
  { id: 'ssim', label: 'SSIM(컬러)', value: M.ssim, op: '>=', limit: G.ssim.min },
  { id: 'deltaEMean', label: 'deltaE2000 평균', value: M.deltaEMean, op: '<=', limit: G.deltaE.meanMax },
  { id: 'deltaEP95', label: 'deltaE2000 p95', value: M.deltaEP95, op: '<=', limit: G.deltaE.p95Max },
  { id: 'bigDiff', label: `ΔRGB ${G.bigDiff.channelDelta} 초과 픽셀 %`, value: M.bigDiffPercent, op: '<=', limit: G.bigDiff.maxPercent },
  { id: 'edgeIoU', label: '에지 IoU', value: M.edgeIoU, op: '>=', limit: G.edgeIoU.min },
].map((g) => ({ ...g, pass: g.op === '<=' ? g.value <= g.limit : g.value >= g.limit })).map((g) => ({ ...g, value: +g.value.toFixed(4) }));
const pass = gates.every((g) => g.pass);

for (const [name, png] of Object.entries(images)) fs.writeFileSync(path.join(layersDir, `${name}.png`), PNG.sync.write(png));

const layers = A.layerDefs.map((l) => ({
  id: l.id, name: l.name, image: `layers/${l.key}.png`, legend: l.legend,
  score: l.score, severity: +l.severity.toFixed(3), pass: l.pass, hints: l.hints,
}));
const hints = [
  ...(pass ? [] : A.priorities),
  ...A.ranked.map((id) => layers.find((l) => l.id === id)).filter((l) => !l.pass).flatMap((l) => l.hints.map((h) => `[${l.name}] ${h}`)),
];
const round = (v) => (typeof v === 'number' ? +v.toFixed(3) : v);
const summary = {
  pass,
  diffPercent: +pmPct.toFixed(3), mismatched: bad, total: W * H, limit: G.pixelmatch.maxPercent, threshold: G.pixelmatch.threshold,
  gates,
  metrics: Object.fromEntries(Object.entries({ ...M, pixelmatchPercent: pmPct }).map(([k, v]) => [k, round(v)])),
  layers,
  priority: pass ? [] : A.ranked.filter((id) => !layers.find((l) => l.id === id).pass),
  priorities: pass ? [] : A.priorities,
  grid: {
    rows: cfg.params.grid.rows, cols: cfg.params.grid.cols, image: 'layers/6-grid.png', worst: A.worstCells,
    cells: A.cells.map((c) => ({ row: c.row, col: c.col, deltaE: round(c.deltaE), absDL: round(c.absDL), deltaAB: round(c.deltaAB), edgeMismatch: round(c.edgeMismatch), sharpRatio: round(c.sharpRatio), target: c.targetRgb, result: c.resultRgb, dominant: c.dominant })),
  },
  hints,
  contactSheet: 'contact-sheet.png', report: 'report.md', edgeParams: A.edgeParams,
};

// ---- report.md ----
const f = (v, d = 2) => (typeof v === 'number' ? v.toFixed(d) : String(v));
const L = [];
L.push(`# 새틴 글래스 diff 리포트 — ${pass ? '✅ PASS' : '❌ FAIL'}`, '');
L.push('## 게이트 (모두 만족해야 통과)', '', '| 게이트 | 값 | 기준 | 결과 |', '|---|---|---|---|');
for (const g of gates) L.push(`| ${g.label} | ${f(g.value, 3)} | ${g.op} ${g.limit} | ${g.pass ? 'PASS' : 'FAIL'} |`);
L.push('');
if (!pass) {
  L.push('## 고칠 순서 (가장 나쁜 층·구역부터)', '');
  A.priorities.forEach((p) => L.push(`- ${p}`));
  L.push('');
}
L.push('## 층별 결과', '', '| 층 | 기준 대비 | 판정 | 핵심 점수 |', '|---|---|---|---|');
const keyScore = {
  edges: (s) => `에지 IoU ${f(s.edgeIoU)}, 재현율 ${f(s.recall)}, 정밀도 ${f(s.precision)}`,
  brightness: (s) => `평균 abs ΔL ${f(s.meanAbsL)}, 하이라이트 IoU ${f(s.highlightIoU)}, 그림자 IoU ${f(s.shadowIoU)}`,
  hue: (s) => `평균 Δab ${f(s.meanDeltaAB)}, p95 ${f(s.p95DeltaAB)}`,
  sharpness: (s) => `라플라시안 분산비 ${f(s.lapVarRatio)}, 경계 기울기비 ${f(s.acutanceRatio)}`,
  coarse: (s) => `블러 ΔE ${f(s.blurDeltaEMean)}(p95 ${f(s.blurDeltaEP95)}), 팔레트 비율 TV ${f(s.paletteShareTV, 3)}, 팔레트 ΔE ${f(s.paletteMatchDE)}`,
};
layers.forEach((l, i) => L.push(`| ${i + 1}. ${l.name} | ${f(l.severity)}x | ${l.pass ? 'PASS' : 'FAIL'} | ${keyScore[l.id](l.score)} |`));
L.push('');
A.ranked.map((id) => layers.find((l) => l.id === id)).forEach((l) => {
  L.push(`### ${layers.indexOf(l) + 1}. ${l.name} 층 — ${l.pass ? 'PASS' : 'FAIL'} (기준 대비 ${f(l.severity)}x)`, '', `![${l.name}](${l.image})`, '', `범례: ${l.legend}`, '');
  l.hints.forEach((h) => L.push(`- ${h}`));
  L.push('');
});
L.push('## 10행 x 8열 구역 ΔE (숫자가 클수록 나빠요)', '', '![grid](layers/6-grid.png)', '', '| 행\\열 | ' + Array.from({ length: cfg.params.grid.cols }, (_, i) => i + 1).join(' | ') + ' |', '|---|' + '---|'.repeat(cfg.params.grid.cols));
for (let r = 1; r <= cfg.params.grid.rows; r++) {
  const row = A.cells.filter((c) => c.row === r).map((c) => (A.worstCells.some((w) => w.row === c.row && w.col === c.col) ? `**${f(c.deltaE, 1)}**` : f(c.deltaE, 1)));
  L.push(`| ${r} | ${row.join(' | ')} |`);
}
L.push('', '굵은 숫자 = 가장 나쁜 3개 구역. 자세한 값은 `summary.json`의 `grid.cells`.', '', '![contact sheet](contact-sheet.png)', '');
fs.writeFileSync(path.join(out, 'report.md'), L.join('\n'));

// ---- contact sheet (one page via the same Chromium) ----
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tile = (title, src, tag) => `<figure><div class="cap">${esc(title)}${tag ? ` <b class="${tag}">${tag.toUpperCase()}</b>` : ''}</div><img src="${src}"></figure>`;
const short = { edges: 'EDGES', brightness: 'BRIGHTNESS', hue: 'HUE', sharpness: 'SHARPNESS', coarse: 'COARSE' };
const scoreTxt = { edges: (s) => `IoU ${f(s.edgeIoU)}`, brightness: (s) => `dL ${f(s.meanAbsL)} hiIoU ${f(s.highlightIoU)}`, hue: (s) => `dab ${f(s.meanDeltaAB)}`, sharpness: (s) => `lap x${f(s.lapVarRatio)}`, coarse: (s) => `dE ${f(s.blurDeltaEMean)}` };
const ltile = (l, i) => tile(`${i + 1} ${short[l.id]} ${scoreTxt[l.id](l.score)}`, l.image, l.pass ? 'pass' : 'fail');
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#1b1917;color:#eee;font:14px/1.3 "DejaVu Sans",Arial,sans-serif;padding:12px;width:1384px}
h1{font-size:18px;margin:0 0 4px}.sub{color:#bbb;margin-bottom:10px;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(4,328px);gap:12px}figure{margin:0}.cap{height:20px;font-size:12px;white-space:nowrap}
img{width:328px;height:410px;display:block;border:1px solid #444}b{padding:0 4px;border-radius:3px;color:#111}.pass{background:#6fd07a}.fail{background:#ff6b5e}
</style><h1>satin-glass diff - <b class="${pass ? 'pass' : 'fail'}">${pass ? 'PASS' : 'FAIL'}</b></h1>
<div class="sub">${gates.map((g) => `${g.id} ${g.value} ${g.op} ${g.limit} ${g.pass ? 'ok' : 'NG'}`).join(' | ')}</div>
<div class="grid">${tile('target', 'target.png')}${tile('result', 'result.png')}${layers.slice(0, 2).map(ltile).join('')}
${layers.slice(2).map((l, i) => ltile(l, i + 2)).join('')}${tile('6 GRID dE per cell (cyan = worst 3)', 'layers/6-grid.png')}</div>`;
fs.writeFileSync(path.join(out, '_sheet.html'), html);
if (!browser) browser = await chromium.launch();
const sp = await browser.newPage({ viewport: { width: 1408, height: 900 }, deviceScaleFactor: 1 });
await sp.goto(pathToFileURL(path.join(out, '_sheet.html')).href);
await sp.waitForTimeout(200);
await sp.screenshot({ path: path.join(out, 'contact-sheet.png'), fullPage: true });
await browser.close();
fs.unlinkSync(path.join(out, '_sheet.html'));

fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`diff: ${pass ? 'PASS' : 'FAIL'} | ` + gates.map((g) => `${g.id} ${g.value}${g.pass ? '' : ' (NG, ' + g.op + ' ' + g.limit + ')'}`).join(' | '));
if (!pass) console.log(A.priorities.join('\n'));
process.exit(pass ? 0 : 1);
