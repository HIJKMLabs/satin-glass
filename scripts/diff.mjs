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
import { compareVisual } from '../tools/visual-diff/index.mjs';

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
const I = cfg.informational || {};
const diff = new PNG({ width: W, height: H });
const bad = pixelmatch(target.data, resultPng.data, diff.data, W, H, { threshold: G.pixelmatch.threshold, includeAA: true });
fs.writeFileSync(path.join(out, 'diff.png'), PNG.sync.write(diff));
const pmPct = (bad / (W * H)) * 100;

// ---- layered analysis ----
const { out: A, images } = analyze(target.data, resultPng.data, W, H, cfg);
const M = A.metrics;
const mark = (g, hard) => {
  const ok = g.op === '<=' ? g.value <= g.limit : g.value >= g.limit;
  return { ...g, hard, pass: ok, value: +g.value.toFixed(4) };
};
const gates = [
  mark({ id: 'pixelmatch', label: `pixelmatch th ${G.pixelmatch.threshold} 불일치 %`, value: pmPct, op: '<=', limit: G.pixelmatch.maxPercent }, true),
  mark({ id: 'ssim', label: 'SSIM(컬러)', value: M.ssim, op: '>=', limit: G.ssim.min }, true),
];
// ---- silhouette / interior / worst-region verifier (informational; reusable tool) ----
const vdDir = path.join(out, 'visual-diff');
const visual = compareVisual(
  { width: W, height: H, data: target.data },
  { width: W, height: H, data: resultPng.data },
  { outDir: vdDir, writeImages: true, topK: 4, tile: 96 },
);
// Also publish machine-readable report at out/report.json (Task A contract)
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(visual, null, 2));

const info = (I.deltaE && I.bigDiff && I.edgeIoU) ? [
  mark({ id: 'deltaEMean', label: 'deltaE2000 평균', value: M.deltaEMean, op: '<=', limit: I.deltaE.meanMax }, false),
  mark({ id: 'deltaEP95', label: 'deltaE2000 p95', value: M.deltaEP95, op: '<=', limit: I.deltaE.p95Max }, false),
  mark({ id: 'bigDiff', label: `ΔRGB ${I.bigDiff.channelDelta} 초과 픽셀 %`, value: M.bigDiffPercent, op: '<=', limit: I.bigDiff.maxPercent }, false),
  mark({ id: 'edgeIoU', label: '에지 IoU', value: M.edgeIoU, op: '>=', limit: I.edgeIoU.min }, false),
] : [];
// New informational metric (not a gate): silhouette Chamfer mean
info.push(mark({
  id: 'silhouetteChamferMean',
  label: '실루엣 Chamfer 평균(px)',
  value: visual.silhouette.chamferMeanPx,
  op: '<=',
  limit: (I.silhouetteChamferMean && I.silhouetteChamferMean.maxPx) || 999,
}, false));
info.push({
  id: 'silhouetteIoU',
  label: '실루엣 IoU',
  hard: false,
  pass: true,
  value: visual.silhouette.iou,
  op: '>=',
  limit: null,
});
info.push({
  id: 'interiorEdgeIoU',
  label: '내부 에지 IoU',
  hard: false,
  pass: true,
  value: visual.interior.edgeIoU,
  op: '>=',
  limit: null,
});
const allReported = [...gates, ...info];
const pass = gates.every((g) => g.pass);

for (const [name, png] of Object.entries(images)) fs.writeFileSync(path.join(layersDir, `${name}.png`), PNG.sync.write(png));

const layers = A.layerDefs.map((l) => ({
  id: l.id, name: l.name, image: `layers/${l.key}.png`,
  score: l.score, severity: +l.severity.toFixed(3), pass: l.pass,
}));
const round = (v) => (typeof v === 'number' ? +v.toFixed(3) : v);
const summary = {
  pass,
  diffPercent: +pmPct.toFixed(3), mismatched: bad, total: W * H, limit: G.pixelmatch.maxPercent, threshold: G.pixelmatch.threshold,
  gates: allReported,
  hardGates: gates,
  informational: info,
  metrics: Object.fromEntries(Object.entries({
    ...M,
    pixelmatchPercent: pmPct,
    silhouetteIoU: visual.silhouette.iou,
    silhouetteChamferMean: visual.silhouette.chamferMeanPx,
    silhouetteChamferP95: visual.silhouette.chamferP95Px,
    interiorEdgeIoU: visual.interior.edgeIoU,
  }).map(([k, v]) => [k, round(v)])),
  silhouette: visual.silhouette,
  interior: visual.interior,
  worstRegions: visual.worstRegions,
  visualDiff: 'visual-diff/',
  reportJson: 'report.json',
  layers,
  grid: {
    rows: cfg.params.grid.rows, cols: cfg.params.grid.cols, image: 'layers/6-grid.png', worst: A.worstCells,
    cells: A.cells.map((c) => ({ row: c.row, col: c.col, deltaE: round(c.deltaE), absDL: round(c.absDL), deltaAB: round(c.deltaAB), edgeMismatch: round(c.edgeMismatch), sharpRatio: round(c.sharpRatio), target: c.targetRgb, result: c.resultRgb, dominant: c.dominant })),
  },
  contactSheet: 'contact-sheet.png', report: 'report.md', edgeParams: A.edgeParams,
};

// ---- report.md ----
const f = (v, d = 2) => (typeof v === 'number' ? v.toFixed(d) : String(v));
const L = [];
L.push(`# 새틴 글래스 diff 리포트 — ${pass ? '✅ PASS' : '❌ FAIL'}`, '');
L.push('## 하드 게이트 (모두 만족해야 통과)', '', '| 게이트 | 값 | 기준 | 결과 |', '|---|---|---|---|');
for (const g of gates) L.push(`| ${g.label} | ${f(g.value, 3)} | ${g.op} ${g.limit} | ${g.pass ? 'PASS' : 'FAIL'} |`);
L.push('');
if (info.length) {
  L.push('## Informational (통과 여부 비영향)', '', '| 메트릭 | 값 | 참고 기준 | 참고 |', '|---|---|---|---|');
  for (const g of info) L.push(`| ${g.label} | ${f(g.value, 3)} | ${g.op} ${g.limit} | ${g.pass ? 'ok' : 'off'} |`);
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
layers.forEach((l, i) => {
  L.push(`### ${i + 1}. ${l.name} — ${l.pass ? 'PASS' : 'FAIL'} (${f(l.severity)}x)`, '', `![${l.name}](${l.image})`, '');
});
L.push('## 10행 x 8열 구역 ΔE', '', '![grid](layers/6-grid.png)', '', '| 행\\열 | ' + Array.from({ length: cfg.params.grid.cols }, (_, i) => i + 1).join(' | ') + ' |', '|---|' + '---|'.repeat(cfg.params.grid.cols));
for (let r = 1; r <= cfg.params.grid.rows; r++) {
  const row = A.cells.filter((c) => c.row === r).map((c) => (A.worstCells.some((w) => w.row === c.row && w.col === c.col) ? `**${f(c.deltaE, 1)}**` : f(c.deltaE, 1)));
  L.push(`| ${r} | ${row.join(' | ')} |`);
}
L.push('', '## Silhouette / interior (informational)', '', `| silhouette IoU | ${f(visual.silhouette.iou, 3)} |`, `| Chamfer mean px | ${f(visual.silhouette.chamferMeanPx, 2)} |`, `| Chamfer p95 px | ${f(visual.silhouette.chamferP95Px, 2)} |`, `| interior edge IoU | ${f(visual.interior.edgeIoU, 3)} |`, '');
L.push('| sector | signed offset px | direction |', '|---|---:|---|');
for (const [k, v] of Object.entries(visual.silhouette.sectors)) {
  L.push(`| ${k} | ${v.signedOffsetPx ?? '—'} | ${v.direction ?? '—'} |`);
}
L.push('', '## Worst regions', '');
for (const r of visual.worstRegions) {
  L.push(`- **#${r.id} ${r.kind}** score ${r.score} bbox (${r.bbox.x},${r.bbox.y}) — ${r.label}`);
  L.push(`  ![worst ${r.id}](visual-diff/${r.image})`, '');
}
L.push('', '![contact sheet](contact-sheet.png)', '');
fs.writeFileSync(path.join(out, 'report.md'), L.join('\n'));

// ---- contact sheet (one page via the same Chromium) ----
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tile = (title, src, tag, tall) => `<figure class="${tall ? 'tall' : ''}"><div class="cap">${esc(title)}${tag ? ` <b class="${tag}">${tag.toUpperCase()}</b>` : ''}</div><img src="${src}"></figure>`;
const short = { edges: 'EDGES', brightness: 'BRIGHTNESS', hue: 'HUE', sharpness: 'SHARPNESS', coarse: 'COARSE' };
const scoreTxt = { edges: (s) => `IoU ${f(s.edgeIoU)}`, brightness: (s) => `dL ${f(s.meanAbsL)} hiIoU ${f(s.highlightIoU)}`, hue: (s) => `dab ${f(s.meanDeltaAB)}`, sharpness: (s) => `lap x${f(s.lapVarRatio)}`, coarse: (s) => `dE ${f(s.blurDeltaEMean)}` };
const ltile = (l, i) => tile(`${i + 1} ${short[l.id]} ${scoreTxt[l.id](l.score)}`, l.image, l.pass ? 'pass' : 'fail');
const worstTiles = visual.worstRegions.map((r) =>
  tile(r.label, `visual-diff/${r.image}`, r.kind === 'silhouette' ? 'fail' : null, true)).join('');
const sectorLine = Object.entries(visual.silhouette.sectors)
  .map(([k, v]) => `${k}:${v.signedOffsetPx == null ? '—' : ((v.signedOffsetPx > 0 ? '+' : '') + v.signedOffsetPx)}`)
  .join(' ');
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#1b1917;color:#eee;font:14px/1.3 "DejaVu Sans",Arial,sans-serif;padding:12px;width:1384px}
h1{font-size:18px;margin:0 0 4px}.sub{color:#bbb;margin-bottom:10px;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(4,328px);gap:12px}figure{margin:0}.cap{height:36px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
img{width:328px;height:410px;display:block;border:1px solid #444;object-fit:contain;background:#111}
figure.tall img{height:220px}
b{padding:0 4px;border-radius:3px;color:#111}.pass{background:#6fd07a}.fail{background:#ff6b5e}
h2{font-size:14px;margin:16px 0 8px;color:#ccc}
</style><h1>satin-glass diff - <b class="${pass ? 'pass' : 'fail'}">${pass ? 'PASS' : 'FAIL'}</b></h1>
<div class="sub">${allReported.map((g) => `${g.hard === false ? '~' : ''}${g.id} ${g.value}${g.limit != null ? ` ${g.op} ${g.limit}` : ''} ${g.pass ? 'ok' : 'NG'}`).join(' | ')}</div>
<div class="sub">silhouette IoU ${f(visual.silhouette.iou, 3)} | Chamfer mean ${f(visual.silhouette.chamferMeanPx, 2)}px p95 ${f(visual.silhouette.chamferP95Px, 2)} | interior edge IoU ${f(visual.interior.edgeIoU, 3)}</div>
<div class="sub">sectors ${esc(sectorLine)}</div>
<div class="grid">${tile('target', 'target.png')}${tile('result', 'result.png')}${layers.slice(0, 2).map(ltile).join('')}
${layers.slice(2).map((l, i) => ltile(l, i + 2)).join('')}${tile('6 GRID dE per cell (cyan = worst 3)', 'layers/6-grid.png')}</div>
<h2>Worst regions (cyan=target outline, magenta=result) — fix silhouette first</h2>
<div class="grid">${worstTiles}</div>`;
fs.writeFileSync(path.join(out, '_sheet.html'), html);
if (!browser) browser = await chromium.launch();
const sp = await browser.newPage({ viewport: { width: 1408, height: 1200 }, deviceScaleFactor: 1 });
await sp.goto(pathToFileURL(path.join(out, '_sheet.html')).href);
await sp.waitForTimeout(200);
await sp.screenshot({ path: path.join(out, 'contact-sheet.png'), fullPage: true });
await browser.close();
fs.unlinkSync(path.join(out, '_sheet.html'));

fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(`diff: ${pass ? 'PASS' : 'FAIL'} | hard: ` + gates.map((g) => `${g.id} ${g.value}${g.pass ? '' : ' (NG, ' + g.op + ' ' + g.limit + ')'}`).join(' | '));
if (info.length) console.log('informational: ' + info.map((g) => `${g.id} ${g.value}${g.pass ? '' : ' (off, ' + g.op + ' ' + g.limit + ')'}`).join(' | '));
process.exit(pass ? 0 : 1);
