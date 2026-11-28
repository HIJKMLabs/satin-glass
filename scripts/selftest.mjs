// Sanity test of the metric itself:  npm run selftest
// Hard gates are pixelmatch <= 6% and SSIM >= 0.92 (see SPEC.md).
//  - target + tiny noise (+-3)      -> must PASS
//  - target heavily blurred         -> must FAIL hard gates
//  - target shifted by 14px         -> must FAIL hard gates
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gaussBlur } from './lib/filters.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const W = 736, H = 920, tmp = path.join(root, 'out', 'selftest');
fs.mkdirSync(tmp, { recursive: true });
const t = jpeg.decode(fs.readFileSync(path.join(root, 'target/target.jpg')), { useTArray: true, formatAsRGBA: true });
const save = (name, data) => { const p = new PNG({ width: W, height: H }); Buffer.from(data).copy(p.data); const f = path.join(tmp, `${name}.png`); fs.writeFileSync(f, PNG.sync.write(p)); return f; };

let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const noise = Buffer.from(t.data);
for (let i = 0; i < noise.length; i++) if (i % 4 !== 3) noise[i] = Math.max(0, Math.min(255, noise[i] + Math.floor(rnd() * 7) - 3));

// Strong blur + washout so hard gates (pm<=6 / SSIM>=0.92) fail.
const blur = Buffer.from(t.data);
for (let c = 0; c < 3; c++) {
  const pl = new Float32Array(W * H); for (let i = 0; i < W * H; i++) pl[i] = t.data[4 * i + c];
  const b = gaussBlur(pl, W, H, 20); for (let i = 0; i < W * H; i++) blur[4 * i + c] = Math.round(b[i] * 0.55 + 90);
}
const shift = Buffer.from(t.data);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++) shift[4 * (y * W + x) + c] = t.data[4 * (y * W + Math.max(0, x - 14)) + c];

const cases = [['noise', noise, true], ['blur', blur, false], ['shift', shift, false]];
let bad = 0;
for (const [name, data, expectPass] of cases) {
  const out = path.join(tmp, name);
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/diff.mjs'), '--result', save(name, data), '--out', out], { encoding: 'utf8' });
  const s = JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8'));
  const ok = s.pass === expectPass;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'BAD '} ${name}: pass=${s.pass} (expected ${expectPass}) failing layers: ${s.layers.filter((l) => !l.pass).map((l) => l.id).join(',') || '-'}`);
  if (!ok) console.log(r.stdout, r.stderr);
}
process.exit(bad ? 1 : 0);
