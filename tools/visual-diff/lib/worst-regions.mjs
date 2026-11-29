/** Auto-zoom worst regions: contour distance + local ΔE. */

import { localDeltaMap } from './interior.mjs';
import { distanceTransform, extractContour } from './silhouette.mjs';
import { clamp } from './image.mjs';

function contourSeedMask(pts, w, h) {
  const m = new Uint8Array(w * h);
  for (const [x, y] of pts) m[y * w + x] = 1;
  return m;
}

/**
 * Error score map: on XOR band of masks use contour mismatch; inside use dE.
 */
export function errorMaps(maskT, maskR, tRGBA, rRGBA, w, h) {
  const cT = extractContour(maskT, w, h);
  const cR = extractContour(maskR, w, h);
  const dtT = distanceTransform(contourSeedMask(cT, w, h), w, h);
  const dtR = distanceTransform(contourSeedMask(cR, w, h), w, h);
  const dE = localDeltaMap(tRGBA, rRGBA, w, h);

  const silhouetteErr = new Float32Array(w * h);
  const interiorErr = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const xor = (maskT[i] ? 1 : 0) ^ (maskR[i] ? 1 : 0);
    if (xor) {
      // distance between contours at this pixel ≈ how far we are from the other outline
      silhouetteErr[i] = Math.max(dtT[i], dtR[i], 1);
    }
    if (maskT[i] && maskR[i]) {
      interiorErr[i] = dE[i];
    }
  }
  return { silhouetteErr, interiorErr, dE, contourT: cT, contourR: cR };
}

function boxMean(map, w, h, x0, y0, bw, bh) {
  let s = 0, n = 0;
  for (let y = y0; y < y0 + bh; y++) {
    for (let x = x0; x < x0 + bw; x++) {
      s += map[y * w + x];
      n++;
    }
  }
  return n ? s / n : 0;
}

function maxInBox(map, w, h, x0, y0, bw, bh) {
  let m = 0;
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) {
    const v = map[y * w + x];
    if (v > m) m = v;
  }
  return m;
}

/**
 * Tile the image and pick top-K worst regions by combined score.
 */
export function pickWorstRegions(maskT, maskR, tRGBA, rRGBA, w, h, opts = {}) {
  const tile = opts.tile ?? 96;
  const topK = opts.topK ?? 4;
  const { silhouetteErr, interiorErr, contourT, contourR } = errorMaps(maskT, maskR, tRGBA, rRGBA, w, h);

  const candidates = [];
  for (let y0 = 0; y0 + tile <= h; y0 += tile >> 1) {
    for (let x0 = 0; x0 + tile <= w; x0 += tile >> 1) {
      const sil = boxMean(silhouetteErr, w, h, x0, y0, tile, tile);
      const silMax = maxInBox(silhouetteErr, w, h, x0, y0, tile, tile);
      const inn = boxMean(interiorErr, w, h, x0, y0, tile, tile);
      const kind = silMax > 0.5 && sil > 0.15 ? 'silhouette' : 'interior';
      // Weight silhouette higher — poteto: fix silhouette first
      const score = kind === 'silhouette' ? sil * 10 + silMax * 1.5 + inn * 0.02 : inn * 0.15;
      if (score <= 0.08) continue;
      if (kind === 'silhouette' && sil < 0.4) continue; // ignore single-pixel spikes
      candidates.push({
        x: x0, y: y0, w: tile, h: tile,
        kind,
        score: +score.toFixed(4),
        silhouetteMean: +sil.toFixed(4),
        silhouetteMax: +silMax.toFixed(4),
        deltaEMean: +inn.toFixed(3),
      });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  // NMS: suppress overlapping boxes
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= topK) break;
    const overlap = picked.some((p) => {
      const ix = Math.max(0, Math.min(p.x + p.w, c.x + c.w) - Math.max(p.x, c.x));
      const iy = Math.max(0, Math.min(p.y + p.h, c.y + c.h) - Math.max(p.y, c.y));
      return (ix * iy) / (c.w * c.h) > 0.35;
    });
    if (!overlap) picked.push(c);
  }

  return { regions: picked, contourT, contourR, silhouetteErr, interiorErr };
}

export function cropRgba(rgba, W, H, box) {
  const { x, y, w, h } = box;
  const data = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const sx = clamp(x + i, 0, W - 1), sy = clamp(y + j, 0, H - 1);
      const si = (sy * W + sx) * 4, di = (j * w + i) * 4;
      data[di] = rgba[si]; data[di + 1] = rgba[si + 1]; data[di + 2] = rgba[si + 2]; data[di + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/** Nearest-neighbor upscale. */
export function upscale(img, factor) {
  const w = img.width * factor, h = img.height * factor;
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = (x / factor) | 0, sy = (y / factor) | 0;
      const si = (sy * img.width + sx) * 4, di = (y * w + x) * 4;
      data[di] = img.data[si]; data[di + 1] = img.data[si + 1]; data[di + 2] = img.data[si + 2]; data[di + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

export function drawOutlineOverlay(base, box, contourT, contourR, W, H, scale = 4) {
  // base is already cropped+upscaled result crop; draw cyan target / magenta result contour pts that fall in box
  const out = { width: base.width, height: base.height, data: Buffer.from(base.data) };
  const put = (x, y, rgb) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= out.width || yy >= out.height) continue;
      const i = (yy * out.width + xx) * 4;
      out.data[i] = rgb[0]; out.data[i + 1] = rgb[1]; out.data[i + 2] = rgb[2]; out.data[i + 3] = 255;
    }
  };
  for (const [x, y] of contourT) {
    if (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) continue;
    put(Math.round((x - box.x) * scale), Math.round((y - box.y) * scale), [0, 220, 255]);
  }
  for (const [x, y] of contourR) {
    if (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) continue;
    put(Math.round((x - box.x) * scale), Math.round((y - box.y) * scale), [255, 40, 200]);
  }
  return out;
}

export function sideBySide(a, b, gap = 4) {
  const w = a.width + gap + b.width;
  const h = Math.max(a.height, b.height);
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 18; data[i * 4 + 1] = 16; data[i * 4 + 2] = 14; data[i * 4 + 3] = 255;
  }
  const blit = (img, ox) => {
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const si = (y * img.width + x) * 4, di = (y * w + ox + x) * 4;
      data[di] = img.data[si]; data[di + 1] = img.data[si + 1]; data[di + 2] = img.data[si + 2]; data[di + 3] = 255;
    }
  };
  blit(a, 0);
  blit(b, a.width + gap);
  return { width: w, height: h, data };
}
