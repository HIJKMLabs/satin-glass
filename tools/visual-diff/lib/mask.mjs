/** Generic foreground mask from border-estimated background + morphology. */

import { grayPlane, percentile } from './image.mjs';

function sampleBorderRgb(rgba, w, h, border = 8) {
  let r = 0, g = 0, b = 0, n = 0;
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < border || y >= h - border || x < border || x >= w - border) add(x, y);
    }
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}

function distBg(rgba, i, bg) {
  const dr = rgba[i] - bg[0], dg = rgba[i + 1] - bg[1], db = rgba[i + 2] - bg[2];
  return Math.hypot(dr, dg, db);
}

/** Binary morphology with square structuring element of radius r (odd kernel 2r+1). */
export function dilate(mask, w, h, r = 1) {
  if (r <= 0) return Uint8Array.from(mask);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let dy = -r; dy <= r && !v; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          if (mask[yy * w + xx]) { v = 1; break; }
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

export function erode(mask, w, h, r = 1) {
  if (r <= 0) return Uint8Array.from(mask);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 1;
      for (let dy = -r; dy <= r && v; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) { v = 0; break; }
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w || !mask[yy * w + xx]) { v = 0; break; }
        }
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

export function openClose(mask, w, h, r = 1) {
  return dilate(erode(dilate(erode(mask, w, h, r), w, h, r), w, h, r), w, h, r);
}

/** Keep largest 4-connected component. */
export function largestComponent(mask, w, h) {
  const N = w * h;
  const seen = new Uint8Array(N);
  const out = new Uint8Array(N);
  let best = [];
  const qx = new Int32Array(N), qy = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (!mask[i] || seen[i]) continue;
    const sx = i % w, sy = (i / w) | 0;
    let head = 0, tail = 0;
    qx[tail] = sx; qy[tail] = sy; tail++;
    seen[i] = 1;
    const cells = [];
    while (head < tail) {
      const x = qx[head], y = qy[head]; head++;
      cells.push(y * w + x);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (!mask[ni] || seen[ni]) continue;
        seen[ni] = 1;
        qx[tail] = nx; qy[tail] = ny; tail++;
      }
    }
    if (cells.length > best.length) best = cells;
  }
  for (const i of best) out[i] = 1;
  return out;
}

/**
 * Estimate foreground mask without hardcoded object coords.
 * @returns {{ mask: Uint8Array, bg: number[], thr: number }}
 */
export function foregroundMask(rgba, w, h, opts = {}) {
  const border = opts.border ?? 8;
  const morphR = opts.morphR ?? 2;
  const bg = sampleBorderRgb(rgba, w, h, border);
  const dist = new Float32Array(w * h);
  const interior = [];
  for (let y = border; y < h - border; y++) {
    for (let x = border; x < w - border; x++) {
      const i = y * w + x;
      dist[i] = distBg(rgba, i * 4, bg);
      interior.push(dist[i]);
    }
  }
  // Adaptive threshold: mid of border-ish vs high-contrast interior.
  const p15 = percentile(interior, 15);
  const p70 = percentile(interior, 70);
  let thr = opts.threshold ?? (p15 + p70) * 0.5;
  thr = Math.max(opts.minThr ?? 12, thr);

  let mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = dist[i] >= thr ? 1 : 0;
  mask = openClose(mask, w, h, morphR);
  mask = largestComponent(mask, w, h);

  // If mask is tiny (failed), fall back to gray distance from border mean gray.
  let area = 0; for (let i = 0; i < mask.length; i++) area += mask[i];
  if (area < w * h * 0.02) {
    const g = grayPlane(rgba, w, h);
    let bgG = 0, n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (y < border || y >= h - border || x < border || x >= w - border) { bgG += g[y * w + x]; n++; }
    }
    bgG /= Math.max(1, n);
    const diffs = [];
    for (let i = 0; i < w * h; i++) diffs.push(Math.abs(g[i] - bgG));
    thr = Math.max(8, percentile(diffs, 55));
    mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) mask[i] = Math.abs(g[i] - bgG) >= thr ? 1 : 0;
    mask = openClose(mask, w, h, morphR);
    mask = largestComponent(mask, w, h);
  }

  return { mask, bg, thr };
}

export function maskBBox(mask, w, h) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (maxX < 0) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export function maskCentroid(mask, w, h) {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    sx += x; sy += y; n++;
  }
  if (!n) return { x: w / 2, y: h / 2, area: 0 };
  return { x: sx / n, y: sy / n, area: n };
}
