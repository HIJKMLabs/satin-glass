/** Silhouette IoU, symmetric Chamfer, angular signed offsets. */

import { mean, percentile } from './image.mjs';
import { erode } from './mask.mjs';

export function maskIoU(a, b) {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ? 1 : 0, bv = b[i] ? 1 : 0;
    inter += av & bv;
    uni += av | bv;
  }
  return uni ? inter / uni : 1;
}

/** Contour = FG pixels with ≥1 BG 4-neighbor. */
export function extractContour(mask, w, h) {
  const pts = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      let border = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || !mask[ny * w + nx]) { border = true; break; }
      }
      if (border) pts.push([x, y]);
    }
  }
  return pts;
}

/** Distance transform of background (0 at FG, else approx euclidean via chamfer 3-4). */
export function distanceTransform(mask, w, h) {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = mask[i] ? 0 : INF;
  // forward
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 1);
      if (y > 0) d[i] = Math.min(d[i], d[i - w] + 1);
      if (x > 0 && y > 0) d[i] = Math.min(d[i], d[i - w - 1] + 1.414);
      if (x + 1 < w && y > 0) d[i] = Math.min(d[i], d[i - w + 1] + 1.414);
    }
  }
  // backward
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (x + 1 < w) d[i] = Math.min(d[i], d[i + 1] + 1);
      if (y + 1 < h) d[i] = Math.min(d[i], d[i + w] + 1);
      if (x + 1 < w && y + 1 < h) d[i] = Math.min(d[i], d[i + w + 1] + 1.414);
      if (x > 0 && y + 1 < h) d[i] = Math.min(d[i], d[i + w - 1] + 1.414);
    }
  }
  return d;
}

/**
 * Symmetric Chamfer between contours using DT of the opposite mask's complement.
 * For each contour point of A, distance to nearest B contour ≈ DT of B-mask on that point
 * when evaluated on expanded space — we use DT of NOT B (distance to B FG) then take
 * contour of A: actually distance from A-contour point to B contour =
 * distance to nearest B-contour pixel.
 *
 * Efficient: DT of contour-of-B as FG seeds.
 */
function contourMask(pts, w, h) {
  const m = new Uint8Array(w * h);
  for (const [x, y] of pts) m[y * w + x] = 1;
  return m;
}

export function symmetricChamfer(maskA, maskB, w, h) {
  const cA = extractContour(maskA, w, h);
  const cB = extractContour(maskB, w, h);
  if (!cA.length || !cB.length) {
    return { mean: 0, p95: 0, distances: [], contourA: cA, contourB: cB };
  }
  const dtB = distanceTransform(contourMask(cB, w, h), w, h);
  const dtA = distanceTransform(contourMask(cA, w, h), w, h);
  const dists = [];
  for (const [x, y] of cA) dists.push(dtB[y * w + x]);
  for (const [x, y] of cB) dists.push(dtA[y * w + x]);
  return {
    mean: +mean(dists).toFixed(4),
    p95: +percentile(dists, 95).toFixed(4),
    distances: dists,
    contourA: cA,
    contourB: cB,
  };
}

const SECTORS = [
  { id: 'top', lo: -22.5, hi: 22.5 },
  { id: 'top-right', lo: 22.5, hi: 67.5 },
  { id: 'right', lo: 67.5, hi: 112.5 },
  { id: 'bottom-right', lo: 112.5, hi: 157.5 },
  { id: 'bottom', lo: 157.5, hi: 202.5 },
  { id: 'bottom-left', lo: 202.5, hi: 247.5 },
  { id: 'left', lo: 247.5, hi: 292.5 },
  { id: 'top-left', lo: 292.5, hi: 337.5 },
];

function sectorOf(deg) {
  // normalize 0..360, with top at 0 (image y down → flip)
  let a = deg;
  if (a < 0) a += 360;
  if (a >= 337.5 || a < 22.5) return 'top';
  for (const s of SECTORS) {
    if (s.id === 'top') continue;
    if (a >= s.lo && a < s.hi) return s.id;
  }
  return 'top';
}

/**
 * Signed radial offset per angular sector.
 * Positive = result contour outside target (result larger / farther from centroid).
 * Negative = result inside target.
 */
export function angularSignedOffsets(maskT, maskR, w, h, centroid) {
  const cT = extractContour(maskT, w, h);
  const cR = extractContour(maskR, w, h);
  const binsT = Object.fromEntries(SECTORS.map((s) => [s.id, []]));
  const binsR = Object.fromEntries(SECTORS.map((s) => [s.id, []]));

  const push = (bins, pts) => {
    for (const [x, y] of pts) {
      const dx = x - centroid.x;
      const dy = centroid.y - y; // flip y so + is up
      const ang = Math.atan2(dx, dy) * 180 / Math.PI; // 0 = top, + = clockwise toward right
      const rad = Math.hypot(dx, dy);
      bins[sectorOf(ang)].push(rad);
    }
  };
  push(binsT, cT);
  push(binsR, cR);

  const sectors = {};
  for (const s of SECTORS) {
    const t = binsT[s.id], r = binsR[s.id];
    const mt = t.length ? mean(t) : null;
    const mr = r.length ? mean(r) : null;
    const signed = (mt != null && mr != null) ? +(mr - mt).toFixed(3) : null;
    sectors[s.id] = {
      targetMeanRadius: mt != null ? +mt.toFixed(3) : null,
      resultMeanRadius: mr != null ? +mr.toFixed(3) : null,
      signedOffsetPx: signed,
      direction: signed == null ? null : (signed > 0.5 ? 'result-outside' : signed < -0.5 ? 'result-inside' : 'aligned'),
      nTarget: t.length,
      nResult: r.length,
    };
  }
  return sectors;
}

export function silhouetteMetrics(maskT, maskR, w, h, centroid) {
  const iou = maskIoU(maskT, maskR);
  const chamfer = symmetricChamfer(maskT, maskR, w, h);
  const sectors = angularSignedOffsets(maskT, maskR, w, h, centroid);
  return {
    silhouetteIoU: +iou.toFixed(4),
    chamferMeanPx: chamfer.mean,
    chamferP95Px: chamfer.p95,
    sectors,
    contourTarget: chamfer.contourA,
    contourResult: chamfer.contourB,
  };
}

/** Interior-only region: eroded intersection of masks. */
export function interiorMask(maskT, maskR, w, h, erodePx = 6) {
  const inter = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inter[i] = maskT[i] && maskR[i] ? 1 : 0;
  return erode(inter, w, h, erodePx);
}
