// Fail if index.html + CSS exceed 20KB (excluding fonts), or forbidden patterns appear.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 20 * 1024;
const MAX_STRUCTURAL_LAYERS = 10;

const htmlPath = path.join(root, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const cssFiles = [];
for (const m of html.matchAll(/<link[^>]+href=["']([^"']+\.css)["']/gi)) {
  cssFiles.push(path.resolve(root, m[1]));
}
const inlineCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
const stylePath = path.join(root, 'style.css');
if (fs.existsSync(stylePath) && !cssFiles.includes(stylePath)) cssFiles.push(stylePath);

let css = inlineCss;
for (const f of cssFiles) {
  if (fs.existsSync(f)) css += '\n' + fs.readFileSync(f, 'utf8');
}

const htmlBytes = Buffer.byteLength(html, 'utf8');
const cssBytes = Buffer.byteLength(css, 'utf8');
const total = htmlBytes + cssBytes;

const failures = [];
if (total >= MAX_BYTES) failures.push(`size ${total}B >= ${MAX_BYTES}B (html ${htmlBytes} + css ${cssBytes})`);

const blob = `${html}\n${css}`;
if (/<img\b/i.test(blob)) failures.push('forbidden <img>');
if (/data:image\b/i.test(blob)) failures.push('forbidden data:image');
if (/\bfeImage\b/i.test(blob)) failures.push('forbidden feImage');
if (/<image\b/i.test(blob)) failures.push('forbidden SVG <image>');

// No rect / mesh / tile grids — any <rect> fails (pixel grids banned)
const rectCount = (blob.match(/<rect\b/gi) || []).length;
if (rectCount > 0) failures.push(`forbidden <rect> grid/mesh (${rectCount})`);

// Structural layers on .satin-glass: element children + ::before + ::after
const satinOpen = html.match(/<div\b[^>]*class=["'][^"']*\bsatin-glass\b[^"']*["'][^>]*>/i);
let structural = 0;
if (satinOpen) {
  const start = html.indexOf(satinOpen[0]) + satinOpen[0].length;
  // naive depth count of immediate children tags until matching close is hard; count
  // element children inside first .satin-glass by stripping nested and counting tags.
  const slice = html.slice(start);
  const close = slice.search(/<\/div>/i);
  const inner = close >= 0 ? slice.slice(0, close) : slice;
  const childTags = inner.match(/<[a-zA-Z][\w:-]*(?=\s|>)/g) || [];
  structural += childTags.length;
}
if (/\.satin-glass::before\b/.test(css) || /\.satin-glass:before\b/.test(css)) structural += 1;
if (/\.satin-glass::after\b/.test(css) || /\.satin-glass:after\b/.test(css)) structural += 1;
if (structural > MAX_STRUCTURAL_LAYERS) {
  failures.push(`too many layered elements on .satin-glass: ${structural} > ${MAX_STRUCTURAL_LAYERS}`);
}

console.log(`budget: html+css ${total}B / ${MAX_BYTES}B | rects ${rectCount} | layers ${structural}`);
if (failures.length) {
  console.error('budget FAIL:', failures.join('; '));
  process.exit(1);
}
console.log('budget: PASS');
