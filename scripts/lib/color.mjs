// sRGB -> CIE Lab (D65), CIEDE2000, rough Korean colour names. Pure JS, no deps.
const LIN = new Float64Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);

export function rgbToLab1(r, g, b) {
  const lr = LIN[r | 0], lg = LIN[g | 0], lb = LIN[b | 0];
  const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** RGBA bytes -> {L,a,b} Float32Arrays */
export function rgbaToLab(data, n) {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = rgbToLab1(data[p], data[p + 1], data[p + 2]);
    L[i] = v[0]; A[i] = v[1]; B[i] = v[2];
  }
  return { L, a: A, b: B };
}

const P7 = 6103515625; // 25^7
export function de2000(L1, a1, b1, L2, a2, b2) {
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cb7 = ((C1 + C2) / 2) ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cb7 / (Cb7 + P7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
  let h1p = C1p === 0 ? 0 : Math.atan2(b1, a1p); if (h1p < 0) h1p += 2 * Math.PI;
  let h2p = C2p === 0 ? 0 : Math.atan2(b2, a2p); if (h2p < 0) h2p += 2 * Math.PI;
  const dLp = L2 - L1, dCp = C2p - C1p, cc = C1p * C2p;
  let dhp = 0;
  if (cc !== 0) { dhp = h2p - h1p; if (dhp > Math.PI) dhp -= 2 * Math.PI; else if (dhp < -Math.PI) dhp += 2 * Math.PI; }
  const dHp = 2 * Math.sqrt(cc) * Math.sin(dhp / 2);
  const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
  let hbp;
  if (cc === 0) hbp = h1p + h2p;
  else if (Math.abs(h1p - h2p) <= Math.PI) hbp = (h1p + h2p) / 2;
  else if (h1p + h2p < 2 * Math.PI) hbp = (h1p + h2p + 2 * Math.PI) / 2;
  else hbp = (h1p + h2p - 2 * Math.PI) / 2;
  const T = 1 - 0.17 * Math.cos(hbp - Math.PI / 6) + 0.24 * Math.cos(2 * hbp) + 0.32 * Math.cos(3 * hbp + Math.PI / 30) - 0.2 * Math.cos(4 * hbp - (63 * Math.PI) / 180);
  const dTheta = (Math.PI / 6) * Math.exp(-(((((hbp * 180) / Math.PI) - 275) / 25) ** 2));
  const Cbp7 = Cbp ** 7;
  const Rc = 2 * Math.sqrt(Cbp7 / (Cbp7 + P7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dTheta) * Rc;
  const x = dLp / Sl, y = dCp / Sc, z = dHp / Sh;
  return Math.sqrt(Math.max(0, x * x + y * y + z * z + Rt * y * z));
}

/** Korean colour name from sRGB bytes (rough, for hints only). */
export function colorName(r, g, b) {
  const [L, a, bb] = rgbToLab1(r, g, b);
  const C = Math.hypot(a, bb);
  let h = (Math.atan2(bb, a) * 180) / Math.PI; if (h < 0) h += 360;
  if (C < 9) return L < 18 ? '검정' : L < 45 ? '짙은 회색' : L < 75 ? '회색' : '흰색';
  const dark = L < 30, mid = L < 55, light = L >= 75;
  if (h < 20 || h >= 340) return dark ? '어두운 적갈색' : light ? '분홍' : '빨강';
  if (h < 25) return dark ? '짙은 갈색' : mid ? '적갈색' : '살구/분홍';
  if (h < 90) {
    if (dark) return '짙은 갈색';
    if (L >= 75 && C < 42) return h >= 70 ? '크림' : '살구색';
    if (C >= 42) return h >= 85 ? '노랑' : L >= 72 ? '밝은 주황' : L >= 55 ? '주황' : '진한 주황/갈색';
    return mid ? '갈색' : '베이지';
  }
  if (h < 160) return dark ? '짙은 녹색' : '연두/녹색';
  if (h < 250) return dark ? '짙은 청록' : light ? '하늘색' : '청록';
  if (h < 300) return dark ? '짙은 남색' : '파랑/보라';
  return dark ? '짙은 자주' : '보라/분홍';
}
