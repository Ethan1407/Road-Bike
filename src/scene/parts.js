import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getCarbonTextures, getTireTextures, getLatticeTextures, CARBON_TILE_M, TIRE_TILE_M, LATTICE_TILE_M } from './textures.js';

/*
 * 零件生成：所有函式回傳 THREE.Group，座標為「車架本地」（BB = 原點，x 前、y 上、z 側向，+z = 傳動側），單位 m。
 * p = buildBike.computePoints() 的關鍵點；vis = parts.json 的 visual。
 */
const MM = 0.001;
const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
export const BEAD_R = 0.311;                                     // 700c 胎座半徑（ISO 622）
export const tireOuterR = (width) => BEAD_R + width * MM * 0.88; // 胎高約為胎寬 0.88
const CHAINLINE = 0.044;
export const CRANK_PHI = -0.5, CRANK_LEN = 0.1725; // 傳動側曲柄角度（朝前下）與長度

/* ---------- 材質 ---------- */
export function metalMaterial(color, roughness = 0.3, metalness = 0.9) {
  return new THREE.MeshPhysicalMaterial({ color, roughness, metalness });
}
const paintMat = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08, specularIntensity: 0.4, ...o });
const rubberMat = (color = '#161616', roughness = 0.85) => new THREE.MeshPhysicalMaterial({ color, roughness, specularIntensity: 0.3 });

/**
 * 效能：把同一群組內「材質相同」的 Mesh 合併成一個（InstancedMesh 除外），大幅減少 draw call。
 * 合併後原 geometry 會釋放。
 */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const buckets = new Map();
  root.traverse((o) => {
    if (o.isMesh && !o.isInstancedMesh) { if (!buckets.has(o.material)) buckets.set(o.material, []); buckets.get(o.material).push(o); }
  });
  const used = new Set();
  for (const [mat, meshes] of buckets) {
    if (meshes.length < 2) continue;
    const geos = meshes.map((m) => {
      const src = m.geometry;
      used.add(src);
      const g = src.index ? src.toNonIndexed() : src.clone();
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      g.clearGroups();
      g.applyMatrix4(m.matrixWorld.clone().premultiply(inv));
      return g;
    });
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    meshes.forEach((m) => m.removeFromParent());
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    root.add(mesh);
  }
  // 原 geometry 若已無人使用就釋放
  const still = new Set();
  root.traverse((o) => { if (o.geometry) still.add(o.geometry); });
  used.forEach((g) => { if (!still.has(g)) g.dispose(); });
  return root;
}

function add(parent, geo, material, pos, rotZ) {
  const m = new THREE.Mesh(geo, material);
  m.castShadow = true;
  if (pos) m.position.copy(pos);
  if (rotZ) m.rotation.z = rotZ;
  parent.add(m);
  return m;
}
/* =====================================================================
 * 沿曲線掃掠自訂截面（含錐度），法線依截面解析計算、UV 以實際公尺計
 * ===================================================================== */
export const lerp = (a, b, t) => a + (b - a) * t;
const val = (v, t) => (Array.isArray(v) ? (v.length === 3 ? (t < 0.5 ? lerp(v[0], v[1], t * 2) : lerp(v[1], v[2], t * 2 - 1)) : lerp(v[0], v[1], t)) : v);

function profilePoint(type, phi) {
  const c = Math.cos(phi), s = Math.sin(phi);
  if (type === 'aero') {            // Kamm-tail 水滴：前緣 +u、截尾 -u
    const v = c < 0 ? s * (1 - 0.42 * c * c) : s;
    return [Math.max(c, -0.8), v];
  }
  if (type === 'flat') {            // 方圓（superellipse n=4）
    return [Math.sign(c) * Math.sqrt(Math.abs(c)), Math.sign(s) * Math.sqrt(Math.abs(s))];
  }
  return [c, s];
}

/**
 * @param pts 控制點（CatmullRom）
 * @param o { profile, depth, width（m，數字或 [起,終] / [起,中,終]）, seg, radial, flip,
 *             flare: { start: [倍率, 長度比例], end: [倍率, 長度比例] }（管端平滑外擴，一體成形感） }
 */
export function sweep(pts, o) {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const seg = o.seg ?? 48, rad = o.radial ?? 28, type = o.profile ?? 'round';
  const len = curve.getLength();
  const Z = V(0, 0, 1);
  const R = rad + 1;

  // 單位截面
  const base = [];
  for (let i = 0; i <= rad; i++) base.push(profilePoint(type, (i / rad) * Math.PI * 2));

  // 決定截面「前緣」朝向（讓水滴前緣朝車頭）
  const tm = curve.getTangentAt(0.5);
  const Bm = Z.clone().addScaledVector(tm, -tm.dot(Z)).normalize();
  const Nm = new THREE.Vector3().crossVectors(Bm, tm);
  const sign = (o.flip ? -1 : 1) * (Nm.x + Nm.y * 0.01 >= 0 ? 1 : -1);

  const pos = [], nor = [], uv = [], idx = [];
  const rings = []; // 每環：{ P, T, off[], n[], d, w }
  for (let i = 0; i <= seg; i++) {
    const t = i / seg;
    const P = curve.getPointAt(t), T = curve.getTangentAt(t);
    let B = Z.clone().addScaledVector(T, -T.dot(Z));
    if (B.lengthSq() < 1e-6) B = V(0, 1, 0).addScaledVector(T, -T.y);
    B.normalize();
    const N = new THREE.Vector3().crossVectors(B, T).multiplyScalar(sign);
    let fl = 1;
    if (o.flare?.start) { const [k, l] = o.flare.start; if (t < l) fl += (k - 1) * (1 - t / l) ** 2; }
    if (o.flare?.end) { const [k, l] = o.flare.end; if (t > 1 - l) fl += (k - 1) * (1 - (1 - t) / l) ** 2; }
    const d = (val(o.depth, t) / 2) * fl, w = (val(o.width, t) / 2) * fl;

    const ring = { P, T, off: [], n: [], d, w, start: pos.length / 3 };
    let perim = 0;
    for (let j = 0; j <= rad; j++) {
      const [u, v] = base[j];
      const prev = base[(j - 1 + rad) % rad], next = base[(j + 1) % rad];
      const tu = (next[0] - prev[0]) * d, tv = (next[1] - prev[1]) * w;   // 切線（已縮放）→ 外法線
      let nu = tv, nv = -tu;
      if (nu * u * d + nv * v * w < 0) { nu = -nu; nv = -nv; }
      const nl = Math.hypot(nu, nv) || 1;
      if (j > 0) perim += Math.hypot((u - base[j - 1][0]) * d, (v - base[j - 1][1]) * w);
      const off = N.clone().multiplyScalar(u * d).addScaledVector(B, v * w);
      const n = N.clone().multiplyScalar(nu / nl).addScaledVector(B, nv / nl);
      const p = P.clone().add(off);
      pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z);
      uv.push((t * len) / CARBON_TILE_M, perim / CARBON_TILE_M);
      ring.off.push(off); ring.n.push(n);
    }
    rings.push(ring);
  }
  const connect = (a0, b0) => { for (let j = 0; j < rad; j++) { const a = a0 + j, b = b0 + j; idx.push(a, b, a + 1, b, b + 1, a + 1); } };
  for (let i = 0; i < seg; i++) connect(rings[i].start, rings[i + 1].start);

  // 圓頂端蓋：管端以 1/4 圓弧收成一點（露出時像模壓的圓滑收邊，而不是切平的焊接管）
  if (o.caps !== false) {
    const K = 6;
    const dome = (ring, dir) => {
      const dd = Math.min(ring.d, ring.w) * 0.55;
      const starts = [];
      for (let k = 1; k <= K; k++) {
        const th = (k / K) * Math.PI / 2, c = Math.cos(th), sn = Math.sin(th);
        starts.push(pos.length / 3);
        for (let j = 0; j <= rad; j++) {
          const p = ring.P.clone().addScaledVector(dir, sn * dd).addScaledVector(ring.off[j], c);
          const n = ring.n[j].clone().multiplyScalar(c).addScaledVector(dir, sn).normalize();
          pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); uv.push(0, 0);
        }
      }
      return starts;
    };
    const head = dome(rings[0], rings[0].T.clone().negate());
    const tail = dome(rings[seg], rings[seg].T.clone());
    // 起點：由頂點往管身方向連（維持與管身相同的繞序）
    for (let k = head.length - 1; k > 0; k--) connect(head[k], head[k - 1]);
    connect(head[0], rings[0].start);
    connect(rings[seg].start, tail[0]);
    for (let k = 0; k < tail.length - 1; k++) connect(tail[k], tail[k + 1]);
  }

  // 截面鏡射（sign = -1）會讓繞序反轉 → 依第一個非退化三角形與法線比對，必要時整體翻轉
  const Pv = (k) => V(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
  for (let k = 0; k < idx.length; k += 3) {
    const fn = Pv(idx[k + 1]).sub(Pv(idx[k])).cross(Pv(idx[k + 2]).sub(Pv(idx[k])));
    if (fn.lengthSq() < 1e-14) continue;
    if (fn.dot(V(nor[idx[k] * 3], nor[idx[k] * 3 + 1], nor[idx[k] * 3 + 2])) < 0) {
      for (let m = 0; m < idx.length; m += 3) [idx[m + 1], idx[m + 2]] = [idx[m + 2], idx[m + 1]];
    }
    break;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/** 在兩點間插入帶垂直偏移的控制點（產生弧度 / 波浪） */
export function shaped(a, b, offsets, axis) {
  const dir = b.clone().sub(a);
  const n = axis ?? V(-dir.y, dir.x).normalize(); // 平面內法向
  const pts = [a.clone()];
  offsets.forEach(([t, off]) => pts.push(a.clone().lerp(b, t).addScaledVector(n, off)));
  pts.push(b.clone());
  return pts;
}

/* =====================================================================
 * 旋轉體（輪框、輪胎）：profile = [[r, z], ...] 封閉輪廓，繞 z 軸旋轉
 * ===================================================================== */
function revolve(prof, segs, { uLen, vLen } = {}) {
  const n = prof.length;
  let area = 0, perim = 0;
  const arc = [0];
  for (let i = 0; i < n; i++) {
    const [x1, y1] = prof[i], [x2, y2] = prof[(i + 1) % n];
    area += x1 * y2 - x2 * y1;
    perim += Math.hypot(x2 - x1, y2 - y1);
    arc.push(perim);
  }
  const sgn = area > 0 ? 1 : -1;
  const nrm = prof.map((_, i) => {
    const a = prof[(i - 1 + n) % n], b = prof[(i + 1) % n];
    const tr = b[0] - a[0], tz = b[1] - a[1];
    const l = Math.hypot(tr, tz) || 1;
    return [(sgn * tz) / l, (-sgn * tr) / l];
  });
  const meanR = prof.reduce((s, q) => s + q[0], 0) / n;
  const uRep = uLen ? (2 * Math.PI * meanR) / uLen : 1;
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const th = (i / segs) * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
    for (let j = 0; j <= n; j++) {
      const [r, z] = prof[j % n], [nr, nz] = nrm[j % n];
      pos.push(r * c, r * s, z);
      nor.push(nr * c, nr * s, nz);
      uv.push((i / segs) * uRep, arc[j] / (vLen ?? perim));
    }
  }
  const R = n + 1;
  for (let i = 0; i < segs; i++) for (let j = 0; j < n; j++) {
    const a = i * R + j, b = a + R;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  // 確認面朝外（依第一個三角形與法線比對）
  const P = (k) => V(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
  const [i0, i1, i2] = idx;
  const fn = P(i1).sub(P(i0)).cross(P(i2).sub(P(i0)));
  if (fn.dot(V(nor[i0 * 3], nor[i0 * 3 + 1], nor[i0 * 3 + 2])) < 0) {
    for (let k = 0; k < idx.length; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2], idx[k + 1]];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/** 齒盤 / 飛輪片 / 導輪：齒形外框＋中孔，沿 z 擠出並置中 */
function gearGeo(teeth, holeR, depth, toothH = 0.0045) {
  const R = 0.0127 / (2 * Math.sin(Math.PI / teeth)); // 節圓半徑
  const s = new THREE.Shape();
  const n = teeth * 2;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, r = i % 2 ? R - toothH * 0.6 : R + toothH * 0.4;
    i ? s.lineTo(r * Math.cos(a), r * Math.sin(a)) : s.moveTo(r, 0);
  }
  s.closePath();
  if (holeR > 0) { const h = new THREE.Path(); h.absarc(0, 0, holeR, 0, Math.PI * 2, true); s.holes.push(h); }
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 24 });
  g.translate(0, 0, -depth / 2);
  return g;
}
const pitchR = (teeth) => 0.0127 / (2 * Math.sin(Math.PI / teeth));

/** 兩點間的方塊（沿 a→b 方向） */
function barBetween(parent, a, b, w, d, material, rounded = 0) {
  const len = a.distanceTo(b);
  const g = rounded ? new RoundedBoxGeometry(len, w, d, 2, rounded) : new THREE.BoxGeometry(len, w, d);
  const m = add(parent, g, material, a.clone().lerp(b, 0.5));
  m.quaternion.setFromUnitVectors(V(1, 0, 0), b.clone().sub(a).normalize());
  return m;
}

/* =====================================================================
 * 輪組：輪框（截面依 rimDepth）、花鼓、輻條（InstancedMesh）
 * ===================================================================== */
function rimProfile(depth, width, alloy) {
  const top = BEAD_R + 0.0025, bot = BEAD_R - depth * MM + 0.0025;
  const rc = (top + bot) / 2, a = (top - bot) / 2, b = (width * MM) / 2;
  const pts = [];
  const N = 56;
  for (let i = 0; i < N; i++) {
    const ph = (i / N) * Math.PI * 2, c = Math.cos(ph), s = Math.sin(ph);
    const cr = c >= 0 ? Math.pow(c, 0.18) : -Math.pow(-c, alloy ? 1.6 : 1.0);   // 上緣平（胎座）、下緣圓 U / V
    const bulge = alloy ? 1 : 1 + 0.06 * Math.max(0, -c) * (1 + c);           // 碳框：下半段略鼓（toroidal）
    const sz = Math.sign(s) * Math.pow(Math.abs(s), alloy ? 0.35 : 0.7) * bulge;
    pts.push([rc + a * cr, b * sz]);
  }
  return pts;
}

function buildWheels(p, vis) {
  const g = new THREE.Group();
  const carbon = vis.material === 'carbon';
  const tex = carbon ? getCarbonTextures() : null;
  const rimMat = carbon
    ? new THREE.MeshPhysicalMaterial({ color: '#3a3a3e', map: tex.map, normalMap: tex.normal, normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.5, clearcoat: 0.5, clearcoatRoughness: 0.25, specularIntensity: 0.5 })
    : metalMaterial(vis.rimColor, 0.38, 0.55);
  const rimGeo = revolve(rimProfile(vis.rimDepth, vis.rimWidth, !carbon), 160, carbon ? { uLen: CARBON_TILE_M, vLen: CARBON_TILE_M } : {});
  const hubMat = metalMaterial(vis.hubColor, 0.35, 0.8);
  const spokeMat = metalMaterial('#141414', 0.4, 0.7);
  const rimInner = BEAD_R - vis.rimDepth * MM + 0.004;

  const spokeGeo = new THREE.CylinderGeometry(0.0011, 0.0011, 1, 5);
  const wheels = [
    { c: p.rear, fl: [[0.02, 0.024], [-0.034, 0.026]], body: 0.065, cross: 1.5 },   // 後輪：傳動側凸緣較靠中
    { c: p.front, fl: [[0.034, 0.022], [-0.034, 0.024]], body: 0.05, cross: 0 },     // 前輪：放射狀
  ];
  if (vis.rearDisc) wheels[0].disc = true; // 三鐵 / 計時：後輪全封閉碼表輪
  const spokes = new THREE.InstancedMesh(spokeGeo, spokeMat, vis.spokes * wheels.filter((w) => !w.disc).length);
  spokes.castShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), Y = V(0, 1, 0);
  let k = 0;
  for (const w of wheels) {
    add(g, rimGeo, rimMat, w.c);
    if (w.disc) {
      // 透鏡形碟輪：花鼓處最厚、往輪框收窄，兩面以同一個旋轉體封閉
      const r0 = 0.024, r1 = rimInner + 0.008, half = vis.rimWidth * MM * 0.45, prof = [];
      for (let i = 0; i <= 16; i++) { const t = i / 16; prof.push([lerp(r0, r1, t), lerp(0.026, half, Math.pow(t, 0.7))]); }
      for (let i = 16; i >= 0; i--) { const t = i / 16; prof.push([lerp(r0, r1, t), -lerp(0.026, half, Math.pow(t, 0.7))]); }
      add(g, revolve(prof, 96, { uLen: CARBON_TILE_M, vLen: CARBON_TILE_M }), rimMat, w.c);
      const cap = add(g, new THREE.CylinderGeometry(0.026, 0.026, 0.056, 24), hubMat, w.c);
      cap.rotation.x = Math.PI / 2;
      continue;
    }
    const body = add(g, new THREE.CylinderGeometry(0.012, 0.012, w.body * 2, 20), hubMat, w.c);
    body.rotation.x = Math.PI / 2;
    for (const [z, r] of w.fl) {
      const fl = add(g, new THREE.CylinderGeometry(r, r, 0.003, 28), hubMat, w.c.clone().add(V(0, 0, z)));
      fl.rotation.x = Math.PI / 2;
    }
    const n = vis.spokes;
    for (let i = 0; i < n; i++) {
      const side = i % 2;
      const [fz, fr] = w.fl[side];
      const th = (i / n) * Math.PI * 2;
      const thR = th + (side ? -1 : 1) * (w.cross * 2 * Math.PI) / n * (i % 4 < 2 ? 1 : -1);
      const a = w.c.clone().add(V(fr * Math.cos(th), fr * Math.sin(th), fz));
      const b = w.c.clone().add(V(rimInner * Math.cos(thR), rimInner * Math.sin(thR), Math.sign(fz) * 0.003));
      const dir = b.clone().sub(a);
      q.setFromUnitVectors(Y, dir.clone().normalize());
      m4.compose(a.clone().lerp(b, 0.5), q, V(1, dir.length(), 1));
      spokes.setMatrixAt(k++, m4);
    }
  }
  g.add(spokes);
  return g;
}

/* =====================================================================
 * 輪胎：橢圓截面旋轉體＋胎紋法線貼圖（胎面霧黑、胎側黑 / 黃皮）
 * ===================================================================== */
function buildTires(p, vis) {
  const g = new THREE.Group();
  const w = vis.width * 1.03 * MM, h = tireOuterR(vis.width) - BEAD_R;
  const rc = BEAD_R + h / 2 - 0.001, a = h / 2 + 0.001, b = w / 2;
  const prof = [];
  const N = 48;
  for (let j = 0; j < N; j++) {
    const ph = -Math.PI + (j / N) * Math.PI * 2; // j = N/2 → 胎面中心
    prof.push([rc + a * Math.cos(ph), b * Math.sin(ph)]);
  }
  const tex = getTireTextures(vis.tread, vis.sidewall);
  const mat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: tex.map, normalMap: tex.normal, roughnessMap: tex.roughness, roughness: 1, specularIntensity: 0.35 });
  const geo = revolve(prof, 200, { uLen: TIRE_TILE_M });
  for (const c of [p.rear, p.front]) add(g, geo, mat, c);
  return g;
}

/* =====================================================================
 * 傳動系統：曲柄＋大盤（齒片）、前變、飛輪、後變、鏈條（Instanced 鏈節）、碟盤、卡鉗
 * ===================================================================== */
function crankArmGeo(len) {
  const s = new THREE.Shape();
  const r0 = 0.017, r1 = 0.011;
  s.absarc(0, 0, r0, Math.PI / 2, Math.PI * 1.5, false);
  s.lineTo(len, -r1);
  s.absarc(len, 0, r1, -Math.PI / 2, Math.PI / 2, false);
  s.lineTo(0, r0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.01, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 3, curveSegments: 16 });
  g.translate(0, 0, -0.005);
  return g;
}

function cassetteTeeth([min, max], n) {
  const t = [];
  for (let i = 0; i < n; i++) {
    let v = Math.round(min * Math.pow(max / min, i / (n - 1)));
    if (i && v <= t[i - 1]) v = t[i - 1] + 1;
    t.push(v);
  }
  t[n - 1] = max;
  return t.reverse(); // index 0 = 最大片（最內側）
}

function buildGroupset(p, vis) {
  const g = new THREE.Group();
  const sram = vis.style === 'sram';
  const crankMat = metalMaterial(vis.crankColor, vis.roughness, vis.metalness);
  const accentMat = metalMaterial(vis.accent, 0.3, sram ? 0.2 : 0.9);
  const ringMat = metalMaterial(sram ? '#1a1a1a' : '#2b2c2e', 0.35, 0.85);
  const steelMat = metalMaterial('#a9abaf', 0.3, 1.0);
  const darkMat = metalMaterial('#1d1d1f', 0.45, 0.6);

  // ---- 曲柄組 ----
  const [big, small] = vis.chainrings;
  const Rb = pitchR(big), Rs = pitchR(small);
  add(g, gearGeo(big, Rb - 0.014, 0.0032), ringMat, V(0, 0, 0.047));
  add(g, gearGeo(small, Rs - 0.012, 0.0032), ringMat, V(0, 0, 0.039));
  const phi = CRANK_PHI;
  if (sram) {   // SRAM：一體式盤狀 spider
    const s = new THREE.Shape(); s.absarc(0, 0, Rs - 0.008, 0, Math.PI * 2, false);
    for (let i = 0; i < 5; i++) { const a = phi + (i / 5) * Math.PI * 2 + 0.6, h = new THREE.Path(); h.absarc(0.042 * Math.cos(a), 0.042 * Math.sin(a), 0.011, 0, Math.PI * 2, true); s.holes.push(h); }
    const sg = new THREE.ExtrudeGeometry(s, { depth: 0.004, bevelEnabled: false, curveSegments: 40 }); sg.translate(0, 0, -0.002);
    add(g, sg, crankMat, V(0, 0, 0.051));
    for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; const rm = (Rs + Rb) / 2 - 0.008; add(g, new THREE.BoxGeometry(Rb - Rs - 0.004, 0.012, 0.004), crankMat, V(rm * Math.cos(a), rm * Math.sin(a), 0.049), a); }
  } else {      // Shimano：四爪 spider
    for (let i = 0; i < 4; i++) {
      const a = phi + (i / 4) * Math.PI * 2 + Math.PI / 4, L = Rb - 0.008;
      add(g, new RoundedBoxGeometry(L, 0.018, 0.006, 2, 0.002), crankMat, V((L / 2) * Math.cos(a), (L / 2) * Math.sin(a), 0.052), a);
    }
  }
  const armGeo = crankArmGeo(CRANK_LEN);
  add(g, armGeo, crankMat, V(0, 0, 0.066), phi);
  add(g, armGeo, crankMat, V(0, 0, -0.066), phi + Math.PI);
  // 曲柄外側飾條（Dura-Ace 亮銀 / SRAM 紅）
  const stripe = add(g, new THREE.BoxGeometry(0.12, 0.005, 0.002), accentMat, V(0.09 * Math.cos(phi), 0.09 * Math.sin(phi), 0.0745), phi);
  stripe.castShadow = false;
  const spindle = add(g, new THREE.CylinderGeometry(0.012, 0.012, 0.14, 20), steelMat);
  spindle.rotation.x = Math.PI / 2;
  for (const z of [0.066, -0.066]) add(g, new THREE.CylinderGeometry(0.009, 0.009, 0.012, 16), steelMat, V(0.1725 * Math.cos(z > 0 ? phi : phi + Math.PI), 0.1725 * Math.sin(z > 0 ? phi : phi + Math.PI), z)).rotation.x = Math.PI / 2;

  // ---- 前變 ----
  const fdPos = p.seatDir.clone().multiplyScalar(Rb + 0.03).add(V(0.008, 0, 0.05));
  const fdBody = add(g, new RoundedBoxGeometry(0.032, 0.04, 0.02, 2, 0.005), crankMat, fdPos);
  fdBody.rotation.z = Math.atan2(p.seatDir.y, p.seatDir.x) - Math.PI / 2;
  const fdAng = Math.atan2(fdPos.y, fdPos.x);
  add(g, new RoundedBoxGeometry(0.075, 0.016, 0.003, 2, 0.001), accentMat, V((Rb + 0.012) * Math.cos(fdAng - 0.15), (Rb + 0.012) * Math.sin(fdAng - 0.15), 0.054), fdAng - 0.15 + Math.PI / 2);

  // ---- 飛輪 ----
  const teeth = cassetteTeeth(vis.cassette, vis.speeds);
  const cogIdx = 6;
  teeth.forEach((t, i) => add(g, gearGeo(t, 0.012, 0.0018, 0.0035), i < 4 ? darkMat : steelMat, p.rear.clone().add(V(0, 0, 0.022 + i * 0.0039))));

  // ---- 後變 ----
  const S = p.rear, Rc = pitchR(teeth[cogIdx]), rp = pitchR(11);
  const P1 = S.clone().add(V(-0.004, -(Rc + 0.032), CHAINLINE));
  const P2 = P1.clone().add(V(0.024, -0.072, 0));
  const hanger = S.clone().add(V(0.004, -0.012, 0.068));
  const knuckle = P1.clone().add(V(-0.02, 0.008, 0.024));
  barBetween(g, hanger, knuckle, 0.024, 0.02, crankMat, 0.006);
  add(g, new RoundedBoxGeometry(0.026, 0.026, 0.024, 2, 0.008), crankMat, knuckle);
  add(g, new RoundedBoxGeometry(0.02, 0.012, 0.004, 2, 0.002), accentMat, hanger.clone().lerp(knuckle, 0.5).add(V(0, 0, 0.012)));
  for (const dz of [-0.008, 0.008]) barBetween(g, P1.clone().add(V(0, 0, dz)), P2.clone().add(V(0, 0, dz)), 0.03, 0.002, dz > 0 ? crankMat : darkMat, 0.0009);
  for (const P of [P1, P2]) add(g, gearGeo(11, 0.003, 0.003, 0.003), darkMat, P);

  // ---- 鏈條 ----
  const arcPts = (c, r, a0, a1, n) => Array.from({ length: n }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / (n - 1)) * Math.PI / 180; return V(c.x + r * Math.cos(a), c.y + r * Math.sin(a), CHAINLINE); });
  const O = V(0, 0);
  const path = [
    ...arcPts(O, Rb, -95, 90, 9),       // 大盤：下 → 前 → 上
    ...arcPts(S, Rc, 90, 250, 6),       // 飛輪：上 → 後 → 下
    ...arcPts(P1, rp, 20, -100, 4),     // 導輪前側
    ...arcPts(P2, rp, 170, 280, 4),     // 張力輪後下方
  ];
  const chainCurve = new THREE.CatmullRomCurve3(path, true, 'centripetal');
  const nLinks = Math.round(chainCurve.getLength() / 0.0127);
  const links = new THREE.InstancedMesh(new THREE.BoxGeometry(0.0127, 0.0072, 0.0085), metalMaterial('#5d5f62', 0.4, 0.9), nLinks);
  links.castShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), X = V(1, 0, 0);
  for (let i = 0; i < nLinks; i++) {
    const t = i / nLinks;
    q.setFromUnitVectors(X, chainCurve.getTangentAt(t));
    m4.compose(chainCurve.getPointAt(t), q, V(1, i % 2 ? 0.86 : 1, i % 2 ? 0.8 : 1));
    links.setMatrixAt(i, m4);
  }
  g.add(links);

  // ---- 碟盤＋卡鉗（非傳動側 -z）----
  const rotor = (c, R, z) => {
    const s = new THREE.Shape(); s.absarc(0, 0, R, 0, Math.PI * 2, false);
    const inner = new THREE.Path(); inner.absarc(0, 0, R - 0.017, 0, Math.PI * 2, true); s.holes.push(inner);
    for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2, h = new THREE.Path(); h.absarc((R - 0.0085) * Math.cos(a), (R - 0.0085) * Math.sin(a), 0.0022, 0, Math.PI * 2, true); s.holes.push(h); }
    const rg = new THREE.ExtrudeGeometry(s, { depth: 0.0018, bevelEnabled: false, curveSegments: 48 }); rg.translate(0, 0, -0.0009);
    add(g, rg, steelMat, c.clone().add(V(0, 0, z)));
    const hub = add(g, new THREE.CylinderGeometry(0.026, 0.026, 0.004, 24), darkMat, c.clone().add(V(0, 0, z)));
    hub.rotation.x = Math.PI / 2;
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + 0.3, L = R - 0.03; add(g, new THREE.BoxGeometry(L, 0.007, 0.003), darkMat, c.clone().add(V((0.024 + L / 2) * Math.cos(a), (0.024 + L / 2) * Math.sin(a), z)), a); }
  };
  rotor(p.front, 0.08, -0.05);
  rotor(p.rear, 0.07, -0.058);
  // 卡鉗：內外兩片本體＋上方橋接、來令片、固定螺絲、排氣嘴、油管
  const padMat = metalMaterial('#3a3a3a', 0.7, 0.3);
  const hoseMat = rubberMat('#0d0d0d', 0.5);
  const caliper = (c, R, z, ang, hoseTo) => {
    const radial = V(Math.cos(ang), Math.sin(ang)), tang = V(-Math.sin(ang), Math.cos(ang));
    const pos = c.clone().add(radial.clone().multiplyScalar(R - 0.004)).add(V(0, 0, z));
    const rot = ang + Math.PI / 2;
    for (const dz of [-0.0085, 0.0085]) add(g, new RoundedBoxGeometry(0.056, 0.03, 0.011, 3, 0.005), crankMat, pos.clone().add(V(0, 0, dz)), rot);
    add(g, new RoundedBoxGeometry(0.05, 0.012, 0.028, 3, 0.004), crankMat, pos.clone().add(radial.clone().multiplyScalar(0.014)), rot);   // 橋接
    for (const dz of [-0.003, 0.003]) add(g, new THREE.BoxGeometry(0.038, 0.016, 0.003), padMat, pos.clone().add(radial.clone().multiplyScalar(-0.004)).add(V(0, 0, dz)), rot);
    add(g, new RoundedBoxGeometry(0.03, 0.007, 0.003, 2, 0.001), accentMat, pos.clone().add(V(0, 0, -0.0145)), rot);                       // 外側飾片
    for (const k of [-1, 1]) {                                                                                                           // 固定螺絲
      const b = add(g, new THREE.CylinderGeometry(0.0032, 0.0032, 0.03, 12), steelMat, pos.clone().add(tang.clone().multiplyScalar(k * 0.02)).add(radial.clone().multiplyScalar(0.012)));
      b.rotation.x = Math.PI / 2;
    }
    const nipple = add(g, new THREE.CylinderGeometry(0.0022, 0.0028, 0.008, 10), steelMat, pos.clone().add(radial.clone().multiplyScalar(0.022)).add(tang.clone().multiplyScalar(0.012)).add(V(0, 0, -0.006)));
    nipple.quaternion.setFromUnitVectors(V(0, 1, 0), radial);
    const fit = pos.clone().add(radial.clone().multiplyScalar(0.02)).add(tang.clone().multiplyScalar(-0.016));
    add(g, new THREE.CylinderGeometry(0.004, 0.004, 0.01, 12), steelMat, fit).quaternion.setFromUnitVectors(V(0, 1, 0), radial);
    add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3([fit, ...hoseTo]), 40, 0.0026, 8, false), hoseMat);                       // 油管
  };
  const forkAng = Math.atan2(p.htBot.y - p.front.y, p.htBot.x - p.front.x);
  const fz = -0.05, rz = -0.058;
  caliper(p.front, 0.08, fz, forkAng + 0.55, [p.front.clone().lerp(p.htBot, 0.45).add(V(-0.012, 0, -0.04)), p.htBot.clone().add(V(-0.01, 0.0, -0.022))]);
  caliper(p.rear, 0.07, rz, 0.45, [p.rear.clone().lerp(V(0, 0), 0.35).add(V(0, 0.026, -0.06)), V(-0.04, 0.03, -0.042)]);
  return g;
}

/* =====================================================================
 * 把手：分離式（龍頭＋圓彎把）／一體式（扁平空力上把）＋握把變把
 * ===================================================================== */
function subCurve(curve, t0, t1, n = 16) {
  return new THREE.CatmullRomCurve3(Array.from({ length: n }, (_, i) => curve.getPoint(t0 + ((t1 - t0) * i) / (n - 1))));
}

/** 把手幾何（龍頭位置、左右彎把曲線）：把手與變把共用 */
export function cockpitLayout(p, vis) {
  const c0 = p.htTop.clone().addScaledVector(p.steer, -(0.025 + 0.021)); // 墊圈 25mm 之上
  const a6 = -6 * Math.PI / 180;                                          // -6° 龍頭
  const dir = V(p.steerN.x * Math.cos(a6) - p.steerN.y * Math.sin(a6), p.steerN.x * Math.sin(a6) + p.steerN.y * Math.cos(a6));
  const barC = c0.clone().addScaledVector(dir, vis.stemLength * MM);
  const hw = vis.barWidth * MM / 2, reach = vis.reach * MM, drop = vis.drop * MM;
  const curves = {};
  for (const s of [1, -1]) {
    curves[s] = new THREE.CatmullRomCurve3([
      V(0, 0, 0), V(0, 0, s * 0.1), V(0.012, 0, s * (hw - 0.045)), V(0.045, -0.004, s * (hw - 0.008)),
      V(reach - 0.006, -0.018, s * hw), V(reach + 0.01, -0.05, s * hw), V(reach - 0.004, -0.098, s * (hw + 0.004)),
      V(reach - 0.04, -drop + 0.002, s * (hw + 0.008)), V(reach - 0.11, -drop, s * (hw + 0.01)),
    ].map((v) => v.add(barC)), false, 'centripetal');
  }
  return { c0, dir, barC, curves, steerTilt: -(Math.PI / 2 - p.ha) };
}

/** 三鐵 / 計時把幾何：基座把（牛角）＋休息把（延伸把）＋手肘墊；把手與變把共用 */
export function ttLayout(p, vis) {
  const c0 = p.htTop.clone().addScaledVector(p.steer, -(0.012 + 0.021));
  const a = -12 * Math.PI / 180;
  const dir = V(p.steerN.x * Math.cos(a) - p.steerN.y * Math.sin(a), p.steerN.x * Math.sin(a) + p.steerN.y * Math.cos(a));
  const barC = c0.clone().addScaledVector(dir, vis.stemLength * MM);
  const hw = vis.barWidth * MM / 2, padH = (vis.padStack ?? 70) * MM, ext = (vis.extLength ?? 340) * MM;
  const horns = {}, exts = {}, pads = {};
  for (const s of [1, -1]) {
    horns[s] = new THREE.CatmullRomCurve3([V(0, 0, 0), V(0.004, 0, s * (hw - 0.07)), V(0.03, -0.004, s * (hw - 0.012)), V(0.09, -0.016, s * hw), V(0.15, -0.026, s * (hw - 0.006))].map((v) => v.add(barC)), false, 'centripetal');
    pads[s] = barC.clone().add(V(-0.035, padH + 0.012, s * 0.085));
    const e0 = barC.clone().add(V(-0.02, padH - 0.008, s * 0.07));
    exts[s] = new THREE.CatmullRomCurve3([e0, e0.clone().add(V(ext * 0.45, 0, -s * 0.006)), e0.clone().add(V(ext * 0.82, 0.006, -s * 0.014)), e0.clone().add(V(ext * 0.97, 0.03, -s * 0.016)), e0.clone().add(V(ext, 0.06, -s * 0.016))], false, 'centripetal');
  }
  return { c0, dir, barC, hw, padH, horns, exts, pads, steerTilt: -(Math.PI / 2 - p.ha) };
}

function buildTTCockpit(p, vis) {
  const g = new THREE.Group();
  const barMat = paintMat(vis.color, { roughness: 0.45, clearcoatRoughness: 0.15 });
  const extMat = metalMaterial('#1c1c1c', 0.4, 0.5);
  const padMat = rubberMat('#121212', 0.9);
  const tapeMat = rubberMat(vis.tape, 0.8);
  const L = ttLayout(p, vis);
  // 一體式龍頭＋前蓋（整流）
  add(g, sweep([L.c0.clone().addScaledVector(L.dir, -0.015), L.c0.clone().lerp(L.barC, 0.5), L.barC.clone().add(V(0.01, 0))], { profile: 'aero', depth: [0.05, 0.048, 0.044], width: [0.04, 0.034, 0.03], seg: 16 }), barMat);
  add(g, new THREE.CylinderGeometry(0.024, 0.026, 0.04, 28), barMat, L.c0, L.steerTilt);
  for (const s of [1, -1]) {
    const horn = L.horns[s];
    add(g, sweep(subCurve(horn, 0, 0.62, 14).points, { profile: 'aero', depth: [0.034, 0.04, 0.03], width: [0.02, 0.016, 0.022], seg: 20, caps: false }), barMat);
    add(g, new THREE.TubeGeometry(subCurve(horn, 0.6, 1, 10), 20, 0.0125, 14, false), tapeMat);
    const end = horn.getPoint(1), tan = horn.getTangentAt(1);
    add(g, new THREE.CylinderGeometry(0.0125, 0.0125, 0.005, 16), rubberMat('#0e0e0e', 0.6), end).quaternion.setFromUnitVectors(V(0, 1, 0), tan);
    // 墊高座（riser）＋手肘墊
    const base = L.barC.clone().add(V(-0.03, 0.012, s * 0.085));
    add(g, sweep([base, L.pads[s].clone().add(V(0, -0.012, 0))], { profile: 'flat', depth: 0.03, width: 0.022, seg: 4 }), barMat);
    add(g, new RoundedBoxGeometry(0.11, 0.008, 0.085, 2, 0.003), barMat, L.pads[s].clone().add(V(0, -0.006, 0)));
    add(g, new RoundedBoxGeometry(0.105, 0.016, 0.08, 3, 0.007), padMat, L.pads[s].clone().add(V(0, 0.006, 0)));
    // 延伸把（尾端 ski-bend 上揚）
    add(g, new THREE.TubeGeometry(L.exts[s], 48, 0.0112, 14, false), extMat);
  }
  return g;
}

function buildCockpit(p, vis) {
  if (vis.type === 'tt') return buildTTCockpit(p, vis);
  const g = new THREE.Group();
  const integrated = vis.type === 'integrated';
  const barMat = integrated ? paintMat(vis.color, { roughness: 0.5, clearcoatRoughness: 0.2 }) : metalMaterial(vis.color, 0.45, 0.4);
  const tapeMat = rubberMat(vis.tape, 0.8);
  const boltMat = metalMaterial('#b0b2b5', 0.25, 1);
  const { c0, dir, barC, curves, steerTilt } = cockpitLayout(p, vis);

  if (integrated) {
    add(g, sweep([c0.clone().addScaledVector(dir, -0.012), c0.clone().lerp(barC, 0.5).add(V(0, 0.004)), barC], { profile: 'aero', depth: [0.05, 0.042, 0.036], width: [0.036, 0.03, 0.03], seg: 20 }), barMat);
    add(g, new THREE.CylinderGeometry(0.024, 0.026, 0.044, 28), barMat, c0, steerTilt);
  } else {
    add(g, sweep([c0, barC], { profile: 'flat', depth: 0.03, width: 0.034, seg: 6 }), barMat);
    add(g, new THREE.CylinderGeometry(0.021, 0.021, 0.042, 28), barMat, c0, steerTilt);
    const face = add(g, new THREE.CylinderGeometry(0.0185, 0.0185, 0.046, 24), barMat, barC.clone().add(V(0.006, 0)));
    face.rotation.x = Math.PI / 2;
    for (const [dy, dz] of [[0.012, 0.016], [-0.012, 0.016], [0.012, -0.016], [-0.012, -0.016]]) {
      const b = add(g, new THREE.CylinderGeometry(0.003, 0.003, 0.004, 10), boltMat, barC.clone().add(V(0.025, dy, dz)));
      b.rotation.z = Math.PI / 2;
    }
    const bulge = add(g, new THREE.CylinderGeometry(0.0159, 0.0159, 0.1, 24), barMat, barC);
    bulge.rotation.x = Math.PI / 2;
  }
  add(g, new THREE.CylinderGeometry(0.017, 0.019, 0.006, 24), integrated ? barMat : boltMat, c0.clone().addScaledVector(p.steer, -0.024), steerTilt);

  const tSplit = 0.36;
  for (const s of [1, -1]) {
    const curve = curves[s];
    if (integrated) add(g, sweep(subCurve(curve, 0, tSplit + 0.02, 14).points, { profile: 'aero', depth: [0.05, 0.048, 0.03], width: [0.018, 0.017, 0.024], seg: 24, caps: false }), barMat);
    else add(g, new THREE.TubeGeometry(subCurve(curve, 0, tSplit + 0.02), 24, 0.0118, 16, false), barMat);
    add(g, new THREE.TubeGeometry(subCurve(curve, tSplit, 1, 24), 64, 0.0128, 16, false), tapeMat);
    // 把尾塞
    const end = curve.getPoint(1), tan = curve.getTangentAt(1);
    add(g, new THREE.CylinderGeometry(0.0128, 0.0128, 0.006, 16), rubberMat('#0e0e0e', 0.6), end).quaternion.setFromUnitVectors(V(0, 1, 0), tan);
  }
  return g;
}

/* =====================================================================
 * 煞變把（STI）：握把套、夾環、煞車拉桿、樞軸，以及變速操作
 *   Shimano Di2：拉桿內側兩顆按鍵；SRAM AXS：拉桿後方單一撥片
 * 位置依把手幾何，外觀依套件 → 換套件或換把手都會重建
 * ===================================================================== */
/** 計時把變把：牛角尾端的煞車拉桿＋延伸把末端的變速按鍵（Di2 bar-end / AXS blips） */
function buildTTShifters(p, gs, ck) {
  const g = new THREE.Group();
  const sram = gs.style === 'sram';
  const leverMat = sram ? paintMat('#141414', { roughness: 0.35 }) : metalMaterial(gs.crankColor, Math.max(0.15, gs.roughness - 0.05), gs.metalness);
  const accentMat = metalMaterial(gs.accent, 0.3, sram ? 0.2 : 0.9);
  const btnMat = rubberMat('#202022', 0.5);
  const L = ttLayout(p, ck);
  for (const s of [1, -1]) {
    // 煞車拉桿：從牛角尾端內側伸出，向前下
    const end = L.horns[s].getPoint(1);
    const piv = end.clone().add(V(-0.02, -0.004, -s * 0.004));
    const blade = [piv, piv.clone().add(V(0.02, -0.022, 0)), piv.clone().add(V(0.028, -0.06, s * 0.002)), piv.clone().add(V(0.022, -0.085, s * 0.004))];
    add(g, sweep(blade, { profile: 'flat', depth: [0.018, 0.014, 0.01], width: 0.008, seg: 16 }), leverMat);
    add(g, new RoundedBoxGeometry(0.03, 0.026, 0.028, 3, 0.008), leverMat, end.clone().add(V(-0.012, 0, 0)));
    // 變速：延伸把末端
    const tip = L.exts[s].getPoint(1), tan = L.exts[s].getTangentAt(1);
    if (sram) {
      add(g, new RoundedBoxGeometry(0.014, 0.01, 0.008, 2, 0.003), btnMat, tip.clone().add(V(-0.03, 0.006, -s * 0.012)));
      add(g, new THREE.CylinderGeometry(0.0115, 0.0115, 0.004, 14), accentMat, tip).quaternion.setFromUnitVectors(V(0, 1, 0), tan);
    } else {
      const sh = add(g, new THREE.CylinderGeometry(0.0118, 0.0105, 0.042, 16), leverMat, tip.clone().addScaledVector(tan, 0.018));
      sh.quaternion.setFromUnitVectors(V(0, 1, 0), tan);
      const b = add(g, new RoundedBoxGeometry(0.016, 0.008, 0.01, 2, 0.003), btnMat, tip.clone().addScaledVector(tan, 0.03).add(V(0, 0, -s * 0.011)));
      b.quaternion.setFromUnitVectors(V(0, 1, 0), tan);
      add(g, new THREE.CylinderGeometry(0.0105, 0.0105, 0.003, 14), accentMat, tip.clone().addScaledVector(tan, 0.04)).quaternion.setFromUnitVectors(V(0, 1, 0), tan);
    }
  }
  return g;
}

export function buildShifters(p, gs, ck) {
  if (ck.type === 'tt') return buildTTShifters(p, gs, ck);
  const g = new THREE.Group();
  const sram = gs.style === 'sram';
  const hoodMat = rubberMat('#141414', 0.72);
  const leverMat = sram ? paintMat('#141414', { roughness: 0.35 }) : metalMaterial(gs.crankColor, Math.max(0.15, gs.roughness - 0.05), gs.metalness);
  const accentMat = metalMaterial(gs.accent, 0.3, sram ? 0.2 : 0.9);
  const metal = metalMaterial('#b8babd', 0.25, 1);
  const btnMat = rubberMat(sram ? '#202020' : '#2c2d30', 0.5);
  const { curves } = cockpitLayout(p, ck);

  for (const s of [1, -1]) {
    const curve = curves[s];
    const hb = curve.getPoint(0.5);
    const front = Math.max(...[0.55, 0.62, 0.7, 0.78].map((t) => curve.getPoint(t).x));
    const off = (x, y, z = 0) => hb.clone().add(V(x, y, z));

    // 夾環（固定在彎把上）
    const band = add(g, new THREE.TorusGeometry(0.0135, 0.0022, 8, 24), metal, curve.getPoint(0.47));
    band.quaternion.setFromUnitVectors(V(0, 0, 1), curve.getTangentAt(0.47));
    // 握把套：前高後低、前端有凸起的握角
    add(g, sweep([off(-0.014, 0.004), off(0.018, 0.018), off(0.046, 0.028), off(0.064, 0.038)], { profile: 'flat', depth: [0.03, 0.035, 0.032, 0.022], width: [0.026, 0.029, 0.027, 0.02], seg: 18 }), hoodMat);
    add(g, new THREE.SphereGeometry(0.012, 16, 12), hoodMat, off(0.067, 0.043)).scale.set(1, 1.2, 0.9);
    // 握把套側面的防滑紋（細環）
    for (let i = 0; i < 4; i++) add(g, new THREE.TorusGeometry(0.0145, 0.0009, 6, 20), btnMat, off(0.006 + i * 0.01, 0.012 + i * 0.003)).rotation.y = Math.PI / 2;

    // 煞車拉桿（向下、末端微微外撇）
    const pivot = off(0.056, 0.02);
    const blade = [pivot, V(front + 0.032, hb.y - 0.022, hb.z), V(front + 0.034, hb.y - 0.062, hb.z + s * 0.002), V(front + 0.026, hb.y - 0.096, hb.z + s * 0.005), V(front + 0.01, hb.y - 0.12, hb.z + s * 0.008)];
    const bladeCurve = new THREE.CatmullRomCurve3(blade);
    add(g, sweep(blade, { profile: 'flat', depth: [0.021, 0.017, 0.012], width: 0.0085, seg: 24 }), leverMat);
    add(g, new THREE.CylinderGeometry(0.0032, 0.0032, 0.031, 12), metal, pivot).rotation.x = Math.PI / 2; // 樞軸
    add(g, new THREE.BoxGeometry(0.004, 0.03, 0.0015), accentMat, bladeCurve.getPoint(0.35).add(V(0.0, 0, s * 0.0045))).rotation.z = 0.15; // 外側飾條

    if (sram) {
      // AXS 撥片：在煞車拉桿後方，較短
      const pad = [off(0.05, 0.004, -s * 0.004), V(front + 0.022, hb.y - 0.035, hb.z - s * 0.005), V(front + 0.018, hb.y - 0.07, hb.z - s * 0.004), V(front + 0.008, hb.y - 0.088, hb.z - s * 0.002)];
      add(g, sweep(pad, { profile: 'flat', depth: [0.016, 0.012], width: 0.006, seg: 16 }), btnMat);
      add(g, new RoundedBoxGeometry(0.01, 0.014, 0.006, 2, 0.002), accentMat, pad[3].clone().add(V(0, 0.004, 0)));
    } else {
      // Di2：拉桿內側兩顆按鍵（上大下小、帶紋路）
      const inner = -s * 0.0065;
      const b1 = add(g, new RoundedBoxGeometry(0.014, 0.022, 0.005, 2, 0.002), btnMat, bladeCurve.getPoint(0.3).add(V(-0.002, 0, inner)));
      b1.rotation.z = 0.2;
      const b2 = add(g, new RoundedBoxGeometry(0.011, 0.018, 0.0055, 2, 0.002), btnMat, bladeCurve.getPoint(0.48).add(V(-0.004, 0, inner * 1.15)));
      b2.rotation.z = 0.25;
      for (let i = 0; i < 3; i++) add(g, new THREE.BoxGeometry(0.009, 0.0012, 0.0012), accentMat, b2.position.clone().add(V(0, -0.005 + i * 0.005, inner > 0 ? 0.003 : -0.003)));
      // 握把頂部隱藏按鍵
      add(g, new THREE.CylinderGeometry(0.003, 0.003, 0.002, 12), btnMat, off(0.04, 0.042, s * 0.0)).rotation.z = 0.3;
    }
  }
  return g;
}

/* =====================================================================
 * 坐墊：沿長度方向 loft 截面（寬度 / 高度曲線依款式），短鼻款有中央溝槽，3D 列印款套晶格
 * ===================================================================== */
const SADDLE_SHAPES = {
  standard: { w: [[0, 0.8], [0.12, 1], [0.35, 0.9], [0.6, 0.42], [0.85, 0.26], [1, 0.2]], channel: 0 },
  short:    { w: [[0, 0.82], [0.12, 1], [0.4, 0.88], [0.7, 0.5], [0.9, 0.38], [1, 0.32]], channel: 0.006 },
  tri:      { w: [[0, 0.86], [0.14, 1], [0.45, 0.8], [0.75, 0.62], [1, 0.6]], channel: 0.014 }, // 三鐵：短而寬的分岔鼻
  '3d':     { w: [[0, 0.85], [0.12, 1], [0.4, 0.88], [0.7, 0.5], [0.9, 0.38], [1, 0.32]], channel: 0.004 },
};
const interp = (tbl, t) => { for (let i = 1; i < tbl.length; i++) if (t <= tbl[i][0]) { const [t0, v0] = tbl[i - 1], [t1, v1] = tbl[i]; const k = (t - t0) / (t1 - t0); return v0 + (v1 - v0) * (k * k * (3 - 2 * k)); } return tbl[tbl.length - 1][1]; };

function saddleGeo(vis) {
  const sh = SADDLE_SHAPES[vis.shape] ?? SADDLE_SHAPES.standard;
  const L = vis.length * MM, W = vis.width * MM;
  const NL = 36, NR = 44;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= NL; i++) {
    const t = i / NL, x = -L * 0.5 + t * L;
    const w = W * interp(sh.w, t);
    const ytop = 0.004 * Math.pow(1 - t, 3) - 0.003 * Math.sin(Math.PI * t) - 0.008 * Math.pow(t, 4);
    const th = 0.03 - 0.012 * t;
    const ch = sh.channel * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 0.2) / 0.55))), 1.5);
    for (let j = 0; j <= NR; j++) {
      const ph = (j / NR) * Math.PI * 2, u = Math.cos(ph);
      const y = Math.sin(ph) >= 0
        ? ytop - th * 0.55 * Math.pow(Math.abs(u), 3) - ch * Math.exp(-((u / 0.2) ** 2))
        : ytop - th + th * 0.25 * u * u;
      pos.push(x, y, (u * w) / 2);
      uv.push(j / NR * (W * 2.2 / LATTICE_TILE_M), t * (L / LATTICE_TILE_M));
    }
  }
  const R = NR + 1;
  for (let i = 0; i < NL; i++) for (let j = 0; j < NR; j++) { const a = i * R + j, b = a + R; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  // 前後端蓋
  for (const [ring, flip] of [[0, true], [NL, false]]) {
    let cx = 0, cy = 0, cz = 0;
    for (let j = 0; j < NR; j++) { const k = (ring * R + j) * 3; cx += pos[k]; cy += pos[k + 1]; cz += pos[k + 2]; }
    const c = pos.length / 3;
    pos.push(cx / NR, cy / NR, cz / NR); uv.push(0, 0);
    for (let j = 0; j < NR; j++) { const a = ring * R + j; flip ? idx.push(c, a, a + 1) : idx.push(c, a + 1, a); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildSaddle(p, vis) {
  const g = new THREE.Group();
  const lattice = vis.lattice ? getLatticeTextures() : null;
  const shellMat = new THREE.MeshPhysicalMaterial({
    color: lattice ? '#ffffff' : vis.color, roughness: lattice ? 0.6 : 0.55, specularIntensity: 0.4, sheen: lattice ? 0 : 0.3,
    map: lattice?.map ?? null, normalMap: lattice?.normal ?? null,
  });
  const saddle = new THREE.Group();
  saddle.position.copy(p.seatDir.clone().multiplyScalar(p.saddleH));
  const L = vis.length * MM;
  add(saddle, saddleGeo(vis), shellMat);
  if (lattice) add(saddle, saddleGeo(vis), new THREE.MeshPhysicalMaterial({ color: '#141414', roughness: 0.5 })).scale.set(0.985, 0.96, 0.95); // 晶格下方實心底殼
  const railMat = metalMaterial(vis.rails, 0.3, 0.9);
  for (const s of [1, -1]) {
    const rail = new THREE.CatmullRomCurve3([V(-L * 0.42, -0.02, s * 0.034), V(-L * 0.25, -0.042, s * 0.022), V(L * 0.12, -0.044, s * 0.02), V(L * 0.36, -0.016, s * 0.008)]);
    add(saddle, new THREE.TubeGeometry(rail, 32, 0.0035, 10, false), railMat);
  }
  add(saddle, new RoundedBoxGeometry(0.045, 0.014, 0.056, 2, 0.004), metalMaterial('#1b1b1b', 0.4, 0.6), V(0.013, -0.047, 0));
  g.add(saddle);
  return g;
}

/* =====================================================================
 * 卡踏（軸心沿 z、踏面水平）
 *   Shimano SPD-SL：後寬前窄的淚滴本體＋不鏽鋼踏板＋前勾＋後扣環與張力螺絲＋軸承座
 *   Look Keo Blade：較長、鼻端較尖，底部後方露出碳纖維片簧
 *   Speedplay Zero：雙面圓盤（上下不鏽鋼板＋外圈卡扣環），細頸連到軸心
 * ===================================================================== */
/** 俯視外框（x 前後、lat 側向距離）；回傳在 shape 平面座標 (x, -side*lat) 的 Shape */
function pedalOutline(rearX, noseX, inner, wRear, wNose, side) {
  const c = inner + wRear / 2, rc = 0.008;
  const P = (x, lat) => [x, -side * lat];
  const sh = new THREE.Shape();
  sh.moveTo(...P(rearX, c - wRear / 2 + rc));
  sh.quadraticCurveTo(...P(rearX, c - wRear / 2), ...P(rearX + rc, c - wRear / 2));
  sh.bezierCurveTo(...P(rearX + 0.03, c - wRear / 2), ...P(noseX - 0.016, c - wNose / 2), ...P(noseX - 0.005, c - wNose / 2));
  sh.quadraticCurveTo(...P(noseX + 0.006, c), ...P(noseX - 0.005, c + wNose / 2));
  sh.bezierCurveTo(...P(noseX - 0.016, c + wNose / 2), ...P(rearX + 0.03, c + wRear / 2), ...P(rearX + rc, c + wRear / 2));
  sh.quadraticCurveTo(...P(rearX, c + wRear / 2), ...P(rearX, c + wRear / 2 - rc));
  sh.closePath();
  return { shape: sh, c };
}
/** 把 Shape 沿 y 擠出（厚度 h），置中於 y = 0 */
function slab(shape, h, bevel = 0.003) {
  const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 28 });
  g.rotateX(-Math.PI / 2); // 擠出方向 → +y；shape 的 y → -z
  g.translate(0, -h / 2, 0);
  return g;
}

function buildPedals(p, vis) {
  const g = new THREE.Group();
  if (vis.style === 'none') return g;
  const bodyMat = paintMat(vis.body, { roughness: 0.42, clearcoatRoughness: 0.25 });
  const plateMat = metalMaterial(vis.plate, 0.22, 1);
  const steel = metalMaterial('#a3a6aa', 0.28, 1);
  const accent = metalMaterial(vis.cleat, 0.4, 0.3);
  const tex = getCarbonTextures();
  const carbonMat = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });

  for (const side of [1, -1]) {
    const a = side > 0 ? CRANK_PHI : CRANK_PHI + Math.PI;
    const E = V(CRANK_LEN * Math.cos(a), CRANK_LEN * Math.sin(a));
    const Z = (lat) => side * lat;
    const at = (x, y, lat) => V(E.x + x, E.y + y, Z(lat));
    const cyl = (r, lat0, lat1, mat, x = 0, y = 0) => { // 沿軸心方向的圓柱
      const m = add(g, new THREE.CylinderGeometry(r, r, Math.abs(lat1 - lat0), 20), mat, at(x, y, (lat0 + lat1) / 2));
      m.rotation.x = Math.PI / 2;
      return m;
    };

    // 軸心（從曲柄外側露出的鋼軸，帶六角）
    cyl(0.0065, 0.071, 0.094, steel);
    const hex = add(g, new THREE.CylinderGeometry(0.0085, 0.0085, 0.006, 6), steel, at(0, 0, 0.077));
    hex.rotation.x = Math.PI / 2;
    if (vis.pod) {                                   // 功率計感測器外殼
      cyl(0.0135, 0.081, 0.093, bodyMat);
      const ring = add(g, new THREE.TorusGeometry(0.0136, 0.0012, 8, 28), accent, at(0, 0, 0.087));
      ring.rotation.x = 0;
    }

    if (vis.style === 'speedplay') {
      cyl(0.0095, 0.092, 0.104, bodyMat);            // 細頸
      const disc = new THREE.Shape(); disc.absarc(0, 0, 0.029, 0, Math.PI * 2, false);
      add(g, slab(disc, 0.009, 0.0025), bodyMat, at(0, 0, 0)).position.z = Z(0.128);
      for (const y of [0.0071, -0.0071]) add(g, new THREE.CylinderGeometry(0.0245, 0.0245, 0.0012, 36), plateMat, at(0, y, 0.128));
      add(g, new THREE.TorusGeometry(0.0305, 0.0016, 8, 48), steel, at(0, 0, 0.128)).rotation.x = Math.PI / 2;
      add(g, new THREE.CylinderGeometry(0.008, 0.008, 0.0026, 20), steel, at(0, 0.0074, 0.128)); // 中央軸承蓋
      continue;
    }

    const look = vis.style === 'look';
    const rearX = look ? -0.05 : -0.043, noseX = look ? 0.042 : 0.034;
    const inner = 0.094, wRear = look ? 0.06 : 0.066, wNose = look ? 0.022 : 0.03, h = look ? 0.011 : 0.012;
    cyl(0.0105, 0.088, 0.1, bodyMat);               // 軸承座
    const { shape, c } = pedalOutline(rearX, noseX, inner, wRear, wNose, side);
    // 本體中空：後半段開窗（真實踏板的減重鏤空），可看到穿過本體的軸心
    const win = pedalOutline(rearX + 0.012, noseX - 0.026, c - (wRear - 0.026) / 2, wRear - 0.026, wNose * 0.55, side).shape;
    const wp = win.getPoints(20);
    if (THREE.ShapeUtils.isClockWise(wp) === THREE.ShapeUtils.isClockWise(shape.getPoints(20))) wp.reverse();
    shape.holes.push(new THREE.Path(wp));
    add(g, slab(shape, h), bodyMat, V(E.x, E.y + 0.002, 0));
    cyl(0.0052, 0.1, c + wRear / 2 - 0.004, steel, 0, 0.002); // 軸心穿過中空本體
    const top = 0.002 + h / 2 + 0.003;
    // 不鏽鋼踏板：只在前半段（後半段是中空窗）
    const { shape: plate } = pedalOutline(noseX - 0.04, noseX - 0.01, c - (wRear * 0.55) / 2, wRear * 0.55, wNose - 0.008, side);
    add(g, slab(plate, 0.0012, 0), plateMat, V(E.x, E.y + top + 0.0006, 0));
    // 前勾：鼻端上方的弧形唇
    const R = look ? 0.009 : 0.011;
    const hook = Array.from({ length: 9 }, (_, k) => { const t = (-80 + k * 20) * Math.PI / 180; return at(noseX - 0.009 + R * Math.cos(t), top + 0.004, c + R * Math.sin(t)); });
    add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hook), 24, 0.0028, 8, false), bodyMat);
    // 後扣環（橫跨後緣的金屬弧）＋支撐＋張力調整螺絲
    const bail = [at(rearX + 0.006, top + 0.002, c - 0.024), at(rearX - 0.001, top + 0.006, c - 0.01), at(rearX - 0.002, top + 0.0065, c), at(rearX - 0.001, top + 0.006, c + 0.01), at(rearX + 0.006, top + 0.002, c + 0.024)];
    add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bail), 24, 0.0026, 8, false), look ? bodyMat : plateMat);
    for (const d of [-0.022, 0.022]) add(g, new RoundedBoxGeometry(0.01, 0.008, 0.006, 2, 0.002), bodyMat, at(rearX + 0.006, top - 0.001, c + d));
    add(g, new THREE.CylinderGeometry(0.0032, 0.0032, 0.004, 6), steel, at(rearX + 0.014, top + 0.001, c));
    add(g, new THREE.BoxGeometry(0.006, 0.0008, 0.012), accent, at(rearX + 0.022, top + 0.0007, c)); // 張力刻度
    if (look) {                                      // 碳纖維片簧：從後端底部往前延伸
      const blade = add(g, new RoundedBoxGeometry(0.056, 0.0022, 0.03, 2, 0.001), carbonMat, at(rearX + 0.026, 0.002 - h / 2 - 0.0042, c));
      blade.rotation.z = -0.06;
    }
  }
  return g;
}

/* =====================================================================
 * 卡鞋（放在車旁地面，世界座標）：鞋底扣片依卡踏系統
 *   SPD-SL 黃色三孔扣片／Look Keo 灰色三孔扣片／Speedplay 四孔圓形扣片
 *   一隻正放、一隻側躺露出鞋底，看得到扣片
 * ===================================================================== */
const SHOE_W = [[0, 0.5], [0.06, 0.72], [0.3, 0.76], [0.62, 1], [0.84, 0.9], [0.96, 0.6], [1, 0.25]];
const SHOE_H = [[0, 0.7], [0.08, 1], [0.3, 0.98], [0.55, 0.66], [0.8, 0.42], [0.95, 0.3], [1, 0.1]];
/** 沿 x 方向 loft：fn(t, ph) → [x, y, z]，兩端封口 */
function loftGeo(NL, NR, fn) {
  const pos = [], idx = [];
  for (let i = 0; i <= NL; i++) for (let j = 0; j <= NR; j++) pos.push(...fn(i / NL, (j / NR) * Math.PI * 2));
  const R = NR + 1;
  for (let i = 0; i < NL; i++) for (let j = 0; j < NR; j++) { const a = i * R + j, b = a + R; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  for (const [ring, flip] of [[0, true], [NL, false]]) {
    let cx = 0, cy = 0, cz = 0;
    for (let j = 0; j < NR; j++) { const k = (ring * R + j) * 3; cx += pos[k]; cy += pos[k + 1]; cz += pos[k + 2]; }
    const c = pos.length / 3;
    pos.push(cx / NR, cy / NR, cz / NR);
    for (let j = 0; j < NR; j++) { const a = ring * R + j; flip ? idx.push(c, a, a + 1) : idx.push(c, a + 1, a); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
function shoeGeo(L, W, H) {
  return loftGeo(40, 40, (t, ph) => {
    const w = W * interp(SHOE_W, t) / 2, h = H * interp(SHOE_H, t);
    const c = Math.cos(ph), sn = Math.sin(ph);
    const z = Math.sign(c) * Math.pow(Math.abs(c), 0.6) * w;
    const y = sn >= 0 ? 0.014 + h * Math.pow(sn, 0.75) : 0.014 + 0.002 * sn;
    return [t * L - L / 2, y, z];
  });
}
function soleGeo(L, W) {
  const sh = new THREE.Shape();
  const N = 32;
  for (let i = 0; i <= N; i++) { const t = i / N; const p = [t * L - L / 2, -(W * interp(SHOE_W, t) / 2 + 0.002)]; i ? sh.lineTo(...p) : sh.moveTo(...p); }
  for (let i = N; i >= 0; i--) { const t = i / N; sh.lineTo(t * L - L / 2, W * interp(SHOE_W, t) / 2 + 0.002); }
  return slab(sh, 0.012, 0.002);
}
function cleatGeo(style) {
  if (style === 'speedplay') { const s = new THREE.Shape(); s.absellipse(0, 0, 0.036, 0.03, 0, Math.PI * 2, false); return slab(s, 0.008, 0.002); }
  const s = new THREE.Shape(); // 三孔扣片：前窄後寬的三角
  const k = style === 'look' ? 1.08 : 1;
  s.moveTo(0.04 * k, 0); s.quadraticCurveTo(0.042 * k, 0.012, 0.02 * k, 0.026); s.lineTo(-0.03 * k, 0.034);
  s.quadraticCurveTo(-0.04 * k, 0.034, -0.04 * k, 0.02); s.lineTo(-0.04 * k, -0.02); s.quadraticCurveTo(-0.04 * k, -0.034, -0.03 * k, -0.034);
  s.lineTo(0.02 * k, -0.026); s.quadraticCurveTo(0.042 * k, -0.012, 0.04 * k, 0);
  return slab(s, 0.009, 0.002);
}
const CLEAT_COLOR = { shimano: '#F2C200', look: '#8A8D90', speedplay: '#1E1E1E' };

export function buildShoes(vis) {
  const g = new THREE.Group();
  if (!vis || vis.style === 'none') return g;
  const L = 0.285, W = 0.1, H = 0.085;
  const upperMat = new THREE.MeshPhysicalMaterial({ color: '#EDEBE6', roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.2, specularIntensity: 0.5 });
  const tex = getCarbonTextures();
  const soleMat = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 });
  const padMat = rubberMat('#151515', 0.8);
  const dialMat = metalMaterial('#1a1a1a', 0.35, 0.6);
  const wireMat = metalMaterial('#9a9da2', 0.3, 0.9);
  const cleatMat = new THREE.MeshPhysicalMaterial({ color: CLEAT_COLOR[vis.style] ?? '#888', roughness: 0.5, specularIntensity: 0.4 });
  const screwMat = metalMaterial('#c0c2c5', 0.25, 1);
  const shoe = (mirror) => {
    const s = new THREE.Group();
    add(s, shoeGeo(L, W, H), upperMat);
    add(s, soleGeo(L, W), soleMat, V(0, 0.006, 0));
    for (const x of [-L * 0.47, L * 0.44]) add(s, new RoundedBoxGeometry(0.028, 0.006, 0.03, 2, 0.002), padMat, V(x, -0.002, 0)); // 腳跟／鞋頭防滑墊
    // 鞋口（腳踝開口，深色內襯）＋鞋舌＋後跟反光片
    const collar = add(s, new THREE.CylinderGeometry(1, 1, 0.006, 32), padMat, V(-L * 0.24, 0.014 + H * 0.97, 0));
    collar.scale.set(0.046, 1, 0.026); collar.rotation.z = -0.12; collar.position.y -= 0.004;
    add(s, sweep([V(-L * 0.12, 0.014 + H * 0.98), V(-L * 0.02, 0.014 + H * 0.86), V(L * 0.1, 0.014 + H * 0.66)], { profile: 'flat', depth: 0.006, width: 0.05, seg: 12 }), upperMat);
    add(s, new RoundedBoxGeometry(0.004, 0.03, 0.026, 2, 0.0018), wireMat, V(-L / 2 - 0.001, 0.014 + H * 0.55, 0));
    // BOA 旋鈕（外側）＋鋼索
    const dial = add(s, new THREE.CylinderGeometry(0.013, 0.014, 0.012, 24), dialMat, V(-L * 0.08, 0.014 + H * 0.8, mirror * W * 0.36));
    dial.rotation.x = mirror * Math.PI / 2 * 0.7;
    for (const x of [-L * 0.02, L * 0.08]) { const w = add(s, new THREE.TorusGeometry(W * 0.4, 0.0012, 6, 24, Math.PI), wireMat, V(x, 0.014 + H * 0.45, 0)); w.rotation.y = Math.PI / 2; }
    // 扣片（鞋底前掌）
    const cx = L * 0.13;
    add(s, cleatGeo(vis.style), cleatMat, V(cx, -0.004, 0));
    const holes = vis.style === 'speedplay' ? [[0.012, 0.012], [0.012, -0.012], [-0.012, 0.012], [-0.012, -0.012]] : [[0.024, 0], [-0.02, 0.018], [-0.02, -0.018]];
    for (const [dx, dz] of holes) add(s, new THREE.CylinderGeometry(0.0032, 0.0032, 0.002, 12), screwMat, V(cx + dx, -0.0095, dz));
    return s;
  };
  // 一雙鞋整齊並排、平放在車旁地面（鞋尖朝車頭方向）
  const sole = 0.0105;                                // 鞋底最低點（扣片底面）到原點的距離
  const left = shoe(-1), right = shoe(1);
  left.position.set(0.3, sole, 0.46);
  right.position.set(0.3, sole, 0.46 + W + 0.022);
  g.add(left, right);
  return g;
}

/* ---------- 對外：分類 → 生成函式 ---------- */
export const PART_BUILDERS = {
  wheels: buildWheels,
  tires: buildTires,
  groupset: buildGroupset,
  cockpit: buildCockpit,
  saddle: buildSaddle,
  pedals: buildPedals,
};
