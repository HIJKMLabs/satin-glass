// Layered diff analysis: edges / brightness / hue / sharpness / coarse + 8x10 grid.
// Pure JS (no deps beyond what diff.mjs already uses). Input: two RGBA byte arrays of equal size.
import { PNG } from 'pngjs';
import { rgbaToLab, rgbToLab1, de2000, colorName } from './color.mjs';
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

// ---------- naming ----------
const COL = ['왼쪽', '가운데', '오른쪽'], ROW = ['위', '가운데', '아래'];
export const regionName = (r, c) => (r === 1 && c === 1 ? '가운데' : r === 1 ? `${COL[c]} 가운데` : c === 1 ? `${ROW[r]} 가운데` : `${COL[c]} ${ROW[r]}`);
function dirWord(dx, dy) {
  const ax = Math.abs(dx), ay = Math.abs(dy), out = [];
  if (ay > ax * 0.5) out.push(dy > 0 ? '아래쪽' : '위쪽');
  if (ax > ay * 0.5) out.push(dx > 0 ? '오른쪽' : '왼쪽');
  return out.join('·') || '제자리';
}
const reg3 = (x, y, W, H) => regionName(Math.min(2, Math.floor((y / H) * 3)), Math.min(2, Math.floor((x / W) * 3)));
const rgbStr = (c) => `(${c.map((v) => Math.round(v)).join(',')})`;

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
  const dE = new Float32Array(N); let big = 0;
  for (let i = 0; i < N; i++) {
    dE[i] = de2000(labT.L[i], labT.a[i], labT.b[i], labR.L[i], labR.a[i], labR.b[i]);
    if (Math.max(Math.abs(tc[0][i] - rc[0][i]), Math.abs(tc[1][i] - rc[1][i]), Math.abs(tc[2][i] - rc[2][i])) > cfg.gates.bigDiff.channelDelta) big++;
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
  // direction hints per 3x3 region
  const edgeHints = [];
  {
    const R9 = Array.from({ length: 9 }, () => ({ t: [0, 0, 0], r: [0, 0, 0] }));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, k = Math.min(2, Math.floor((y / H) * 3)) * 3 + Math.min(2, Math.floor((x / W) * 3));
      if (tOnly[i]) { const s = R9[k].t; s[0]++; s[1] += x; s[2] += y; }
      if (rOnly[i]) { const s = R9[k].r; s[0]++; s[1] += x; s[2] += y; }
    }
    const rows = R9.map((s, k) => ({ k, nt: s.t[0], nr: s.r[0], cT: [s.t[1] / (s.t[0] || 1), s.t[2] / (s.t[0] || 1)], cR: [s.r[1] / (s.r[0] || 1), s.r[2] / (s.r[0] || 1)] }))
      .sort((a, b) => b.nt + b.nr - (a.nt + a.nr));
    const c0 = [W / 2, H / 2];
    for (const s of rows.slice(0, 3)) {
      if (s.nt + s.nr < 60) continue;
      const name = regionName(Math.floor(s.k / 3), s.k % 3);
      if (s.nt >= 40 && s.nr >= 40 && Math.min(s.nt, s.nr) / Math.max(s.nt, s.nr) >= 0.3) {
        const dx = s.cR[0] - s.cT[0], dy = s.cR[1] - s.cT[1], dist = Math.hypot(dx, dy);
        const outward = Math.hypot(s.cR[0] - c0[0], s.cR[1] - c0[1]) > Math.hypot(s.cT[0] - c0[0], s.cT[1] - c0[1]);
        edgeHints.push(`${name} 윤곽: 결과 선이 타겟보다 ${outward ? '바깥쪽' : '안쪽'}(${dirWord(dx, dy)}으로 약 ${Math.round(dist)}px)에 있어요 (타겟 ${s.nt}px/결과 ${s.nr}px 어긋남).`);
      } else if (s.nt > s.nr) edgeHints.push(`${name}: 타겟에만 있는 선·경계가 ${s.nt}px(빨강) — 결과에서 사라졌거나 너무 흐려요.`);
      else edgeHints.push(`${name}: 결과에만 있는 선이 ${s.nr}px(파랑) — 불필요한 경계·글자 윤곽을 줄여요.`);
    }
    if (cntR < cntT * 0.6) edgeHints.push(`결과의 윤곽 수가 타겟의 ${Math.round((cntR / cntT) * 100)}%뿐이에요 — 전체가 블러로 뭉개져 있어요.`);
    if (!edgeHints.length) edgeHints.push('윤곽이 타겟과 잘 맞아요.');
  }

  // ---- brightness (Lab L only) ----
  const dL = new Float32Array(N); let sumAbsL = 0, sumL = 0;
  for (let i = 0; i < N; i++) { dL[i] = labR.L[i] - labT.L[i]; sumAbsL += Math.abs(dL[i]); sumL += dL[i]; }
  const Ls = { t: gaussBlur(labT.L, W, H, 2), r: gaussBlur(labR.L, W, H, 2) };
  const pHiT = percentile(Ls.t, 90), pHiR = percentile(Ls.r, 90), pLoT = percentile(Ls.t, 10), pLoR = percentile(Ls.r, 10);
  const regionStats = (mask) => { let n = 0, sx = 0, sy = 0; for (let i = 0; i < N; i++) if (mask[i]) { n++; sx += i % W; sy += (i / W) | 0; } return { n, c: n ? [sx / n, sy / n] : [W / 2, H / 2] }; };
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
  const brightHints = [];
  {
    if (Math.abs(bright.biasL) > 1) brightHints.push(`전체 밝기: 결과가 타겟보다 평균 ΔL ${fmt(bright.biasL, 1)}만큼 ${bright.biasL > 0 ? '밝아요(빨강 우세)' : '어두워요(파랑 우세)'}.`);
    const R9 = Array.from({ length: 9 }, () => [0, 0]);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const k = Math.min(2, Math.floor((y / H) * 3)) * 3 + Math.min(2, Math.floor((x / W) * 3)); R9[k][0] += dL[y * W + x]; R9[k][1]++; }
    const m9 = R9.map((s, k) => ({ k, v: s[0] / s[1] })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    for (const s of m9.slice(0, 2)) if (Math.abs(s.v) >= 3) brightHints.push(`${regionName(Math.floor(s.k / 3), s.k % 3)}: 결과가 타겟보다 ${s.v > 0 ? '밝아요' : '어두워요'} (평균 ΔL ${fmt(s.v, 1)}).`);
    const hs = [['하이라이트(상위 10%)', hT, hR, bright.highlightIoU, LT.brightness.minHighlightIoU], ['그림자(하위 10%)', sTm, sRm, bright.shadowIoU, LT.brightness.minShadowIoU]];
    for (const [nm, a, b, v, lim] of hs) {
      if (v >= lim) continue;
      const A = regionStats(a), B = regionStats(b), dx = B.c[0] - A.c[0], dy = B.c[1] - A.c[1];
      brightHints.push(`${nm} 위치가 어긋나요(IoU ${fmt(v)}): 타겟 ${reg3(A.c[0], A.c[1], W, H)}(${Math.round(A.c[0])},${Math.round(A.c[1])}) → 결과 ${reg3(B.c[0], B.c[1], W, H)}(${Math.round(B.c[0])},${Math.round(B.c[1])}), 결과가 ${dirWord(dx, dy)}으로 치우쳤어요.`);
    }
    if (Math.abs(pHiT - pHiR) > 3) brightHints.push(`하이라이트 밝기 L ${fmt(pHiT, 0)}(타겟) vs ${fmt(pHiR, 0)}(결과).`);
    if (Math.abs(pLoT - pLoR) > 3) brightHints.push(`그림자 밝기 L ${fmt(pLoT, 0)}(타겟) vs ${fmt(pLoR, 0)}(결과) — ${pLoR < pLoT ? '결과 그림자가 너무 짙어요' : '결과 그림자가 너무 옅어요'}.`);
    if (!brightHints.length) brightHints.push('밝기 분포가 타겟과 잘 맞아요.');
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

  // ---- hue / sharpness / coarse hints (need cells + palette) ----
  const cellName = (cl) => `${cl.row}행 ${cl.col}열(${reg3((cl.col - 0.5) * cwid, (cl.row - 0.5) * chei, W, H)})`;
  const hueHints = [];
  {
    // hotspots: 17x17 windows (stride 12) ranked by a,b distance of the window MEAN colours (lightness ignored)
    const HW = 8, cand = [];
    const win = (c, cx, cy) => { let n = 0; const sm = [0, 0, 0]; for (let y = cy - HW; y <= cy + HW; y++) for (let x = cx - HW; x <= cx + HW; x++) { n++; for (let k = 0; k < 3; k++) sm[k] += c[k][y * W + x]; } return sm.map((v) => Math.round(v / n)); };
    for (let y = HW; y < H - HW; y += 12) for (let x = HW; x < W - HW; x += 12) {
      const ct = win(tc, x, y), cr = win(rc, x, y), lt = rgbToLab1(...ct), lr = rgbToLab1(...cr);
      cand.push({ x, y, ct, cr, da: lr[1] - lt[1], db: lr[2] - lt[2], d: Math.hypot(lr[1] - lt[1], lr[2] - lt[2]) });
    }
    cand.sort((p, q) => q.d - p.d);
    const used = [];
    for (const c of cand) {
      if (used.length >= 4 || c.d < LT.hue.hotspotDeltaAB) break;
      if (used.some((u) => Math.hypot(u.x - c.x, u.y - c.y) < 70)) continue;
      used.push(c);
      const tips = [];
      if (Math.abs(c.da) >= 3) tips.push(c.da > 0 ? '더 붉어요' : '덜 붉어요(초록 쪽)');
      if (Math.abs(c.db) >= 3) tips.push(c.db > 0 ? '더 노래요' : '덜 노래요(파랑 쪽)');
      const nt = colorName(...c.ct), nr = colorName(...c.cr);
      hueHints.push(`${reg3(c.x, c.y, W, H)}(${c.x},${c.y}) 근처: 타겟 ${nt} ${rgbStr(c.ct)} / 결과 ${nr} ${rgbStr(c.cr)}${tips.length ? ' — 결과가 ' + tips.join(', ') : ''}.`);
    }
  }
  if (Math.abs(hue.chromaBias) > 2) hueHints.push(`전체 채도: 결과가 타겟보다 ${hue.chromaBias > 0 ? '진해요(채도 높음)' : '탁해요(채도 낮음)'} (평균 ΔC ${fmt(hue.chromaBias, 1)}).`);
  if (!hueHints.length) hueHints.push('색조가 타겟과 잘 맞아요.');

  const sharpHints = [];
  if (sharp.lapVarRatio < LT.sharpness.minLapVarRatio) sharpHints.push(`결과가 타겟보다 흐려요(라플라시안 분산 ${fmt(sharp.lapVarRatio)}배): 블러로 뭉개지 말고, 질감(그레인·미세 명암)을 살리고 번짐은 필요한 곳만 써요.${sharp.acutanceRatio >= LT.sharpness.minAcutanceRatio ? ` (가장 뚜렷한 경계는 타겟의 ${Math.round(sharp.acutanceRatio * 100)}%로 비슷하니 부족한 건 미세 질감이에요.)` : ''}`);
  if (sharp.acutanceRatio < LT.sharpness.minAcutanceRatio) sharpHints.push(`가장 뚜렷한 경계의 기울기가 타겟의 ${Math.round(sharp.acutanceRatio * 100)}%예요 — 카드 가장자리·글자에 걸린 filter:blur를 줄여요.`);
  if (sharp.lapVarRatio > LT.sharpness.maxLapVarRatio) sharpHints.push(`결과가 타겟보다 더 날카롭거나 거칠어요(${fmt(sharp.lapVarRatio)}배): 그레인(feTurbulence) 세기를 낮추거나 경계에 약간의 번짐을 줘요.`);
  [...cells].sort((a, b) => a.sharpRatio - b.sharpRatio).slice(0, 2).forEach((cl) => { if (cl.sharpRatio < LT.sharpness.minLapVarRatio * 0.7) sharpHints.push(`${cellName(cl)}: 질감·윤곽 에너지가 타겟의 ${Math.round(cl.sharpRatio * 100)}%예요(가장 흐린 구역).`); });
  if (!sharpHints.length) sharpHints.push('선명도·질감이 타겟과 잘 맞아요.');

  const coarseHints = [];
  [...palT].sort((a, b) => Math.abs(b.shareT - b.shareR) - Math.abs(a.shareT - a.shareR)).slice(0, 2).forEach((p) => {
    if (Math.abs(p.shareT - p.shareR) >= 0.04) coarseHints.push(`팔레트 ${colorName(...p.rgb)} ${rgbStr(p.rgb)}: 타겟 ${Math.round(p.shareT * 100)}% vs 결과 ${Math.round(p.shareR * 100)}% — 이 색 면적을 ${p.shareR < p.shareT ? '늘려요' : '줄여요'}.`);
  });
  palT.filter((p) => p.nearestResultDE > LT.coarse.missingColorDE && p.shareT >= 0.03).slice(0, 2).forEach((p) => coarseHints.push(`타겟의 ${colorName(...p.rgb)} ${rgbStr(p.rgb)}(${Math.round(p.shareT * 100)}%)이 결과에 없어요 — 가장 가까운 결과색은 ${colorName(...p.nearestResultRgb)} ${rgbStr(p.nearestResultRgb)} (ΔE ${fmt(p.nearestResultDE, 1)}).`));
  if (coarse.blurDeltaEMean > LT.coarse.maxBlurDeltaE) coarseHints.push(`큰 덩어리 색 분포가 어긋나요(블러 후 ΔE 평균 ${fmt(coarse.blurDeltaEMean, 1)}) — 그라데이션 색 정지점과 위치를 먼저 맞춰요.`);
  if (!coarseHints.length) coarseHints.push('큰 덩어리 색·비율이 타겟과 잘 맞아요.');

  // ---- layer table with severity ----
  const sevMin = (v, lim) => (v > 0 ? lim / v : Infinity), sevMax = (v, lim) => v / lim;
  const layerDefs = [
    { id: 'edges', key: '1-edges', name: '윤곽', score: { edgeIoU: metrics.edgeIoU, recall: edgeRecall, precision: edgePrecision, targetEdgePx: cntT, resultEdgePx: cntR },
      sev: [sevMin(metrics.edgeIoU, LT.edges.minIoU)], hints: edgeHints, legend: '빨강=타겟에만 있는 선 / 파랑=결과에만 있는 선 / 회색=일치' },
    { id: 'brightness', key: '2-brightness', name: '밝기', score: bright,
      sev: [sevMax(bright.meanAbsL, LT.brightness.maxMeanAbsL), sevMin(bright.highlightIoU, LT.brightness.minHighlightIoU), sevMin(bright.shadowIoU, LT.brightness.minShadowIoU)], hints: brightHints, legend: '빨강=결과가 더 밝음 / 파랑=결과가 더 어두움' },
    { id: 'hue', key: '3-hue', name: '색조', score: hue,
      sev: [sevMax(hue.meanDeltaAB, LT.hue.maxMeanDeltaAB), sevMax(hue.p95DeltaAB, LT.hue.maxP95DeltaAB)], hints: hueHints, legend: '밝을수록 a,b 색 차이가 큼(밝기 제외)' },
    { id: 'sharpness', key: '4-sharpness', name: '선명도·질감', score: sharp,
      sev: [sharp.lapVarRatio < 1 ? sevMin(sharp.lapVarRatio, LT.sharpness.minLapVarRatio) : sevMax(sharp.lapVarRatio, LT.sharpness.maxLapVarRatio), sevMin(sharp.acutanceRatio, LT.sharpness.minAcutanceRatio)], hints: sharpHints, legend: '빨강=타겟에만 있는 질감·경계 에너지 / 파랑=결과에만 있음' },
    { id: 'coarse', key: '5-coarse', name: '큰 덩어리', score: { ...coarse, palette: palT.map((p) => ({ rgb: p.rgb, name: colorName(...p.rgb), shareTarget: fmt(p.shareT, 3), shareResult: fmt(p.shareR, 3), nearestResultDE: fmt(p.nearestResultDE, 2) })) },
      sev: [sevMax(coarse.blurDeltaEMean, LT.coarse.maxBlurDeltaE), sevMax(coarse.blurDeltaEP95, LT.coarse.maxBlurDeltaEP95), sevMax(coarse.paletteShareTV, LT.coarse.maxPaletteShareTV), sevMax(coarse.paletteMatchDE, LT.coarse.maxPaletteMatchDE)], hints: coarseHints, legend: '밝을수록 큰 덩어리 ΔE가 큼 / 아래 띠: 위=타겟 팔레트, 아래=결과 면적' },
  ];
  for (const l of layerDefs) { l.severity = Math.max(...l.sev); l.pass = l.severity <= 1; if (l.pass) l.hints = [`${l.name} 층은 기준 안이에요 (기준 대비 ${fmt(l.severity, 2)}배).`]; }
  const ranked = [...layerDefs].sort((a, b) => b.severity - a.severity);

  const priorities = [];
  ranked.filter((l) => !l.pass).forEach((l, i) => priorities.push(`${i + 1}순위 ${l.name} 층(기준 대비 ${fmt(l.severity, 1)}배): ${l.hints[0]}`));
  worst.forEach((cl) => priorities.push(`나쁜 구역: ${cellName(cl)} ΔE ${fmt(cl.deltaE, 1)} — 주원인 ${{ brightness: '밝기', hue: '색조', edges: '윤곽', sharpness: '선명도' }[cl.dominant]}.`));

  out.metrics = metrics;
  out.layerDefs = layerDefs;
  out.ranked = ranked.map((l) => l.id);
  out.priorities = priorities;
  out.cells = cells;
  out.worstCells = worst.map((c) => ({ row: c.row, col: c.col, deltaE: fmt(c.deltaE, 2), dominant: c.dominant }));
  out.edgeParams = { hi: fmt(hi, 4), lo: fmt(lo, 4) };
  return { out, images };
}
