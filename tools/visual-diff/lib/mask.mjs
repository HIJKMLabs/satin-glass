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

/** Fill BG holes that are not connected to the image border (keep outer silhouette). */
export function fillHoles(mask, w, h) {
  const N = w * h;
  const exterior = new Uint8Array(N);
  const qx = new Int32Array(N), qy = new Int32Array(N);
  let head = 0, tail = 0;
  const enqueue = (x, y) => {
    const i = y * w + x;
    if (mask[i] || exterior[i]) return;
    exterior[i] = 1;
    qx[tail] = x; qy[tail] = y; tail++;
  };
  for (let x = 0; x < w; x++) { enqueue(x, 0); enqueue(x, h - 1); }
  for (let y = 0; y < h; y++) { enqueue(0, y); enqueue(w - 1, y); }
  while (head < tail) {
    const x = qx[head], y = qy[head]; head++;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      enqueue(nx, ny);
    }
  }
  const out = new Uint8Array(N);
  for (let i = 0; i < N; i++) out[i] = (!exterior[i] || mask[i]) ? 1 : 0;
  // only fill: if was exterior-bg stay 0; if interior-bg → 1; if mask → 1
  for (let i = 0; i < N; i++) out[i] = mask[i] || !exterior[i] ? 1 : 0;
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
  const borderDists = [];
  const interior = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      dist[i] = distBg(rgba, i * 4, bg);
      const onBorder = y < border || y >= h - border || x < border || x >= w - border;
      if (onBorder) borderDists.push(dist[i]);
      else interior.push(dist[i]);
    }
  }
  // Adaptive threshold: sit above border noise; prefer harder object core over soft halos.
  const borderP95 = percentile(borderDists, 95);
  const p45 = percentile(interior, 45);
  const p70 = percentile(interior, 70);
  let thr = opts.threshold ?? Math.max(opts.minThr ?? 18, borderP95 + 12, p45 * 0.85, (p45 + p70) * 0.38);
  thr = Math.max(opts.minThr ?? 18, thr);

  let mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = dist[i] >= thr ? 1 : 0;
  mask = openClose(mask, w, h, morphR);
  mask = fillHoles(mask, w, h);
  mask = largestComponent(mask, w, h);
  // Peel soft outer glow so Chamfer tracks the hard silhouette, not bloom.
  const shrink = opts.shrinkPx ?? 2;
  if (shrink > 0) mask = erode(mask, w, h, shrink);
  // restore approximate size with lighter dilate so we don't bias radius low
  if (shrink > 0) mask = dilate(mask, w, h, Math.max(1, shrink - 1));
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
    mask = fillHoles(mask, w, h);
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
