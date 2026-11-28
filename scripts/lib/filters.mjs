// Small image-processing kit on Float32Array planes (row-major). No deps.

export function gaussKernel(sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1); let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

export function gaussBlur(src, w, h, sigma) {
  if (!sigma) return Float32Array.from(src);
  const k = gaussKernel(sigma), r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) { const xx = Math.min(w - 1, Math.max(0, x + i)); s += src[y * w + xx] * k[i + r]; }
    tmp[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) { const yy = Math.min(h - 1, Math.max(0, y + i)); s += tmp[yy * w + x] * k[i + r]; }
    out[y * w + x] = s;
  }
  return out;
}

/** area-average downsample by integer factor f */
export function downsample(src, w, h, f) {
  const w2 = Math.ceil(w / f), h2 = Math.ceil(h / f), out = new Float32Array(w2 * h2);
  for (let y2 = 0; y2 < h2; y2++) for (let x2 = 0; x2 < w2; x2++) {
    let s = 0, n = 0;
    for (let y = y2 * f; y < Math.min(h, y2 * f + f); y++) for (let x = x2 * f; x < Math.min(w, x2 * f + f); x++) { s += src[y * w + x]; n++; }
    out[y2 * w2 + x2] = s / n;
  }
  return { data: out, w: w2, h: h2 };
}

/** valid-region box mean with window k (like uniform_filter then crop) */
export function boxMeanValid(src, w, h, k) {
  const w2 = w - k + 1, h2 = h - k + 1;
  const tmp = new Float64Array(w2 * h), out = new Float64Array(w2 * h2);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = 0; x < k; x++) s += src[y * w + x];
    tmp[y * w2] = s;
    for (let x = 1; x < w2; x++) { s += src[y * w + x + k - 1] - src[y * w + x - 1]; tmp[y * w2 + x] = s; }
  }
  for (let x = 0; x < w2; x++) {
    let s = 0;
    for (let y = 0; y < k; y++) s += tmp[y * w2 + x];
    out[x] = s / (k * k);
    for (let y = 1; y < h2; y++) { s += tmp[(y + k - 1) * w2 + x] - tmp[(y - 1) * w2 + x]; out[y * w2 + x] = s / (k * k); }
  }
  return out;
}

/** SSIM of one channel (skimage defaults: 7x7 uniform window, sample covariance) */
export function ssimChannel(a, b, w, h, range = 255) {
  const k = 7, np = k * k, cov = np / (np - 1);
  const C1 = (0.01 * range) ** 2, C2 = (0.03 * range) ** 2;
  const aa = new Float32Array(w * h), bb = new Float32Array(w * h), ab = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { aa[i] = a[i] * a[i]; bb[i] = b[i] * b[i]; ab[i] = a[i] * b[i]; }
  const ux = boxMeanValid(a, w, h, k), uy = boxMeanValid(b, w, h, k);
  const uxx = boxMeanValid(aa, w, h, k), uyy = boxMeanValid(bb, w, h, k), uxy = boxMeanValid(ab, w, h, k);
  let s = 0; const n = ux.length;
  for (let i = 0; i < n; i++) {
    const vx = cov * (uxx[i] - ux[i] * ux[i]), vy = cov * (uyy[i] - uy[i] * uy[i]), vxy = cov * (uxy[i] - ux[i] * uy[i]);
    s += ((2 * ux[i] * uy[i] + C1) * (2 * vxy + C2)) / ((ux[i] * ux[i] + uy[i] * uy[i] + C1) * (vx + vy + C2));
  }
  return s / n;
}

/** Sobel gradient (kernels /4 => units per pixel). returns {gx,gy,mag} */
export function sobel(src, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  const at = (x, y) => src[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gxx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 4;
    const gyy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 4;
    const i = y * w + x; gx[i] = gxx; gy[i] = gyy; mag[i] = Math.hypot(gxx, gyy);
  }
  return { gx, gy, mag };
}

export function laplacian(src, w, h) {
  const out = new Float32Array(w * h);
  const at = (x, y) => src[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1) - 4 * at(x, y);
  return out;
}

/** Canny-style thin edges: NMS + hysteresis. hi/lo are gradient-magnitude thresholds. */
export function nms(gx, gy, mag, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i]; if (m === 0) continue;
    let ang = (Math.atan2(gy[i], gx[i]) * 180) / Math.PI; if (ang < 0) ang += 180;
    let a, b;
    if (ang < 22.5 || ang >= 157.5) { a = mag[i - 1]; b = mag[i + 1]; }
    else if (ang < 67.5) { a = mag[i - w + 1]; b = mag[i + w - 1]; }
    else if (ang < 112.5) { a = mag[i - w]; b = mag[i + w]; }
    else { a = mag[i - w - 1]; b = mag[i + w + 1]; }
    if (m >= a && m >= b) out[i] = m;
  }
  return out;
}

export function hysteresis(thin, w, h, hi, lo) {
  const mask = new Uint8Array(w * h), stack = [];
  for (let i = 0; i < w * h; i++) if (thin[i] >= hi) { mask[i] = 1; stack.push(i); }
  while (stack.length) {
    const i = stack.pop(), x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx; if (!mask[j] && thin[j] >= lo) { mask[j] = 1; stack.push(j); }
    }
  }
  return mask;
}

/** binary dilation with square radius r (separable max) */
export function dilate(mask, w, h, r) {
  if (!r) return Uint8Array.from(mask);
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0; for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r) && !v; i++) v = mask[y * w + i];
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0; for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r) && !v; j++) v = tmp[j * w + x];
    out[y * w + x] = v;
  }
  return out;
}

export function percentile(arr, p) {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor((p / 100) * (s.length - 1))))];
}
export const mean = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; };
export const variance = (a) => { const m = mean(a); let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - m) ** 2; return s / a.length; };

/** deterministic k-means in Lab. pts: Float32Array [L,a,b,...]; returns centers + counts */
export function kmeans(pts, k, iters = 15) {
  const n = pts.length / 3, c = [];
  let mL = 0, ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { mL += pts[3 * i]; ma += pts[3 * i + 1]; mb += pts[3 * i + 2]; }
  mL /= n; ma /= n; mb /= n;
  let best = 0, bd = Infinity;
  for (let i = 0; i < n; i++) { const d = (pts[3 * i] - mL) ** 2 + (pts[3 * i + 1] - ma) ** 2 + (pts[3 * i + 2] - mb) ** 2; if (d < bd) { bd = d; best = i; } }
  c.push([pts[3 * best], pts[3 * best + 1], pts[3 * best + 2]]);
  const dmin = new Float64Array(n).fill(Infinity);
  while (c.length < k) {
    const last = c[c.length - 1]; let far = 0, fd = -1;
    for (let i = 0; i < n; i++) {
      const d = (pts[3 * i] - last[0]) ** 2 + (pts[3 * i + 1] - last[1]) ** 2 + (pts[3 * i + 2] - last[2]) ** 2;
      if (d < dmin[i]) dmin[i] = d; if (dmin[i] > fd) { fd = dmin[i]; far = i; }
    }
    c.push([pts[3 * far], pts[3 * far + 1], pts[3 * far + 2]]);
  }
  const assign = new Int32Array(n);
  for (let it = 0; it < iters; it++) {
    const sum = c.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let bi = 0, bdd = Infinity;
      for (let j = 0; j < k; j++) { const d = (pts[3 * i] - c[j][0]) ** 2 + (pts[3 * i + 1] - c[j][1]) ** 2 + (pts[3 * i + 2] - c[j][2]) ** 2; if (d < bdd) { bdd = d; bi = j; } }
      assign[i] = bi; const s = sum[bi]; s[0] += pts[3 * i]; s[1] += pts[3 * i + 1]; s[2] += pts[3 * i + 2]; s[3]++;
    }
    for (let j = 0; j < k; j++) if (sum[j][3]) c[j] = [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]];
  }
  return c;
}
