// Layered diff analysis: edges / brightness / hue / sharpness / coarse + 8x10 grid.
// Pure JS (no deps beyond what diff.mjs already uses). Input: two RGBA byte arrays of equal size.
import { PNG } from 'pngjs';
import { rgbaToLab, de2000, colorName } from './color.mjs';
import { gaussBlur, downsample, ssimChannel, sobel, laplacian, nms, hysteresis, dilate, percentile, mean, variance, kmeans } from './filters.mjs';

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const fmt = (x, d = 2) => (Number.isFinite(x) ? +x.toFixed(d) : null);

// ---------- tiny raster helpers ----------
function newImg(W, H, fill = [255, 255, 255]) {
  const p = new PNG({ width: W, height: H });
  for (let i = 0; i < W * H; i++) { p.data[4 * i] = fill[0]; p.data[4 * i + 1] = fill[1]; p.data[4 * i + 2] = fill[2]; p.data[4 * i + 3] = 255; }
  return p;
}
const put = (p, x, y, c) => { if (x < 0 || y < 0 || x >= p.width || y >= p.height) return; const i = 4 * (y * p.width + x); p.data[i] = c[0]; p.data[i + 1] = c[1]; p.data[i + 2] = c[2]; p.data[i + 3] = 255; };
const rect = (p, x, y, w, h, c) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) put(p, xx, yy, c); };
function heat(t) { t = clamp01(t); return [Math.round(255 * clamp01(t * 2.5)), Math.round(255 * clamp01((t - 0.35) * 2.2)), Math.round(255 * clamp01((t - 0.75) * 4))]; }
// 3x5 digit font for the grid image
const GLYPH = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111', '.': '000000000000010' };
function text(p, s, x, y, scale, c) {
  let cx = x;
  for (const ch of s) { const g = GLYPH[ch]; if (!g) { cx += 2 * scale; continue; }
    for (let i = 0; i < 15; i++) if (g[i] === '1') rect(p, cx + (i % 3) * scale, y + Math.floor(i / 3) * scale, scale, scale, c);
    cx += 4 * scale; }
}

export function analyze(tRGBA, rRGBA, W, H, cfg) {
  const N = W * H;
  const P = cfg.params, LT = cfg.layers;
  const images = {}, out = { layers: {} };

  // ---- planes ----
  const labT = rgbaToLab(tRGBA, N), labR = rgbaToLab(rRGBA, N);
  const plane = (d, o) => { const a = new Float32Array(N); for (let i = 0; i < N; i++) a[i] = d[4 * i + o]; return a; };
  const tc = [0, 1, 2].map((o) => plane(tRGBA, o)), rc = [0, 1, 2].map((o) => plane(rRGBA, o));
  const gray = (c) => { const g = new Float32Array(N); for (let i = 0; i < N; i++) g[i] = (0.2126 * c[0][i] + 0.7152 * c[1][i] + 0.0722 * c[2][i]) / 255; return g; };
  const gT = gray(tc), gR = gray(rc);

  // ---- gate metrics ----
  const bigDelta = (cfg.informational?.bigDiff ?? cfg.gates.bigDiff).channelDelta;
  const dE = new Float32Array(N); let big = 0;
  for (let i = 0; i < N; i++) {
    dE[i] = de2000(labT.L[i], labT.a[i], labT.b[i], labR.L[i], labR.a[i], labR.b[i]);
    if (Math.max(Math.abs(tc[0][i] - rc[0][i]), Math.abs(tc[1][i] - rc[1][i]), Math.abs(tc[2][i] - rc[2][i])) > bigDelta) big++;
  }
  const ssimOf = (sigma) => [0, 1, 2].reduce((s, c) => s + ssimChannel(sigma ? gaussBlur(tc[c], W, H, sigma) : tc[c], sigma ? gaussBlur(rc[c], W, H, sigma) : rc[c], W, H), 0) / 3;
  const metrics = {
    deltaEMean: mean(dE), deltaEP95: percentile(dE, 95), bigDiffPercent: (big / N) * 100,
    ssim: ssimOf(P.ssimSigma), ssimRaw: ssimOf(0),
  };

  // ---- edges (Canny-style, thresholds taken from the target) ----
  const E = P.edge;
  const gTs = gaussBlur(gT, W, H, E.sigma), gRs = gaussBlur(gR, W, H, E.sigma);
  const sT = sobel(gTs, W, H), sR = sobel(gRs, W, H);
  const nT = nms(sT.gx, sT.gy, sT.mag, W, H), nR = nms(sR.gx, sR.gy, sR.mag, W, H);
  const nz = []; for (let i = 0; i < N; i++) if (nT[i] > 0) nz.push(nT[i]);
  const hi = percentile(nz, E.hiPercentile), lo = hi * E.loRatio;
  const Mt = hysteresis(nT, W, H, hi, lo), Mr = hysteresis(nR, W, H, hi, lo);
  const dT = dilate(Mt, W, H, E.tolerancePx), dR = dilate(Mr, W, H, E.tolerancePx);
  let cntT = 0, cntR = 0, mT = 0, mR = 0;
  const tOnly = new Uint8Array(N), rOnly = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (Mt[i]) { cntT++; if (dR[i]) mT++; else tOnly[i] = 1; }
    if (Mr[i]) { cntR++; if (dT[i]) mR++; else rOnly[i] = 1; }
  }
  const mm = (mT + mR) / 2;
  metrics.edgeIoU = cntT + cntR - mm > 0 ? mm / (cntT + cntR - mm) : 1;
  const edgeRecall = cntT ? mT / cntT : 1, edgePrecision = cntR ? mR / cntR : 1;
  {
    const img = newImg(W, H, [246, 246, 246]);
    const dil = (m) => dilate(m, W, H, 1);
    const both = new Uint8Array(N); for (let i = 0; i < N; i++) both[i] = (Mt[i] && !tOnly[i]) || (Mr[i] && !rOnly[i]) ? 1 : 0;
    const bd = dil(both), td = dil(tOnly), rd = dil(rOnly);
    for (let i = 0; i < N; i++) {
      const c = td[i] ? [235, 20, 20] : rd[i] ? [20, 90, 255] : bd[i] ? [120, 120, 120] : null;
      if (c) { img.data[4 * i] = c[0]; img.data[4 * i + 1] = c[1]; img.data[4 * i + 2] = c[2]; }
    }
    images['1-edges'] = img;
  }
  // ---- brightness (Lab L only) ----
  const dL = new Float32Array(N); let sumAbsL = 0, sumL = 0;
  for (let i = 0; i < N; i++) { dL[i] = labR.L[i] - labT.L[i]; sumAbsL += Math.abs(dL[i]); sumL += dL[i]; }
  const Ls = { t: gaussBlur(labT.L, W, H, 2), r: gaussBlur(labR.L, W, H, 2) };
  const pHiT = percentile(Ls.t, 90), pHiR = percentile(Ls.r, 90), pLoT = percentile(Ls.t, 10), pLoR = percentile(Ls.r, 10);
  const maskOf = (arr, f) => { const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = f(arr[i]) ? 1 : 0; return m; };
  const iou = (a, b) => { let i2 = 0, u = 0; for (let i = 0; i < N; i++) { if (a[i] && b[i]) i2++; if (a[i] || b[i]) u++; } return u ? i2 / u : 1; };
  const hT = maskOf(Ls.t, (v) => v >= pHiT), hR = maskOf(Ls.r, (v) => v >= pHiR);
  const sTm = maskOf(Ls.t, (v) => v <= pLoT), sRm = maskOf(Ls.r, (v) => v <= pLoR);
  const bright = {
    meanAbsL: sumAbsL / N, biasL: sumL / N, highlightIoU: iou(hT, hR), shadowIoU: iou(sTm, sRm),
    highlightL: { target: pHiT, result: pHiR }, shadowL: { target: pLoT, result: pLoR },
  };
  {
    const img = newImg(W, H);
    for (let i = 0; i < N; i++) {
      const s = Math.round(255 * clamp01(Math.abs(dL[i]) / 14));
      img.data[4 * i] = dL[i] > 0 ? 255 : 255 - s; img.data[4 * i + 1] = 255 - s; img.data[4 * i + 2] = dL[i] > 0 ? 255 - s : 255;
    }
    images['2-brightness'] = img;
  }
  // ---- hue (Lab a,b only) ----
  const dC = new Float32Array(N); let sumDC = 0, sumChroma = 0;
  for (let i = 0; i < N; i++) { dC[i] = Math.hypot(labR.a[i] - labT.a[i], labR.b[i] - labT.b[i]); sumDC += dC[i]; sumChroma += Math.hypot(labR.a[i], labR.b[i]) - Math.hypot(labT.a[i], labT.b[i]); }
  const hue = { meanDeltaAB: sumDC / N, p95DeltaAB: percentile(dC, 95), chromaBias: sumChroma / N };
  {
    const img = newImg(W, H);
    for (let i = 0; i < N; i++) { const c = heat(dC[i] / 30); img.data[4 * i] = c[0]; img.data[4 * i + 1] = c[1]; img.data[4 * i + 2] = c[2]; }
    images['3-hue'] = img;
  }

  // ---- sharpness / texture ----
  const Sg = P.sharpSigma;
  const lapT = laplacian(gaussBlur(gT, W, H, Sg), W, H), lapR = laplacian(gaussBlur(gR, W, H, Sg), W, H);
  const acT = percentile(sobel(gaussBlur(gT, W, H, Sg), W, H).mag, 99), acR = percentile(sobel(gaussBlur(gR, W, H, Sg), W, H).mag, 99);
  const sharp = { lapVarRatio: variance(lapR) / variance(lapT), acutanceRatio: acR / acT, lapVar: { target: variance(lapT) * 255 * 255, result: variance(lapR) * 255 * 255 } };
  const absLapT = lapT.map(Math.abs), absLapR = lapR.map(Math.abs);
  const enT = gaussBlur(absLapT, W, H, 3), enR = gaussBlur(absLapR, W, H, 3);
  {
    const sc = percentile(enT, 98) || 1, img = newImg(W, H);
    for (let i = 0; i < N; i++) {
      const d = (enT[i] - enR[i]) / sc, s = Math.round(255 * clamp01(Math.abs(d) * 1.5));
      img.data[4 * i] = d > 0 ? 255 : 255 - s; img.data[4 * i + 1] = 255 - s; img.data[4 * i + 2] = d > 0 ? 255 - s : 255;
    }
    images['4-sharpness'] = img;
  }

  // ---- coarse (strong blur + palette) ----
  const F = P.coarse.down, dsL = downsample(labT.L, W, H, F), dsLr = downsample(labR.L, W, H, F);
  const dsa = downsample(labT.a, W, H, F), dsar = downsample(labR.a, W, H, F), dsb = downsample(labT.b, W, H, F), dsbr = downsample(labR.b, W, H, F);
  const cw = dsL.w, ch = dsL.h, cs = P.coarse.sigma;
  const bL = gaussBlur(dsL.data, cw, ch, cs), bLr = gaussBlur(dsLr.data, cw, ch, cs), ba = gaussBlur(dsa.data, cw, ch, cs), bar = gaussBlur(dsar.data, cw, ch, cs), bb = gaussBlur(dsb.data, cw, ch, cs), bbr = gaussBlur(dsbr.data, cw, ch, cs);
  const cE = new Float32Array(cw * ch); for (let i = 0; i < cw * ch; i++) cE[i] = de2000(bL[i], ba[i], bb[i], bLr[i], bar[i], bbr[i]);
  const pk = P.palette.k, stride = P.palette.stride, ptsT = [], ptsR = [];
  for (let y = 0; y < H; y += stride) for (let x = 0; x < W; x += stride) { const i = y * W + x; ptsT.push(labT.L[i], labT.a[i], labT.b[i]); ptsR.push(labR.L[i], labR.a[i], labR.b[i]); }
  const PT = Float32Array.from(ptsT), PR = Float32Array.from(ptsR);
  const cenT = kmeans(PT, pk), cenR = kmeans(PR, pk);
  const share = (pts) => { const s = new Array(pk).fill(0), n = pts.length / 3; for (let i = 0; i < n; i++) { let b = 0, bd = Infinity; for (let j = 0; j < pk; j++) { const d = (pts[3 * i] - cenT[j][0]) ** 2 + (pts[3 * i + 1] - cenT[j][1]) ** 2 + (pts[3 * i + 2] - cenT[j][2]) ** 2; if (d < bd) { bd = d; b = j; } } s[b]++; } return s.map((v) => v / n); };
  const shT = share(PT), shR = share(PR);
  const labToRgb = (L, a, b) => { // inverse via search-free formula
    const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200, inv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
    const X = inv(fx) * 0.95047, Y = inv(fy), Z = inv(fz) * 1.08883;
    const lin = [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z];
    return lin.map((v) => Math.round(255 * clamp01(v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055)));
  };
  const palT = cenT.map((c, j) => ({ rgb: labToRgb(...c), lab: c, shareT: shT[j], shareR: shR[j] })).sort((a, b) => b.shareT - a.shareT);
  const nearest = (c) => { let b = Infinity, bi = 0; cenR.forEach((r, j) => { const d = de2000(c[0], c[1], c[2], r[0], r[1], r[2]); if (d < b) { b = d; bi = j; } }); return { d: b, rgb: labToRgb(...cenR[bi]) }; };
  for (const p of palT) { const n = nearest(p.lab); p.nearestResultDE = n.d; p.nearestResultRgb = n.rgb; }
  const coarse = {
    blurDeltaEMean: mean(cE), blurDeltaEP95: percentile(cE, 95),
    paletteShareTV: 0.5 * palT.reduce((s, p) => s + Math.abs(p.shareT - p.shareR), 0),
    paletteMatchDE: palT.reduce((s, p) => s + p.shareT * p.nearestResultDE, 0),
  };
  {
    const img = newImg(W, H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = cE[Math.min(ch - 1, (y / F) | 0) * cw + Math.min(cw - 1, (x / F) | 0)], c = heat(v / 15); put(img, x, y, c); }
    // palette strips: top row target shares, bottom row result colours (nearest) with result share width
    let x0 = 0; for (const p of palT) { const w = Math.max(2, Math.round(p.shareT * W)); rect(img, x0, H - 64, w, 30, p.rgb); x0 += w; }
    rect(img, 0, H - 34, W, 4, [255, 255, 255]);
    x0 = 0; for (const p of palT) { const w = Math.max(2, Math.round(p.shareR * W)); rect(img, x0, H - 30, w, 30, p.rgb); x0 += w; }
    images['5-coarse'] = img;
  }

  // ---- 8x10 grid ----
  const GR = P.grid.rows, GC = P.grid.cols, cwid = W / GC, chei = H / GR, cells = [];
  const matchedMask = (m, d) => (i) => m[i] && !d[i];
  void matchedMask;
  for (let r = 0; r < GR; r++) for (let c = 0; c < GC; c++) {
    const x0 = Math.round(c * cwid), x1 = Math.round((c + 1) * cwid), y0 = Math.round(r * chei), y1 = Math.round((r + 1) * chei);
    let n = 0, sE = 0, sL = 0, sC = 0, et = 0, er = 0, eu = 0, lt2 = 0, lr2 = 0;
    const st = [0, 0, 0], sr = [0, 0, 0];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * W + x; n++; sE += dE[i]; sL += Math.abs(dL[i]); sC += dC[i];
      if (Mt[i]) et++; if (Mr[i]) er++; if (tOnly[i] || rOnly[i]) eu++;
      lt2 += lapT[i] * lapT[i]; lr2 += lapR[i] * lapR[i];
      for (let k = 0; k < 3; k++) { st[k] += tc[k][i]; sr[k] += rc[k][i]; }
    }
    const tRgb = st.map((v) => v / n), rRgb = sr.map((v) => v / n);
    const cell = {
      row: r + 1, col: c + 1, deltaE: sE / n, absDL: sL / n, deltaAB: sC / n,
      edgeMismatch: et + er >= 20 ? eu / (et + er) : 0, sharpRatio: (lr2 + n * (2 / 255) ** 2) / (lt2 + n * (2 / 255) ** 2),
      targetRgb: tRgb.map(Math.round), resultRgb: rRgb.map(Math.round),
    };
    const sev = {
      brightness: cell.absDL / LT.brightness.maxMeanAbsL, hue: cell.deltaAB / LT.hue.maxMeanDeltaAB,
      edges: cell.edgeMismatch / LT.edges.cellMaxMismatch,
      sharpness: Math.max(cell.sharpRatio < 1 ? 1 / Math.max(cell.sharpRatio, 1e-3) : cell.sharpRatio, 1) / LT.sharpness.cellMaxRatio,
    };
    cell.dominant = Object.entries(sev).sort((a, b) => b[1] - a[1])[0][0];
    cell.score = cell.deltaE;
    cells.push(cell);
  }
  const worst = [...cells].sort((a, b) => b.deltaE - a.deltaE).slice(0, 3);
  {
    const img = newImg(W, H);
    for (const cl of cells) {
      const x0 = Math.round((cl.col - 1) * cwid), y0 = Math.round((cl.row - 1) * chei);
      rect(img, x0, y0, Math.round(cwid), Math.round(chei), heat(cl.deltaE / 8));
      const lbl = cl.deltaE.toFixed(1);
      text(img, lbl, x0 + 8, y0 + 8, 4, cl.deltaE > 4 ? [0, 0, 0] : [255, 255, 255]);
      rect(img, x0, y0, Math.round(cwid), 1, [30, 30, 30]); rect(img, x0, y0, 1, Math.round(chei), [30, 30, 30]);
    }
    worst.forEach((cl) => { const x0 = Math.round((cl.col - 1) * cwid), y0 = Math.round((cl.row - 1) * chei), w = Math.round(cwid), h = Math.round(chei); for (let t = 0; t < 4; t++) { rect(img, x0 + t, y0 + t, w - 2 * t, 1, [0, 255, 255]); rect(img, x0 + t, y0 + h - 1 - t, w - 2 * t, 1, [0, 255, 255]); rect(img, x0 + t, y0 + t, 1, h - 2 * t, [0, 255, 255]); rect(img, x0 + w - 1 - t, y0 + t, 1, h - 2 * t, [0, 255, 255]); } });
    images['6-grid'] = img;
  }

  // ---- layer table with severity ----
  const sevMin = (v, lim) => (v > 0 ? lim / v : Infinity), sevMax = (v, lim) => v / lim;
  const layerDefs = [
    { id: 'edges', key: '1-edges', name: '윤곽', score: { edgeIoU: metrics.edgeIoU, recall: edgeRecall, precision: edgePrecision, targetEdgePx: cntT, resultEdgePx: cntR },
      sev: [sevMin(metrics.edgeIoU, LT.edges.minIoU)] },
    { id: 'brightness', key: '2-brightness', name: '밝기', score: bright,
      sev: [sevMax(bright.meanAbsL, LT.brightness.maxMeanAbsL), sevMin(bright.highlightIoU, LT.brightness.minHighlightIoU), sevMin(bright.shadowIoU, LT.brightness.minShadowIoU)] },
    { id: 'hue', key: '3-hue', name: '색조', score: hue,
      sev: [sevMax(hue.meanDeltaAB, LT.hue.maxMeanDeltaAB), sevMax(hue.p95DeltaAB, LT.hue.maxP95DeltaAB)] },
    { id: 'sharpness', key: '4-sharpness', name: '선명도·질감', score: sharp,
      sev: [sharp.lapVarRatio < 1 ? sevMin(sharp.lapVarRatio, LT.sharpness.minLapVarRatio) : sevMax(sharp.lapVarRatio, LT.sharpness.maxLapVarRatio), sevMin(sharp.acutanceRatio, LT.sharpness.minAcutanceRatio)] },
    { id: 'coarse', key: '5-coarse', name: '큰 덩어리', score: { ...coarse, palette: palT.map((p) => ({ rgb: p.rgb, name: colorName(...p.rgb), shareTarget: fmt(p.shareT, 3), shareResult: fmt(p.shareR, 3), nearestResultDE: fmt(p.nearestResultDE, 2) })) },
      sev: [sevMax(coarse.blurDeltaEMean, LT.coarse.maxBlurDeltaE), sevMax(coarse.blurDeltaEP95, LT.coarse.maxBlurDeltaEP95), sevMax(coarse.paletteShareTV, LT.coarse.maxPaletteShareTV), sevMax(coarse.paletteMatchDE, LT.coarse.maxPaletteMatchDE)] },
  ];
  for (const l of layerDefs) { l.severity = Math.max(...l.sev); l.pass = l.severity <= 1; }
  const ranked = [...layerDefs].sort((a, b) => b.severity - a.severity);

  out.metrics = metrics;
  out.layerDefs = layerDefs;
  out.ranked = ranked.map((l) => l.id);
  out.cells = cells;
  out.worstCells = worst.map((c) => ({ row: c.row, col: c.col, deltaE: fmt(c.deltaE, 2), dominant: c.dominant }));
  out.edgeParams = { hi: fmt(hi, 4), lo: fmt(lo, 4) };
  return { out, images };
}
