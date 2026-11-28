// Usage: node scripts/diff.mjs   (or: npm run diff)
// Screenshots index.html at 736x920, compares with target/target.jpg,
// writes out/result.png, out/diff.png, out/target.png, out/summary.json.
// Exit code 1 if diff % > LIMIT.
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = 736, H = 920;
const LIMIT = 2;         // percent
const THRESHOLD = 0.2;   // pixelmatch per-pixel colour tolerance (0..1)
const out = path.join(root, 'out');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(path.join(root, 'index.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
const resultBuf = await page.screenshot({ path: path.join(out, 'result.png'), clip: { x: 0, y: 0, width: W, height: H } });
await browser.close();

const t = jpeg.decode(fs.readFileSync(path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
if (t.width !== W || t.height !== H) throw new Error(`target must be ${W}x${H}, got ${t.width}x${t.height}`);
const target = new PNG({ width: W, height: H });
Buffer.from(t.data).copy(target.data);
fs.writeFileSync(path.join(out, 'target.png'), PNG.sync.write(target));

const result = PNG.sync.read(resultBuf);
if (result.width !== W || result.height !== H) throw new Error(`result must be ${W}x${H}, got ${result.width}x${result.height}`);
const diff = new PNG({ width: W, height: H });
const bad = pixelmatch(target.data, result.data, diff.data, W, H, { threshold: THRESHOLD, includeAA: true });
fs.writeFileSync(path.join(out, 'diff.png'), PNG.sync.write(diff));

const pct = (bad / (W * H)) * 100;
const pass = pct <= LIMIT;
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ diffPercent: +pct.toFixed(3), mismatched: bad, total: W * H, limit: LIMIT, threshold: THRESHOLD, pass }, null, 2));
console.log(`diff: ${pct.toFixed(3)}% (${bad}/${W * H} px, threshold ${THRESHOLD}, limit ${LIMIT}%) -> ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
