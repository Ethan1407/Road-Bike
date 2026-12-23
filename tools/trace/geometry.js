// 由車款幾何算出車架關鍵點（mm，BB 為原點、+x 車頭、+y 上；與 tools/blender/build_frame.py compute_points 相同）
// 以及每個描圖零件的「預測中心線」、搜尋寬度與範本輪廓
import { add, sub, mul, norm, perp, lerp, len, fromPoints, polyline } from './bezier.js';

export function computePoints(size) {
  const g = size.geometry;
  const ha = (g.headAngle * Math.PI) / 180, sa = (g.seatAngle * Math.PI) / 180;
  const rear = [-Math.sqrt(g.chainstay ** 2 - g.bbDrop ** 2), g.bbDrop];
  const htTop = [g.reach, g.stack];
  const steer = [Math.cos(ha), -Math.sin(ha)];          // 沿轉向軸往下
  const steerN = [Math.sin(ha), Math.cos(ha)];          // 轉向軸的前方法線
  const htBot = add(htTop, mul(steer, g.headTube));
  const t = (g.stack - g.bbDrop + Math.cos(ha) * g.forkRake) / Math.sin(ha);
  const front = add(add(htTop, mul(steer, t)), mul(steerN, g.forkRake));
  const seatDir = [-Math.cos(sa), Math.sin(sa)];
  const seatJ = mul(seatDir, g.seatTube - 15);
  const r = size.rider;
  const saddleH = ((r.inseamMin + r.inseamMax) / 2) * 10 * 0.883;
  const postTop = mul(seatDir, saddleH - 45);
  return { g, rear, front, htTop, htBot, steer, steerN, seatDir, seatJ, postTop };
}

export const TIRE_R = 340;   // 700c × 28 輪胎外徑一半（mm），只用來畫參考圓

/**
 * 零件定義：
 *   kind tube    → 描 upper／lower 兩條邊（upper = 由 a 往 b 看的左側）
 *   kind outline → 描一條封閉外輪廓（path）
 *   a,b：預測中心線端點；w：可接受的管徑範圍 [min,max]；t：自動描邊時取樣的區段（避開接點）
 */
export function partDefs(bike, p) {
  const S = bike.shape ?? {}, tri = bike.kind === 'tri' || S.tri;
  const ttA = add(add(p.htTop, mul(p.steer, 24)), mul(p.steerN, -8));
  const dtA = add(p.htTop, mul(p.steer, p.g.headTube * 0.72));
  const ssStart = mul(p.seatDir, (p.g.seatTube - 15) * (S.droppedSeatstay ? (S.seatstayDrop ?? 0.7) : 0.97));
  const defs = {
    headTube: { kind: 'outline', a: add(p.htTop, mul(p.steer, -14)), b: add(p.htBot, mul(p.steer, 14)), w: [30, tri ? 130 : 100], t: [0.1, 0.9], depth: 60 },
    topTube: { kind: 'tube', a: ttA, b: p.seatJ, w: [18, tri ? 110 : 70], t: [0.12, 0.9], depth: 34 },
    downTube: { kind: 'tube', a: dtA, b: [5, 12], w: [30, tri ? 120 : 90], t: [0.1, 0.72], depth: 50 },
    seatTube: { kind: 'tube', a: [0, 0], b: p.seatJ, w: [22, tri ? 120 : 80], t: [0.3, 0.92], depth: 40 },
    seatstay: { kind: 'tube', a: ssStart, b: p.rear, w: [8, 45], t: [0.12, 0.82], depth: 16 },
    chainstay: { kind: 'tube', a: [-20, 8], b: p.rear, w: [10, 50], t: [0.35, 0.82], depth: 22 },
    seatpost: { kind: 'tube', a: p.seatJ, b: p.postTop, w: [18, tri ? 90 : 60], t: [0.15, 0.85], depth: 30 },
    fork: { kind: 'outline', a: add(p.htBot, mul(p.steer, -20)), b: p.front, w: [12, tri ? 110 : 70], t: [0.12, 0.85], depth: 34 },
    bb: { kind: 'outline', template: 'bb' },
    dropout: { kind: 'outline', template: 'dropout' },
    cockpit: { kind: 'outline', template: 'cockpit' },
  };
  if (tri || S.storage) defs.storage = { kind: 'outline', template: 'storage' };
  if (tri) defs.bento = { kind: 'outline', template: 'bento' };
  return defs;
}

/** 照片上通常被遮住的區域（驅動側：大盤、飛輪＋後變、前花鼓）——自動描邊時跳過 */
export function occluders(p) {
  return [
    { c: [0, 0], r: 118 },
    { c: p.rear, r: 72 },
    { c: p.front, r: 38 },
  ];
}

/** 管件範本：中心線 ± 半管徑（自動描邊失敗或沒有照片時的起點） */
export function tubeTemplate(def, depth) {
  const d = norm(sub(def.b, def.a)), n = perp(d);
  const mid = lerp(def.a, def.b, 0.5);
  const edge = (s) => fromPoints([def.a, mid, def.b].map((q) => add(q, mul(n, (s * depth) / 2))));
  return { upper: edge(1), lower: edge(-1) };
}

/** 兩條邊 → 封閉外輪廓 */
export function edgesToOutline(upper, lower) {
  const rev = [...lower].reverse();
  return [...upper, ...polyline([upper[upper.length - 1], rev[0]]).slice(1), ...rev.slice(1), ...polyline([rev[rev.length - 1], upper[0]]).slice(1)];
}

const circle = (c, rx, ry = rx, rot = 0, n = 8) => {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, x = Math.cos(a) * rx, y = Math.sin(a) * ry;
    pts.push([c[0] + x * Math.cos(rot) - y * Math.sin(rot), c[1] + x * Math.sin(rot) + y * Math.cos(rot)]);
  }
  return fromPoints(pts, true);
};

/** 粗線（中心折線＋寬度）→ 封閉外輪廓 */
function thick(pts, w) {
  const L = [], R = [];
  pts.forEach((q, i) => {
    const d = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)])), n = perp(d);
    const h = (Array.isArray(w) ? w[i] : w) / 2;
    L.push(add(q, mul(n, h))); R.push(sub(q, mul(n, h)));
  });
  return fromPoints([...L, ...R.reverse()], true, 0.6);
}

/** 範本輪廓（BB、後勾、一體把、三鐵儲物盒）：照片上多半被零件擋住，先放合理形狀再手動調 */
export function outlineTemplate(name, bike, p) {
  const up = [0, 1];
  switch (name) {
    case 'bb': return circle([0, 0], 44, 40);
    case 'dropout': return circle(add(p.rear, [6, 4]), 24, 18, -0.35);
    case 'cockpit': {
      const top = add(p.htTop, mul(p.steer, -32));                 // 墊圈＋豎管夾在頭管上方
      const stemDir = norm(add(p.steerN, mul(p.steer, 0.1)));      // 垂直轉向軸、往前略下（約 −6° 豎管）
      const clamp = add(top, mul(stemDir, 100));
      return thick([add(top, mul(p.steer, 4)), top, lerp(top, clamp, 0.5), clamp, add(clamp, [55, -10]), add(clamp, [80, -60]), add(clamp, [40, -125])], [40, 40, 34, 34, 28, 26, 24]);
    }
    case 'storage': {
      const dir = norm(sub(add(p.htTop, mul(p.steer, p.g.headTube * 0.72)), [5, 12]));
      const back = perp(dir);                                       // 下管上方（車架三角形內側）
      const a = add(mul(dir, 90), mul(back, 30)), b = add(mul(dir, 330), mul(back, 28));
      return thick([a, lerp(a, b, 0.5), b], [50, 64, 40]);
    }
    case 'bento': {
      const d = norm(sub(p.seatJ, p.htTop));
      const a = add(add(p.htTop, mul(d, 60)), mul(up, 30));
      return thick([a, add(a, mul(d, 80)), add(a, mul(d, 160))], [34, 40, 30]);
    }
    default: return circle([0, 0], 20);
  }
}

export { len };
