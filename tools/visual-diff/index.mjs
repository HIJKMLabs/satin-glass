/**
 * Reusable visual-diff: silhouette vs interior split, Chamfer, angular offsets,
 * auto-zoom worst regions, machine-readable report.
 *
 *   import { compareVisual } from './index.mjs';
 *   const report = compareVisual(targetImg, resultImg, { outDir });
 */
import fs from 'node:fs';
import path from 'node:path';
import { foregroundMask, maskCentroid, maskBBox, erode } from './lib/mask.mjs';
import { silhouetteMetrics, interiorMask } from './lib/silhouette.mjs';
import { interiorEdgeIoU } from './lib/interior.mjs';
import {
  pickWorstRegions, cropRgba, upscale, drawOutlineOverlay, sideBySide,
} from './lib/worst-regions.mjs';
import { writePng, labelImage, maskToOverlay } from './lib/render.mjs';

/**
 * @param {{width:number,height:number,data:Buffer|Uint8Array}} target
 * @param {{width:number,height:number,data:Buffer|Uint8Array}} result
 * @param {{ outDir?: string, topK?: number, tile?: number, erodePx?: number, writeImages?: boolean }} [opts]
 */
export function compareVisual(target, result, opts = {}) {
  if (target.width !== result.width || target.height !== result.height) {
    throw new Error(`size mismatch: target ${target.width}x${target.height} vs result ${result.width}x${result.height}`);
  }
  const w = target.width, h = target.height;
  const tRGBA = target.data;
  const rRGBA = result.data;
  const outDir = opts.outDir || null;
  const writeImages = opts.writeImages !== false && !!outDir;
  const topK = opts.topK ?? 4;
  const tile = opts.tile ?? 96;
  const erodePx = opts.erodePx ?? 6;

  const tMask = foregroundMask(tRGBA, w, h, opts.mask || {});
  const rMask = foregroundMask(rRGBA, w, h, opts.mask || {});
  const centroid = maskCentroid(tMask.mask, w, h);
  const sil = silhouetteMetrics(tMask.mask, rMask.mask, w, h, centroid);
  const interior = interiorMask(tMask.mask, rMask.mask, w, h, erodePx);
  const inn = interiorEdgeIoU(tRGBA, rRGBA, interior, w, h);

  const worst = pickWorstRegions(tMask.mask, rMask.mask, tRGBA, rRGBA, w, h, { topK, tile });
  const regions = [];
  const regionFiles = [];

  if (writeImages) {
    fs.mkdirSync(path.join(outDir, 'worst'), { recursive: true });
    writePng(path.join(outDir, 'mask-target.png'), maskToOverlay(tMask.mask, w, h, [80, 220, 255]));
    writePng(path.join(outDir, 'mask-result.png'), maskToOverlay(rMask.mask, w, h, [255, 80, 200]));
  }

  worst.regions.forEach((reg, idx) => {
    const id = idx + 1;
    const tCrop = upscale(cropRgba(tRGBA, w, h, reg), 4);
    const rCrop = upscale(cropRgba(rRGBA, w, h, reg), 4);
    const overlay = drawOutlineOverlay(rCrop, reg, worst.contourT, worst.contourR, w, h, 4);
    const pair = sideBySide(labelImage(tCrop, 'TARGET'), labelImage(overlay, 'RESULT+OUTLINES'));
    const metric = reg.kind === 'silhouette'
      ? `sil mean ${reg.silhouetteMean} max ${reg.silhouetteMax}`
      : `dE mean ${reg.deltaEMean}`;
    const labeled = labelImage(pair, `#${id} ${reg.kind} ${metric} @${reg.x},${reg.y}`);
    const file = `worst/region-${id}-${reg.kind}.png`;
    if (writeImages) writePng(path.join(outDir, file), labeled);
    regions.push({
      id,
      bbox: { x: reg.x, y: reg.y, w: reg.w, h: reg.h },
      kind: reg.kind,
      score: reg.score,
      silhouetteMean: reg.silhouetteMean,
      silhouetteMax: reg.silhouetteMax,
      deltaEMean: reg.deltaEMean,
      image: file,
      label: `#${id} ${reg.kind} ${metric}`,
    });
    regionFiles.push(file);
  });

  const report = {
    size: { width: w, height: h },
    silhouette: {
      iou: sil.silhouetteIoU,
      chamferMeanPx: sil.chamferMeanPx,
      chamferP95Px: sil.chamferP95Px,
      sectors: sil.sectors,
      targetMask: { thr: +tMask.thr.toFixed(2), bbox: maskBBox(tMask.mask, w, h), centroid },
      resultMask: { thr: +rMask.thr.toFixed(2), bbox: maskBBox(rMask.mask, w, h), centroid: maskCentroid(rMask.mask, w, h) },
    },
    interior: {
      edgeIoU: inn.interiorEdgeIoU,
      erodePx,
      counts: inn.counts,
    },
    worstRegions: regions,
    informational: {
      silhouetteChamferMean: sil.chamferMeanPx,
      silhouetteChamferP95: sil.chamferP95Px,
      silhouetteIoU: sil.silhouetteIoU,
      interiorEdgeIoU: inn.interiorEdgeIoU,
    },
    artifacts: writeImages ? {
      maskTarget: 'mask-target.png',
      maskResult: 'mask-result.png',
      worstRegions: regionFiles,
    } : null,
  };

  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  }

  return report;
}

export { foregroundMask, erode } from './lib/mask.mjs';
export { silhouetteMetrics, extractContour, symmetricChamfer } from './lib/silhouette.mjs';
