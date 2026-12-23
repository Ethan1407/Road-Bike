// 自動描邊（電腦視覺，純前端、不上傳任何東西）：
//   沿預測中心線取樣，每個取樣點往兩側法線方向打一條射線，找出「車架」那一段（前景色塊或成對的邊緣），
//   得到上下緣的距離 → 去除離群值（被輪子、鏈條擋住的地方）→ 局部線性擬合 → 轉成貝茲曲線
import { add, sub, mul, norm, perp, lerp, fromPoints, len } from './bezier.js';

/** 影像前處理：背景色（四周邊框的中位數）、模糊後的亮度（給邊緣模式用） */
export function prepare(img) {
  const { width: W, height: H, data } = img;
  const border = [];
  const push = (x, y) => { const i = (y * W + x) * 4; border.push([data[i], data[i + 1], data[i + 2]]); };
  for (let x = 0; x < W; x += 4) { push(x, 0); push(x, H - 1); }
  for (let y = 0; y < H; y += 4) { push(0, y); push(W - 1, y); }
  const med = (k) => border.map((c) => c[k]).sort((a, b) => a - b)[border.length >> 1];
  const bg = [med(0), med(1), med(2)];
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  const blur = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += lum[(y + dy) * W + x + dx];
    blur[y * W + x] = s / 9;
  }
  return { W, H, data, bg, blur };
}

const inside = (P, x, y) => x >= 0 && y >= 0 && x < P.W && y < P.H;

function fgAt(P, x, y, thr) {
  x |= 0; y |= 0;
  if (!inside(P, x, y)) return false;
  const i = (y * P.W + x) * 4, d = P.data;
  return Math.hypot(d[i] - P.bg[0], d[i + 1] - P.bg[1], d[i + 2] - P.bg[2]) > thr;
}
const lumAt = (P, x, y) => (inside(P, x | 0, y | 0) ? P.blur[(y | 0) * P.W + (x | 0)] : 0);

/** 一條射線：回傳候選的 [lo, hi]（mm，相對中心線、沿法線方向） */
export function probe(P, cal, c, n, def, opt) {
  const R = def.w[1] * 0.75 + 25, step = cal.mmPerPx * 0.75;
  const offs = [], vals = [];
  for (let o = -R; o <= R; o += step) {
    const [x, y] = cal.toPx(add(c, mul(n, o)));
    offs.push(o);
    vals.push(opt.mode === 'edge' ? lumAt(P, x, y) : fgAt(P, x, y, opt.thr) ? 1 : 0);
  }
  const cands = [];
  if (opt.mode === 'edge') {
    // 亮度變化的局部峰值；相鄰兩個峰值之間就是候選段
    const g = vals.map((v, i) => Math.abs((vals[i + 1] ?? v) - (vals[i - 1] ?? v)) / 2);
    const peaks = [];
    for (let i = 1; i < g.length - 1; i++) if (g[i] > opt.edge && g[i] >= g[i - 1] && g[i] >= g[i + 1]) peaks.push(offs[i]);
    for (let i = 0; i < peaks.length; i++) for (let j = i + 1; j < peaks.length; j++) cands.push([peaks[i], peaks[j]]);
  } else {
    let start = null;
    vals.forEach((v, i) => {
      if (v && start === null) start = offs[i];
      if ((!v || i === vals.length - 1) && start !== null) { cands.push([start, offs[i - (v ? 0 : 1)] ?? offs[i]]); start = null; }
    });
  }
  // 間隔很小的兩段合併（反光、貼紙造成的破洞）
  const merged = [];
  for (const c of cands.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (opt.mode !== 'edge' && last && c[0] - last[1] < Math.max(2.5, cal.mmPerPx * 2.5)) last[1] = Math.max(last[1], c[1]);
    else merged.push([...c]);
  }
  let best = null, bestScore = Infinity;
  for (const [lo, hi] of merged) {
    const w = hi - lo;
    if (w < def.w[0] || w > def.w[1]) continue;
    const score = Math.abs((lo + hi) / 2) + (lo <= 0 && hi >= 0 ? 0 : 15);   // 包含預測中心的優先
    if (score < bestScore) { bestScore = score; best = [lo, hi]; }
  }
  if (best || opt.mode === 'edge') return best;
  // 只有一側可信：管件和相鄰管件／零件連成一大片時，離預測中心近、且在合理距離內的那一側仍然是真的邊
  const wide = merged.find(([lo, hi]) => lo <= 0 && hi >= 0 && hi - lo > def.w[1]);
  if (!wide) return null;
  const lim = def.w[1] * 0.6, clipped = (o) => Math.abs(Math.abs(o) - R) < step * 2;
  const lo = Math.abs(wide[0]) <= lim && !clipped(wide[0]) ? wide[0] : null;
  const hi = Math.abs(wide[1]) <= lim && !clipped(wide[1]) ? wide[1] : null;
  return lo === null && hi === null ? null : [lo, hi];
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

/** 去除離群值：和鄰近中位數差太多的取樣丟掉 */
function clean(ts, vs, tol) {
  const ok = vs.map((v) => v !== null);
  const valid = vs.filter((v) => v !== null);
  if (valid.length < 4) return ok.map(() => false);
  const res = vs.map((v, i) => {
    if (v === null) return null;
    const near = [];
    for (let j = Math.max(0, i - 3); j <= Math.min(vs.length - 1, i + 3); j++) if (vs[j] !== null) near.push(vs[j]);
    return v - median(near);
  });
  const mad = median(res.filter((r) => r !== null).map(Math.abs)) * 1.48;
  return res.map((r) => r !== null && Math.abs(r) <= Math.max(tol, 3 * mad));
}

/** 在 t 附近做加權線性擬合（範圍外用端點值，不外插） */
function localFit(ts, vs, keep, t, t0, t1) {
  const tc = Math.min(t1, Math.max(t0, t));
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  ts.forEach((ti, i) => {
    if (!keep[i]) return;
    const w = Math.exp(-(((ti - tc) / 0.12) ** 2));
    sw += w; sx += w * ti; sy += w * vs[i]; sxx += w * ti * ti; sxy += w * ti * vs[i];
  });
  if (sw < 1e-6) return null;
  const den = sw * sxx - sx * sx;
  const b = Math.abs(den) < 1e-9 ? 0 : (sw * sxy - sx * sy) / den;
  return (sy - b * sx) / sw + b * tc;
}

/**
 * 自動描一根管件：回傳 { upper, lower, quality }（mm 貝茲），找不到足夠的邊回傳 null
 * occ：被遮住的圓形區域（mm）
 */
export function traceTube(P, cal, def, occ, opt) {
  const d = norm(sub(def.b, def.a)), n = perp(d);
  const N = 48, ts = [], lo = [], hi = [];
  for (let k = 0; k <= N; k++) {
    const t = def.t[0] + ((def.t[1] - def.t[0]) * k) / N;
    const c = lerp(def.a, def.b, t);
    ts.push(t);
    const hidden = occ.some((o) => len(sub(c, o.c)) < o.r);
    const r = hidden ? null : probe(P, cal, c, n, def, opt);
    lo.push(r ? r[0] : null); hi.push(r ? r[1] : null);   // 單側結果時另一側是 null
  }
  const tol = Math.max(1.5, cal.mmPerPx * 1.6);                 // 至少容許一個多像素的抖動
  const kl = clean(ts, lo, tol), kh = clean(ts, hi, tol);
  const ql = kl.filter(Boolean).length / ts.length, qh = kh.filter(Boolean).length / ts.length;
  if (Math.max(ql, qh) < 0.2) return null;
  const anchorsT = [0, 0.25, 0.5, 0.75, 1];
  const depth = def.depth ?? 30;
  const offsets = (vs, keep, q, other, otherKeep, side) => anchorsT.map((t) => {
    if (q >= 0.15) { const v = localFit(ts, vs.map((x) => x ?? 0), keep, t, def.t[0], def.t[1]); if (v !== null) return v; }
    // 這一側資料不足：用另一側往內推一個預設管徑
    const o = localFit(ts, other.map((x) => x ?? 0), otherKeep, t, def.t[0], def.t[1]);
    return o === null ? (side * depth) / 2 : o - side * depth;
  });
  const up = offsets(hi, kh, qh, lo, kl, 1), dn = offsets(lo, kl, ql, hi, kh, -1);
  const mk = (offs) => fromPoints(anchorsT.map((t, i) => add(lerp(def.a, def.b, t), mul(n, offs[i]))));
  return { upper: mk(up), lower: mk(dn), quality: (ql + qh) / 2 };
}
