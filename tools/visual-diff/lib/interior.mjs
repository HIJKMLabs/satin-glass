/** Interior edge IoU restricted to eroded foreground mask. */

import { grayPlane } from './image.mjs';

function sobelMag(gray, w, h) {
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -gray[i - w - 1] + gray[i - w + 1]
        - 2 * gray[i - 1] + 2 * gray[i + 1]
        - gray[i + w - 1] + gray[i + w + 1];
      const gy =
        -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1]
        + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  return mag;
}

function thresholdEdges(mag, mask, w, h, hiPct = 90) {
  const vals = [];
  for (let i = 0; i < w * h; i++) if (mask[i] && mag[i] > 0) vals.push(mag[i]);
  vals.sort((a, b) => a - b);
  const hi = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * hiPct / 100))] : 1;
  const lo = hi * 0.4;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i]) continue;
    if (mag[i] >= hi) out[i] = 1;
    else if (mag[i] >= lo) {
      // weak: keep if neighbor strong — simple pass
      out[i] = 2;
    }
  }
  // promote weak next to strong
  const strong = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (out[i] === 1) strong[i] = 1;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (out[i] !== 2) continue;
      let ok = false;
      for (let dy = -1; dy <= 1 && !ok; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (strong[(y + dy) * w + (x + dx)]) { ok = true; break; }
      }
      if (ok) out[i] = 1;
      else out[i] = 0;
    }
  }
  for (let i = 0; i < w * h; i++) if (out[i] === 2) out[i] = 0;
  return out;
}

function dilate1(mask, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let dy = -1; dy <= 1 && !v; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (mask[ny * w + nx]) { v = 1; break; }
    }
    out[y * w + x] = v;
  }
  return out;
}

export function interiorEdgeIoU(tRGBA, rRGBA, interior, w, h) {
  const gT = grayPlane(tRGBA, w, h);
  const gR = grayPlane(rRGBA, w, h);
  const eT = thresholdEdges(sobelMag(gT, w, h), interior, w, h);
  const eR = thresholdEdges(sobelMag(gR, w, h), interior, w, h);
  const dT = dilate1(eT, w, h), dR = dilate1(eR, w, h);
  let cntT = 0, cntR = 0, mT = 0, mR = 0;
  for (let i = 0; i < w * h; i++) {
    if (!interior[i]) continue;
    if (eT[i]) { cntT++; if (dR[i]) mT++; }
    if (eR[i]) { cntR++; if (dT[i]) mR++; }
  }
  const mm = (mT + mR) / 2;
  const iou = cntT + cntR - mm > 0 ? mm / (cntT + cntR - mm) : 1;
  return {
    interiorEdgeIoU: +iou.toFixed(4),
    edgesTarget: eT,
    edgesResult: eR,
    counts: { target: cntT, result: cntR, matchedTarget: mT, matchedResult: mR },
  };
}

/** Local ΔE (rough RGB L2 / scaled) map. */
export function localDeltaMap(tRGBA, rRGBA, w, h) {
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const dr = tRGBA[o] - rRGBA[o], dg = tRGBA[o + 1] - rRGBA[o + 1], db = tRGBA[o + 2] - rRGBA[o + 2];
    d[i] = Math.hypot(dr, dg, db);
  }
  return d;
}
