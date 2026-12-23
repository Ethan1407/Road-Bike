// 貝茲曲線工具：曲線以「3n+1 個點」表示（P0, C1, C2, P1, C1, C2, P2, …），封閉路徑最後一點等於第一點
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const mul = (a, k) => [a[0] * k, a[1] * k];
export const len = (a) => Math.hypot(a[0], a[1]);
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
export const perp = (a) => [-a[1], a[0]];          // 左側法線（+90°）

export const segCount = (c) => (c.length - 1) / 3;
export const isAnchor = (i) => i % 3 === 0;

export function evalSeg(c, s, t) {
  const [p0, p1, p2, p3] = [c[3 * s], c[3 * s + 1], c[3 * s + 2], c[3 * s + 3]];
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

/** 取樣成折線（每段 n 點） */
export function sample(c, n = 24) {
  const out = [];
  for (let s = 0; s < segCount(c); s++) for (let k = 0; k < n; k++) out.push(evalSeg(c, s, k / n));
  out.push(c[c.length - 1]);
  return out;
}

/** 通過各點的平滑曲線（Catmull-Rom → 貝茲）；closed 時首尾相接 */
export function fromPoints(pts, closed = false, tension = 1) {
  const n = pts.length;
  const P = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out = [pts[0]];
  const m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    out.push(add(p1, mul(sub(p2, p0), tension / 6)), sub(p2, mul(sub(p3, p1), tension / 6)), p2);
  }
  return out;
}

/** 直線段組成的折線（手柄放在 1/3、2/3） */
export function polyline(pts, closed = false) {
  const q = closed ? [...pts, pts[0]] : pts;
  const out = [q[0]];
  for (let i = 1; i < q.length; i++) out.push(lerp(q[i - 1], q[i], 1 / 3), lerp(q[i - 1], q[i], 2 / 3), q[i]);
  return out;
}

/** 最接近 p 的位置：{ seg, t, d } */
export function nearest(c, p) {
  let best = { seg: 0, t: 0, d: Infinity };
  for (let s = 0; s < segCount(c); s++) {
    for (let k = 0; k <= 40; k++) {
      const q = evalSeg(c, s, k / 40), d = len(sub(q, p));
      if (d < best.d) best = { seg: s, t: k / 40, d };
    }
  }
  return best;
}

/** de Casteljau 在 (seg, t) 插入錨點；回傳新陣列與新錨點索引 */
export function split(c, s, t) {
  const [p0, p1, p2, p3] = [c[3 * s], c[3 * s + 1], c[3 * s + 2], c[3 * s + 3]];
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), d = lerp(p2, p3, t);
  const e = lerp(a, b, t), f = lerp(b, d, t), g = lerp(e, f, t);
  return { curve: [...c.slice(0, 3 * s + 1), a, e, g, f, d, ...c.slice(3 * s + 3)], index: 3 * s + 3 };
}

/** 刪除錨點 i（保留兩側外手柄）；兩端點或只剩一段時不刪 */
export function removeAnchor(c, i, closed) {
  const segs = segCount(c);
  if (segs <= (closed ? 2 : 1)) return c;
  if (i === 0 || i === c.length - 1) {
    if (!closed) return c;
    // 封閉路徑的起點：把第二個錨點當成新的起點
    const rot = [...c.slice(3, c.length - 1), ...c.slice(0, 4)];
    return removeAnchor(rot, rot.length - 4, true);
  }
  return [...c.slice(0, i - 1), ...c.slice(i + 2)];
}

/** 拖動點 i：錨點連同兩側手柄一起移；手柄則讓對側手柄保持共線（smooth=true） */
export function movePoint(c, i, p, closed, smooth = true) {
  const out = c.map((q) => [...q]);
  const last = c.length - 1;
  const set = (k, q) => { out[k] = q; if (closed && k === 0) out[last] = [...q]; if (closed && k === last) out[0] = [...q]; };
  if (isAnchor(i)) {
    const d = sub(p, c[i]);
    set(i, p);
    const nb = [i - 1, i + 1];
    if (closed && (i === 0 || i === last)) nb.push(1, last - 1);
    for (const k of nb) if (k > 0 && k < last && !isAnchor(k)) out[k] = add(c[k], d);
    return out;
  }
  set(i, p);
  if (!smooth) return out;
  const anchor = i % 3 === 1 ? i - 1 : i + 1;
  let other = i % 3 === 1 ? i - 2 : i + 2;
  if (closed) { if (other < 0) other = last - 1; if (other > last) other = 1; }
  if (other <= 0 || other >= last) return out;
  const A = c[anchor], dir = norm(sub(A, p)), l = len(sub(c[other], A));
  out[other] = add(A, mul(dir, l));
  return out;
}
