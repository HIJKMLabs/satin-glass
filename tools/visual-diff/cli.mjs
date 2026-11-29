#!/usr/bin/env node
/**
 * CLI: compare any target/result pair.
 *
 *   node tools/visual-diff/cli.mjs --target a.png --result b.png --out out/vd
 *   node tools/visual-diff/cli.mjs --target a.jpg --result b.png --out out/vd
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { compareVisual } from './index.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
};

function loadImage(file) {
  const buf = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') {
    const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    return { width: j.width, height: j.height, data: Buffer.from(j.data) };
  }
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height, data: Buffer.from(png.data) };
}

const targetPath = arg('target');
const resultPath = arg('result');
if (!targetPath || !resultPath) {
  console.error('Usage: node tools/visual-diff/cli.mjs --target <img> --result <img> [--out dir]');
  process.exit(2);
}
const outDir = path.resolve(arg('out') || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../out/visual-diff'));
const target = loadImage(path.resolve(targetPath));
const result = loadImage(path.resolve(resultPath));
const report = compareVisual(target, result, { outDir, writeImages: true });

console.log(`visual-diff: wrote ${path.join(outDir, 'report.json')}`);
console.log(`  silhouette IoU ${report.silhouette.iou} | Chamfer mean ${report.silhouette.chamferMeanPx}px p95 ${report.silhouette.chamferP95Px}px`);
console.log(`  interior edge IoU ${report.interior.edgeIoU}`);
const sectors = Object.entries(report.silhouette.sectors)
  .filter(([, v]) => v.signedOffsetPx != null)
  .map(([k, v]) => `${k}:${v.signedOffsetPx > 0 ? '+' : ''}${v.signedOffsetPx}`)
  .join(' ');
console.log(`  sectors ${sectors}`);
for (const r of report.worstRegions) {
  console.log(`  worst #${r.id} ${r.kind} score=${r.score} bbox=${r.bbox.x},${r.bbox.y} ${r.bbox.w}x${r.bbox.h} -> ${r.image}`);
}
