import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getCarbonTextures, getTireTextures, getLatticeTextures, getRimDecal, getRimPattern, getFoamTextures, FOAM_TILE_M, CARBON_TILE_M, TIRE_TILE_M, LATTICE_TILE_M } from './textures.js';

/*
 * 零件生成：所有函式回傳 THREE.Group，座標為「車架本地」（BB = 原點，x 前、y 上、z 側向，+z = 傳動側），單位 m。
 * p = buildBike.computePoints() 的關鍵點；vis = parts.json 的 visual。
 */
const MM = 0.001;
const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
export const BEAD_R = 0.311;                                     // 700c 胎座半徑（ISO 622）
export const tireOuterR = (width) => BEAD_R + width * MM * 0.88; // 胎高約為胎寬 0.88
const CHAINLINE = 0.044;
export let CRANK_PHI = -0.5;                       // 傳動側曲柄角度（朝前下）
export const CRANK_LEN = 0.1725;                   // 曲柄長度
/** 開發用（照片比對模式）：把曲柄轉到和參考照片相同的角度 */
export function setCrankPhi(v) { CRANK_PHI = v; }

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
  if (type === 'blade') {           // 前緣尖銳、後緣圓（Tarmac SL8 頭管鼻錐）
    return [c, s * Math.pow((1 - c) / 2, 0.55) * 1.25];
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
function revolve(prof, segs, { uLen, vLen, wave } = {}) {
  const n = prof.length;
  // wave：內緣沿圓周起伏（Zipp 858 NSW 的 Sawtooth Wave、ENVE 細波紋）——越靠內緣位移越大，胎座不動
  const rMax = Math.max(...prof.map((q) => q[0])), rMin = Math.min(...prof.map((q) => q[0]));
  const waveAt = (th, r) => (wave ? wave.amp * (0.5 + 0.5 * Math.cos(wave.n * th)) * Math.min(1, Math.max(0, (rMax - r) / (rMax - rMin))) ** 1.4 : 0);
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
      const [r0, z] = prof[j % n], [nr, nz] = nrm[j % n];
      const r = r0 - waveAt(th, r0);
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

/**
 * visual：rimDepth／rimWidth（前輪；rimDepthRear／rimWidthRear 給前後不同框的輪組）、material、finish（gloss｜matte）、
 *   wave {amp(mm), n}（內緣波浪）、pattern（hexfin｜sawtooth｜trip 框面紋路）、spokes（前；spokesRear）、blade（扁輻）、rearDisc
 */
function buildWheels(p, vis) {
  const g = new THREE.Group();
  const carbon = vis.material === 'carbon';
  const gloss = vis.finish === 'gloss';
  const rimMat = carbon
    ? new THREE.MeshPhysicalMaterial({ color: gloss ? '#1b1b1e' : '#202023', roughness: gloss ? 0.3 : 0.6, clearcoat: gloss ? 1 : 0.25, clearcoatRoughness: gloss ? 0.06 : 0.4, specularIntensity: 0.5 })   // 單向碳（UD）素面：輪框看不到編織紋
    : metalMaterial(vis.rimColor, 0.38, 0.55);
  const hubMat = metalMaterial(vis.hubColor, 0.35, 0.8);
  const spokeMat = metalMaterial('#141414', 0.4, 0.7);
  const wave = vis.wave ? { amp: vis.wave.amp * MM, n: vis.wave.n } : null;

  const wheels = [
    { c: p.rear, fl: [[0.02, 0.024], [-0.034, 0.026]], body: 0.065, cross: 1.5, depth: vis.rimDepthRear ?? vis.rimDepth, width: vis.rimWidthRear ?? vis.rimWidth, n: vis.spokesRear ?? vis.spokes, disc: !!vis.rearDisc },
    { c: p.front, fl: [[0.034, 0.022], [-0.034, 0.024]], body: 0.05, cross: 0, depth: vis.rimDepth, width: vis.rimWidth, n: vis.spokes },
  ];
  // 輪框：前後框高相同就共用 geometry
  const rimCache = new Map();
  const rimFor = (depth, width, wv) => {
    const key = `${depth}-${width}-${!!wv}`;
    if (rimCache.has(key)) return rimCache.get(key);
    const prof = rimProfile(depth, width, !carbon);
    let perim = 0;
    prof.forEach((q, i) => { const r = prof[(i + 1) % prof.length]; perim += Math.hypot(r[0] - q[0], r[1] - q[1]); });
    const out = {
      rim: revolve(prof, 200, { wave: wv }),
      flat: revolve(prof, 200, { wave: wv }),                     // 0..1 UV：貼紙、框面紋路
      perimMm: perim / MM,
    };
    rimCache.set(key, out);
    return out;
  };
  const circMm = 2 * Math.PI * (BEAD_R - 0.02) / MM;
  const spokeGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
  const spokes = new THREE.InstancedMesh(spokeGeo, spokeMat, wheels.reduce((s, w) => s + (w.disc ? 0 : w.n), 0));
  spokes.castShadow = true;
  const bw = vis.blade ? 0.0024 : 0.0019, bt = vis.blade ? 0.0009 : 0.0019;     // 扁輻：輪面方向寬、側向薄
  const m4 = new THREE.Matrix4(), Zw = V(0, 0, 1);
  let k = 0;
  for (const w of wheels) {
    const R = rimFor(w.depth, w.width, w.disc ? null : wave);          // 碟輪（Super-9）是整片碟，沒有波浪內緣與凹點
    add(g, R.rim, rimMat, w.c);
    add(g, R.flat, new THREE.MeshStandardMaterial({ map: getRimDecal(String(vis.label ?? w.depth), true), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, roughness: 0.35 }), w.c).castShadow = false;
    if (vis.pattern && !w.disc) {
      const pt = getRimPattern(vis.pattern, circMm, R.perimMm);
      const patMat = new THREE.MeshPhysicalMaterial({ color: '#232326', normalMap: pt.normal, normalScale: new THREE.Vector2(1.2, 1.2), alphaMap: pt.alpha, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.2 });
      add(g, R.flat, patMat, w.c).castShadow = false;
    }
    const rimInner = BEAD_R - w.depth * MM + 0.004;
    if (w.disc) {
      // 透鏡形碟輪：花鼓處最厚、往輪框收窄，兩面以同一個旋轉體封閉；側面有氣嘴蓋
      const r0 = 0.024, r1 = rimInner + 0.008, half = w.width * MM * 0.45, prof = [];
      const zAt = (t) => lerp(0.026, half, Math.pow(t, 0.7));
      for (let i = 0; i <= 16; i++) { const t = i / 16; prof.push([lerp(r0, r1, t), zAt(t)]); }
      for (let i = 16; i >= 0; i--) { const t = i / 16; prof.push([lerp(r0, r1, t), -zAt(t)]); }
      add(g, revolve(prof, 96, { uLen: CARBON_TILE_M, vLen: CARBON_TILE_M }), rimMat, w.c);
      const cap = add(g, new THREE.CylinderGeometry(0.026, 0.026, 0.056, 24), hubMat, w.c);
      cap.rotation.x = Math.PI / 2;
      const tv = (r1 - 0.03 - r0) / (r1 - r0), rv = r1 - 0.03, av = -2.2;            // 氣嘴孔小蓋（兩側）
      for (const sgn of [1, -1]) {
        const vc = add(g, new THREE.CylinderGeometry(0.0085, 0.0085, 0.0016, 20), metalMaterial('#9a9da2', 0.3, 1), w.c.clone().add(V(rv * Math.cos(av), rv * Math.sin(av), sgn * (zAt(tv) + 0.0006))));
        vc.rotation.x = Math.PI / 2;
      }
      continue;
    }
    const body = add(g, new THREE.CylinderGeometry(0.012, 0.012, w.body * 2, 20), hubMat, w.c);
    body.rotation.x = Math.PI / 2;
    for (const [z, r] of w.fl) {
      const fl = add(g, new THREE.CylinderGeometry(r, r, 0.003, 28), hubMat, w.c.clone().add(V(0, 0, z)));
      fl.rotation.x = Math.PI / 2;
    }
    for (let i = 0; i < w.n; i++) {
      const side = i % 2;
      const [fz, fr] = w.fl[side];
      const th = (i / w.n) * Math.PI * 2;
      const thR = th + (side ? -1 : 1) * (w.cross * 2 * Math.PI) / w.n * (i % 4 < 2 ? 1 : -1);
      const a = w.c.clone().add(V(fr * Math.cos(th), fr * Math.sin(th), fz));
      const b = w.c.clone().add(V(rimInner * Math.cos(thR), rimInner * Math.sin(thR), Math.sign(fz) * 0.003));
      const dir = b.clone().sub(a), len = dir.length();
      dir.normalize();
      const X = new THREE.Vector3().crossVectors(dir, Zw).normalize(), Zs = new THREE.Vector3().crossVectors(X, dir);  // X：輪面內垂直輻條的方向
      m4.makeBasis(X.multiplyScalar(bw), dir.clone().multiplyScalar(len), Zs.multiplyScalar(bt));
      m4.setPosition(a.clone().lerp(b, 0.5));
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
  const mods = p.mods ?? {};
  const CL = (mods.crank?.length ?? CRANK_LEN * 1000) / 1000;       // 曲柄長度（改裝選項）
  const pm = mods.powermeter?.type ?? 'none';
  const ospw = !!mods.pulley?.oversized;
  const sram = vis.style === 'sram';
  const crankMat = metalMaterial(vis.crankColor, vis.roughness, vis.metalness);
  const accentMat = metalMaterial(vis.accent, 0.3, sram ? 0.2 : 0.9);
  const ringMat = metalMaterial(sram ? '#1a1a1a' : '#2b2c2e', 0.35, 0.85);
  const steelMat = metalMaterial('#a9abaf', 0.3, 1.0);
  const darkMat = metalMaterial('#1d1d1f', 0.45, 0.6);

  // ---- 曲柄組 ----
  const [big, small] = mods.chainring?.rings ?? vis.chainrings;
  const Rb = pitchR(big), Rs = pitchR(small);
  add(g, gearGeo(big, Rb - 0.014, 0.0032), ringMat, V(0, 0, 0.047));
  add(g, gearGeo(small, Rs - 0.012, 0.0032), ringMat, V(0, 0, 0.039));
  const phi = CRANK_PHI;
  if (pm === 'dual') {   // 雙邊大盤式功率計：實心碟狀 spider（內含應變規），外圈一圈感測器飾環＋電池蓋
    const s = new THREE.Shape(); s.absarc(0, 0, Rs - 0.006, 0, Math.PI * 2, false);
    const sg = new THREE.ExtrudeGeometry(s, { depth: 0.008, bevelEnabled: true, bevelThickness: 0.0015, bevelSize: 0.0015, bevelSegments: 2, curveSegments: 48 }); sg.translate(0, 0, -0.004);
    add(g, sg, darkMat, V(0, 0, 0.053));
    add(g, new THREE.TorusGeometry(Rs - 0.012, 0.0016, 8, 64), accentMat, V(0, 0, 0.0585));
    add(g, new THREE.CylinderGeometry(0.011, 0.011, 0.004, 20), steelMat, V(0.03 * Math.cos(phi + 2.4), 0.03 * Math.sin(phi + 2.4), 0.059)).rotation.x = Math.PI / 2;
    for (let i = 0; i < 4; i++) { const a = phi + (i / 4) * Math.PI * 2 + Math.PI / 4, L = Rb - 0.008; add(g, new RoundedBoxGeometry(L - Rs + 0.02, 0.016, 0.005, 2, 0.002), darkMat, V(((L + Rs - 0.02) / 2) * Math.cos(a), ((L + Rs - 0.02) / 2) * Math.sin(a), 0.051), a); }
  } else if (sram) {   // SRAM：一體式盤狀 spider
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
  const armGeo = crankArmGeo(CL);
  add(g, armGeo, crankMat, V(0, 0, 0.066), phi);
  add(g, armGeo, crankMat, V(0, 0, -0.066), phi + Math.PI);
  if (pm === 'single') {
    // 單邊曲柄式功率計：左曲柄內側的感測器盒（黃色飾條）
    const a = phi + Math.PI, r = CL * 0.42;
    add(g, new RoundedBoxGeometry(0.05, 0.016, 0.009, 2, 0.003), darkMat, V(r * Math.cos(a), r * Math.sin(a), -0.0565), a);
    add(g, new THREE.BoxGeometry(0.03, 0.003, 0.0015), metalMaterial('#e8c21a', 0.4, 0.3), V(r * Math.cos(a), r * Math.sin(a), -0.0515), a);
  }
  // 曲柄外側飾條（Dura-Ace 亮銀 / SRAM 紅）
  const stripe = add(g, new THREE.BoxGeometry(0.12, 0.005, 0.002), accentMat, V(0.09 * Math.cos(phi), 0.09 * Math.sin(phi), 0.0745), phi);
  stripe.castShadow = false;
  const spindle = add(g, new THREE.CylinderGeometry(0.012, 0.012, 0.14, 20), steelMat);
  spindle.rotation.x = Math.PI / 2;
  for (const z of [0.066, -0.066]) add(g, new THREE.CylinderGeometry(0.009, 0.009, 0.012, 16), steelMat, V(CL * Math.cos(z > 0 ? phi : phi + Math.PI), CL * Math.sin(z > 0 ? phi : phi + Math.PI), z)).rotation.x = Math.PI / 2;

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
  // 加大導輪（OSPW）：17T / 19T 導輪＋較長的碳纖維導輪架
  const S = p.rear, Rc = pitchR(teeth[cogIdx]), rp = pitchR(ospw ? 17 : 11), rp2 = pitchR(ospw ? 19 : 11);
  const P1 = S.clone().add(V(-0.004, -(Rc + (ospw ? 0.036 : 0.032)), CHAINLINE));
  const P2 = P1.clone().add(ospw ? V(0.03, -0.095, 0) : V(0.024, -0.072, 0));
  const hanger = S.clone().add(V(0.004, -0.012, 0.068));
  const knuckle = P1.clone().add(V(-0.02, 0.008, 0.024));
  barBetween(g, hanger, knuckle, 0.024, 0.02, crankMat, 0.006);
  add(g, new RoundedBoxGeometry(0.026, 0.026, 0.024, 2, 0.008), crankMat, knuckle);
  add(g, new RoundedBoxGeometry(0.02, 0.012, 0.004, 2, 0.002), accentMat, hanger.clone().lerp(knuckle, 0.5).add(V(0, 0, 0.012)));
  const cageMat = ospw ? new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: getCarbonTextures().map, normalMap: getCarbonTextures().normal, roughness: 0.35, clearcoat: 1 }) : null;
  for (const dz of [-0.008, 0.008]) barBetween(g, P1.clone().add(V(0, 0, dz)), P2.clone().add(V(0, 0, dz)), ospw ? 0.05 : 0.03, 0.002, ospw ? cageMat : dz > 0 ? crankMat : darkMat, ospw ? 0.012 : 0.0009);
  add(g, gearGeo(ospw ? 17 : 11, 0.004, 0.003, 0.003), darkMat, P1);
  add(g, gearGeo(ospw ? 19 : 11, 0.004, 0.003, 0.003), darkMat, P2);
  if (ospw) for (const P of [P1, P2]) add(g, new THREE.CylinderGeometry(0.008, 0.008, 0.02, 16), metalMaterial('#d8312a', 0.4, 0.3), P).rotation.x = Math.PI / 2; // 陶瓷培林軸心（紅色）

  // ---- 鏈條 ----
  const arcPts = (c, r, a0, a1, n) => Array.from({ length: n }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / (n - 1)) * Math.PI / 180; return V(c.x + r * Math.cos(a), c.y + r * Math.sin(a), CHAINLINE); });
  const O = V(0, 0);
  const path = [
    ...arcPts(O, Rb, -95, 90, 9),       // 大盤：下 → 前 → 上
    ...arcPts(S, Rc, 90, 250, 6),       // 飛輪：上 → 後 → 下
    ...arcPts(P1, rp, 20, -100, 4),     // 導輪前側
    ...arcPts(P2, rp2, 170, 280, 4),    // 張力輪後下方
  ];
  const chainCurve = new THREE.CatmullRomCurve3(path, true, 'centripetal');
  const nLinks = Math.round(chainCurve.getLength() / 0.0127);
  // 鏈節：外片（亮銀）／內片（深色）交替，每節一顆滾子；全部用 InstancedMesh（3 個 draw call）
  const plateGeo = new RoundedBoxGeometry(0.0158, 0.0076, 0.0011, 2, 0.0034);
  const outerP = new THREE.InstancedMesh(plateGeo, metalMaterial('#9a9da2', 0.32, 1), nLinks);
  const innerP = new THREE.InstancedMesh(plateGeo, metalMaterial('#3e4044', 0.45, 0.9), nLinks);
  const rollers = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0039, 0.0039, 0.0058, 10), metalMaterial('#7d8085', 0.35, 1), nLinks);
  [outerP, innerP, rollers].forEach((m) => { m.castShadow = true; });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), X = V(1, 0, 0), Zr = new THREE.Quaternion().setFromAxisAngle(X, Math.PI / 2);
  for (let i = 0; i < nLinks; i++) {
    const t = i / nLinks, pt = chainCurve.getPointAt(t);
    q.setFromUnitVectors(X, chainCurve.getTangentAt(t));
    const outer = i % 2 === 0, half = outer ? 0.0041 : 0.0029;
    const plates = outer ? outerP : innerP;
    for (const sgn of [1, -1]) {
      m4.compose(pt.clone().add(V(0, 0, sgn * half)), q, V(1, outer ? 1 : 0.92, 1));
      plates.setMatrixAt(sgn > 0 ? i : (i + Math.floor(nLinks / 2)) % nLinks, m4);
    }
    const ra = chainCurve.getPointAt((t + 0.5 / nLinks) % 1);
    m4.compose(ra, Zr, V(1, 1, 1));
    rollers.setMatrixAt(i, m4);
  }
  g.add(outerP, innerP, rollers);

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
  // 碟盤尺寸（改裝選項，預設前後 160mm）：卡鉗位置跟著半徑走
  const RF = (mods.rotor?.front ?? 160) / 2000, RR = (mods.rotor?.rear ?? 160) / 2000;
  rotor(p.front, RF, -0.05);
  rotor(p.rear, RR, -0.058);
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
  // 全內走線：油管出卡鉗後很快就鑽進前叉腿／後下叉，只露出一小段
  caliper(p.front, RF, fz, forkAng + 0.55, [p.front.clone().lerp(p.htBot, 0.1).add(V(0.004, 0, -0.05)), p.front.clone().lerp(p.htBot, 0.16).add(V(0.0, 0, -0.046))]);
  caliper(p.rear, RR, rz, 0.45, [p.rear.clone().lerp(V(0, 0), 0.12).add(V(0, 0.022, -0.064)), p.rear.clone().lerp(V(0, 0), 0.17).add(V(0, 0.016, -0.064))]);
  return g;
}

/* =====================================================================
 * 把手：分離式（龍頭＋圓彎把）／一體式（扁平空力上把）＋握把變把
 * ===================================================================== */
function subCurve(curve, t0, t1, n = 16) {
  return new THREE.CatmullRomCurve3(Array.from({ length: n }, (_, i) => curve.getPoint(t0 + ((t1 - t0) * i) / (n - 1))));
}

/** 把手幾何（龍頭位置、左右彎把曲線）：把手與變把共用 */
/** 把手寬度／龍頭長度的改裝選項覆蓋把手原本的尺寸（把手、變把、車表共用同一套幾何） */
const fitVis = (p, vis) => ({ ...vis, barWidth: p.mods?.barwidth?.width ?? vis.barWidth, stemLength: p.mods?.stem?.length ?? vis.stemLength });
export function cockpitLayout(p, vis0) {
  const vis = fitVis(p, vis0);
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

/* =====================================================================
 * 三鐵 / 計時休息把
 * visual：extensionShape（straight | s-bend | ski | mantis | monocoque | wrap）、base（standard | integrated）、
 *         riserHeight（手墊墊高 mm）、extensionAngle（高手位上傾角）、padType（flat | cup | deep-cup | wrap）、padWidth、extLength
 * 「堆高」改裝分類（p.mods.riser）再往上加
 * ===================================================================== */
export function ttLayout(p, vis0) {
  const vis = fitVis(p, vis0);
  const style = vis.extensionShape ?? 'straight', integrated = vis.base === 'integrated';
  const c0 = p.htTop.clone().addScaledVector(p.steer, -(0.012 + 0.021));
  const a = -10 * Math.PI / 180;
  const dir = V(p.steerN.x * Math.cos(a) - p.steerN.y * Math.sin(a), p.steerN.x * Math.sin(a) + p.steerN.y * Math.cos(a));
  const barC = c0.clone().addScaledVector(dir, vis.stemLength * MM);
  const hw = vis.barWidth * MM / 2;
  const padH = ((vis.riserHeight ?? vis.padStack ?? 70) + (p.mods?.riser?.height ?? 0)) * MM;
  const ext = (vis.extLength ?? 340) * MM;
  const padZ = (vis.padWidth ?? 160) * MM / 2;
  const horns = {}, exts = {}, pads = {};
  for (const s of [1, -1]) {
    horns[s] = integrated
      ? new THREE.CatmullRomCurve3([V(0, 0, 0), V(0, 0.002, s * 0.13), V(0.004, 0, s * (hw - 0.04)), V(0.04, -0.008, s * hw), V(0.12, -0.03, s * (hw - 0.002)), V(0.16, -0.044, s * (hw - 0.008))].map((v) => v.add(barC)), false, 'centripetal')
      : new THREE.CatmullRomCurve3([V(0, 0, 0), V(0, 0, s * 0.12), V(0.008, -0.003, s * (hw - 0.05)), V(0.05, -0.012, s * hw), V(0.12, -0.032, s * (hw - 0.004)), V(0.165, -0.046, s * (hw - 0.01))].map((v) => v.add(barC)), false, 'centripetal');
    pads[s] = barC.clone().add(V(integrated ? -0.03 : -0.045, padH + 0.014, s * padZ));
    const e0 = pads[s].clone().add(V(-0.04, -0.026, -s * (padZ - 0.068)));
    const P = (x, y, z = 0) => e0.clone().add(V(x, y, -s * z));
    let pts;
    if (style === 's-bend') pts = [P(0, 0), P(ext * 0.32, -0.02, 0.006), P(ext * 0.58, -0.012, 0.01), P(ext * 0.8, 0.026, 0.014), P(ext * 0.92, 0.038, 0.015), P(ext, 0.039, 0.015)];
    else if (style === 'ski') pts = [P(0, 0), P(ext * 0.5, 0, 0.006), P(ext * 0.74, 0.008, 0.01), P(ext * 0.88, 0.045, 0.02), P(ext, 0.088, 0.036)];
    else if (style === 'mantis') {
      const ang = (vis.extensionAngle ?? 20) * Math.PI / 180, c = Math.cos(ang), sn = Math.sin(ang);
      pts = [P(0, 0), P(ext * 0.45 * c, ext * 0.45 * sn, 0.006), P(ext * 0.88 * c, ext * 0.88 * sn, 0.012), P(ext * c + 0.01, ext * sn + 0.012, 0.016)];
    } else if (style === 'monocoque') pts = [P(0.02, 0.006), P(ext * 0.45, 0.004, 0.01), P(ext * 0.78, 0.012, 0.016), P(ext * 0.92, 0.05, 0.022), P(ext, 0.092, 0.026)];
    else if (style === 'wrap') pts = [P(0.26, 0.022, 0.012), P(ext * 0.82, 0.026, 0.016), P(ext * 0.94, 0.05, 0.018), P(ext, 0.085, 0.02)];
    else pts = [P(0, 0), P(ext * 0.5, 0, 0.008), P(ext, 0.002, 0.014)];
    // 延伸把上翹：真實的休息把多半往上傾 8–15°（高手位款上面已經用 extensionAngle 建好，不重複旋轉）
    if (style !== 'mantis') {
      const up = ((vis.extensionAngle ?? 10) * Math.PI) / 180, c = Math.cos(up), sn = Math.sin(up);
      for (const q of pts) { const dx = q.x - e0.x, dy = q.y - e0.y; q.x = e0.x + dx * c - dy * sn; q.y = e0.y + dx * sn + dy * c; }
    }
    exts[s] = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  }
  return { c0, dir, barC, hw, padH, padZ, ext, horns, exts, pads, style, integrated, steerTilt: -(Math.PI / 2 - p.ha) };
}

/**
 * U 形殼的 loft（臂托碗、全包覆前臂殼）：每個截面是一段開口朝上的弧（外圈＋內圈＝有厚度），沿 x 方向縫合
 * section = { x, y, z, r（半寬）, d（下方深度）, open（開口半角，0 = 全封閉，π/2 = 半圓）, t（殼厚） }
 */
function uLoft(sections, N = 22, uvTile = 0) {
  const pos = [], uv = [], idx = [];
  const R = N * 2;
  sections.forEach((sc, k) => {
    const a0 = Math.PI / 2 + sc.open, a1 = Math.PI * 2.5 - sc.open; // 從左上沿底部繞到右上
    const ring = [];
    for (let i = 0; i < N; i++) { const th = a0 + ((a1 - a0) * i) / (N - 1); ring.push([sc.r * Math.cos(th), sc.d * Math.sin(th)]); }
    for (let i = N - 1; i >= 0; i--) { const th = a0 + ((a1 - a0) * i) / (N - 1); ring.push([(sc.r - sc.t) * Math.cos(th), (sc.d - sc.t) * Math.sin(th)]); }
    ring.forEach(([z, y], i) => {
      pos.push(sc.x, sc.y + y, sc.z + z);
      uv.push(uvTile ? sc.x / uvTile : k / (sections.length - 1), uvTile ? (i / R) * (Math.PI * (sc.r + sc.d)) / uvTile : i / R);
    });
  });
  for (let k = 0; k < sections.length - 1; k++) for (let i = 0; i < R; i++) {
    const a = k * R + i, b = k * R + ((i + 1) % R), c = a + R, d = b + R;
    idx.push(a, c, b, b, c, d);
  }
  // 兩端：外圈與內圈之間的帶狀封口
  for (const [k, flip] of [[0, true], [sections.length - 1, false]]) {
    for (let i = 0; i < N - 1; i++) {
      const o0 = k * R + i, o1 = o0 + 1, i0 = k * R + (R - 1 - i), i1 = i0 - 1;
      flip ? idx.push(o0, o1, i0, o1, i1, i0) : idx.push(o0, i0, o1, o1, i0, i1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** 臂托：U 形碗（cup / deep-cup）或平板（flat），內側海綿墊；回傳碗底中心（給延伸把銜接） */
function addArmPad(g, pc, s, type, carbonMat, foamMat, alloy) {
  if (type === 'flat') {
    add(g, new RoundedBoxGeometry(0.12, 0.007, 0.082, 2, 0.003), alloy, pc.clone().add(V(0, -0.01, 0)));
    add(g, new RoundedBoxGeometry(0.11, 0.016, 0.074, 3, 0.007), foamMat, pc.clone().add(V(0, -0.0005, 0)));
    return pc.clone().add(V(0, -0.014, 0));
  }
  const deep = type === 'deep-cup';
  const L = deep ? 0.13 : 0.11, r = deep ? 0.046 : 0.044, d = deep ? 0.04 : 0.028, open = deep ? 0.75 : 1.05;
  const secs = [], liner = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8, x = pc.x - L / 2 + t * L;
    const k = Math.sin(Math.PI * Math.min(1, 0.25 + t * 0.75)) * 0.15 + 0.85;   // 後緣略收
    secs.push({ x, y: pc.y + 0.008, z: pc.z, r: r * k, d: d * k, open, t: 0.0035 });
    liner.push({ x, y: pc.y + 0.008, z: pc.z, r: r * k - 0.0038, d: d * k - 0.0038, open: open + 0.12, t: 0.007 });
  }
  add(g, uLoft(secs, 22, CARBON_TILE_M), carbonMat);
  add(g, uLoft(liner, 18, FOAM_TILE_M), foamMat);
  return pc.clone().add(V(0, 0.008 - d, 0));
}

function buildTTCockpit(p, vis) {
  const g = new THREE.Group();
  const barMat = paintMat(vis.color, { roughness: 0.45, clearcoatRoughness: 0.15 });
  const tex = getCarbonTextures(), foam = getFoamTextures();
  const carbonMat = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.1 });
  const alloy = metalMaterial('#2b2c2f', 0.4, 0.7);
  const boltMat = metalMaterial('#b0b2b5', 0.25, 1);
  const foamMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: foam.map, normalMap: foam.normal, roughness: 0.95, specularIntensity: 0.15 });
  const tapeMat = rubberMat(tapeColor(p, vis), 0.8);
  const L = ttLayout(p, vis);
  const padType = vis.padType ?? 'flat';

  // 一體式空力龍頭＋上蓋
  add(g, sweep([L.c0.clone().addScaledVector(L.dir, -0.015), L.c0.clone().lerp(L.barC, 0.5), L.barC.clone().add(V(0.012, 0))], { profile: 'aero', depth: [0.05, 0.048, 0.044], width: [0.04, 0.036, 0.034], seg: 16 }), barMat);
  add(g, new THREE.CylinderGeometry(0.024, 0.026, 0.04, 28), barMat, L.c0, L.steerTilt);

  for (const s of [1, -1]) {
    // 基座把：一般款＝翼型中段＋牛角；整合式＝寬扁翼型（較寬、較薄）
    const horn = L.horns[s];
    add(g, sweep(subCurve(horn, 0, 0.6, 16).points, { profile: 'aero', depth: L.integrated ? [0.06, 0.058, 0.032] : [0.038, 0.04, 0.03], width: L.integrated ? [0.014, 0.013, 0.02] : [0.018, 0.016, 0.02], seg: 24, caps: false }), L.integrated ? carbonMat : barMat);
    add(g, new THREE.TubeGeometry(subCurve(horn, 0.58, 1, 12), 24, 0.0125, 14, false), tapeMat);
    const end = horn.getPoint(1), tan = horn.getTangentAt(1);
    add(g, new THREE.CylinderGeometry(0.0126, 0.0126, 0.006, 16), rubberMat('#0e0e0e', 0.6), end).quaternion.setFromUnitVectors(V(0, 1, 0), tan);

    // 墊高：一般款＝墊圈塔；整合式＝臂托直接鎖在基座把上（短座＋堆高墊片）
    const pc = L.pads[s];
    const towerBase = L.barC.clone().add(V(pc.x - L.barC.x, 0.01, s * L.padZ));
    const towerH = pc.y - 0.014 - towerBase.y;
    if (towerH > 0.012) {
      const n = Math.max(1, Math.round(towerH / 0.01));
      for (let k = 0; k < n; k++) add(g, L.integrated ? new RoundedBoxGeometry(0.05, 0.0095, 0.034, 2, 0.003) : new THREE.CylinderGeometry(0.017, 0.017, 0.0095, 22), k % 2 ? alloy : barMat, towerBase.clone().add(V(0, 0.005 + k * (towerH / n), 0)));
      for (const dx of [-0.012, 0.012]) add(g, new THREE.CylinderGeometry(0.0025, 0.0025, towerH, 8), boltMat, towerBase.clone().add(V(dx, towerH / 2, 0)));
    }

    // 臂托＋延伸把（依款式）
    const ex = L.exts[s];
    if (L.style === 'wrap') {
      // 全包覆前臂殼：手肘處深 U（側邊包到前臂約 2/3 高）→ 手腕處窄橢圓，再和延伸把融合成一體
      const secs = [], liner = [], n = 12, len = 0.27;
      for (let i = 0; i <= n; i++) {
        const t = i / n, x = pc.x - 0.07 + t * len;
        const r = lerp(0.05, 0.03, Math.pow(t, 0.9)), d = lerp(0.052, 0.03, t), open = lerp(0.95, 0.72, t); // 開口朝上，側邊約包到前臂 2/3 高
        const y = pc.y + 0.026 + 0.006 * t;
        secs.push({ x, y, z: pc.z - s * 0.006 * t, r, d, open, t: 0.004 });
        liner.push({ x, y, z: pc.z - s * 0.006 * t, r: r - 0.0045, d: d - 0.0045, open: open + 0.12, t: 0.006 });
      }
      add(g, uLoft(secs, 26, CARBON_TILE_M), carbonMat);
      add(g, uLoft(liner, 20, FOAM_TILE_M), foamMat);
      // 殼底沿到延伸把的流線外殼
      add(g, sweep([V(pc.x - 0.05, pc.y - 0.02, pc.z), V(pc.x + 0.12, pc.y - 0.004, pc.z - s * 0.004), ...ex.getPoints(10).slice(1)], { profile: 'flat', depth: [0.03, 0.03, 0.02], width: [0.07, 0.05, 0.024], seg: 48 }), carbonMat);
      add(g, new RoundedBoxGeometry(0.05, 0.02, 0.04, 2, 0.006), alloy, pc.clone().add(V(-0.01, -0.028, 0)));
      continue;
    }
    const cupType = L.style === 'monocoque' ? 'deep-cup' : padType;
    const bottom = addArmPad(g, pc, s, cupType, carbonMat, foamMat, alloy);
    if (cupType !== 'flat') add(g, new RoundedBoxGeometry(0.06, 0.012, 0.04, 2, 0.004), alloy, bottom.clone().add(V(0, -0.006, 0))); // 臂托底座
    if (L.style === 'monocoque') {
      // 一體成型「湯匙」：從臂托底部往前延伸、逐漸收窄的扁平碳纖維殼，前段折彎向上成握把
      add(g, sweep([bottom.clone().add(V(-0.03, 0.004, 0)), bottom.clone().add(V(0.05, 0.003, -s * 0.003)), ...ex.getPoints(12).slice(1)], { profile: 'flat', depth: [0.024, 0.022, 0.02], width: [0.07, 0.044, 0.026], seg: 56 }), carbonMat);
      continue;
    }
    if (L.style === 'straight') {
      // 入門款：圓鋁管延伸把，從手墊下方兩組夾具穿出
      add(g, sweep(ex.getPoints(16), { profile: 'round', depth: 0.0224, width: 0.0224, seg: 32 }), alloy);
    } else {
      // 碳纖維延伸把：扁橢圓截面（上下薄、左右寬），尾段收細
      add(g, sweep(ex.getPoints(20), { profile: 'flat', depth: [0.02, 0.019, 0.018], width: [0.026, 0.024, 0.022], seg: 48 }), carbonMat);
    }
    for (const t of [0.03, 0.17]) {
      const c = ex.getPoint(t);
      add(g, new RoundedBoxGeometry(0.026, 0.032, 0.034, 2, 0.006), alloy, c.clone().add(V(0, 0.004, 0)));
      add(g, new THREE.CylinderGeometry(0.0028, 0.0028, 0.038, 8), boltMat, c.clone().add(V(0, 0.004, 0))).rotation.x = Math.PI / 2;
    }
  }
  // 兩支延伸把之間的連接橋（碼表、水袋固定座）：整合式與碳纖維款才有
  if (L.style !== 'straight' && L.style !== 'monocoque' && L.style !== 'wrap') {
    const bt = L.integrated ? 0.55 : 0.5;
    const bA = L.exts[1].getPoint(bt), bB = L.exts[-1].getPoint(bt);
    const bridge = add(g, new THREE.CylinderGeometry(0.007, 0.007, bA.distanceTo(bB), 12), alloy, bA.clone().lerp(bB, 0.5).add(V(0, -0.012, 0)));
    bridge.rotation.x = Math.PI / 2;
    for (const q of [bA, bB]) add(g, new RoundedBoxGeometry(0.02, 0.028, 0.026, 2, 0.006), alloy, q.clone().add(V(0, -0.004, 0)));
    if (L.integrated) add(g, new RoundedBoxGeometry(0.034, 0.008, 0.024, 2, 0.002), alloy, bA.clone().lerp(bB, 0.5).add(V(0.012, 0.0, 0))); // 碼表座
  }

  if (vis.hydration) {
    // 前置空力水袋：兩支延伸把中間的扁平水壺、注水口＋防濺海綿、吸管＋咬嘴
    const bA = L.exts[1].getPoint(0.5), bB = L.exts[-1].getPoint(0.5);
    const bc = bA.clone().lerp(bB, 0.5).add(V(0.01, -0.042, 0));
    const bottleMat = new THREE.MeshPhysicalMaterial({ color: '#1d1f22', roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2 });
    const bottle = add(g, new THREE.CapsuleGeometry(0.034, 0.16, 8, 24), bottleMat, bc);
    bottle.rotation.z = Math.PI / 2; bottle.scale.set(1, 1, 0.72);
    add(g, new RoundedBoxGeometry(0.17, 0.006, 0.03, 2, 0.002), metalMaterial(vis.accent ?? '#ff5a1f', 0.4, 0.3), bc.clone().add(V(0, -0.026, 0)));
    const cap = bc.clone().add(V(-0.05, 0.034, 0));
    add(g, new THREE.CylinderGeometry(0.02, 0.022, 0.012, 20), rubberMat('#2a2a2a', 0.6), cap);
    add(g, new THREE.TorusGeometry(0.016, 0.004, 8, 20), rubberMat('#c9c3b8', 0.95), cap.clone().add(V(0, 0.008, 0))).rotation.x = Math.PI / 2;
    const straw = new THREE.CatmullRomCurve3([cap.clone().add(V(0.012, 0.008, 0)), cap.clone().add(V(0.01, 0.07, 0)), cap.clone().add(V(-0.03, 0.13, 0)), cap.clone().add(V(-0.07, 0.15, 0))]);
    add(g, new THREE.TubeGeometry(straw, 32, 0.0035, 8, false), new THREE.MeshPhysicalMaterial({ color: '#d8d6d0', roughness: 0.3, transmission: 0.3, thickness: 0.002 }));
    const bite = add(g, new THREE.CylinderGeometry(0.006, 0.0045, 0.018, 12), rubberMat('#2b2b2b', 0.5), straw.getPoint(1));
    bite.quaternion.setFromUnitVectors(V(0, 1, 0), straw.getTangentAt(1));
    add(g, new RoundedBoxGeometry(0.03, 0.008, 0.02, 2, 0.002), alloy, bc.clone().add(V(0.11, 0.02, 0)));
  }
  return g;
}

/** 夾式短延伸把（公路彎把用）：兩個夾在上把的夾座＋小平板手墊＋短 S 彎延伸把 */
function addClipOn(g, p, vis) {
  const { curves } = cockpitLayout(p, vis);
  const alloy = metalMaterial('#2b2c2f', 0.4, 0.7), foam = getFoamTextures();
  const foamMat = new THREE.MeshPhysicalMaterial({ color: '#ffffff', map: foam.map, normalMap: foam.normal, roughness: 0.95, specularIntensity: 0.15 });
  for (const s of [1, -1]) {
    const c = curves[s].getPoint(0.14);
    add(g, new RoundedBoxGeometry(0.03, 0.03, 0.034, 2, 0.008), alloy, c.clone().add(V(0, 0.004, 0)));
    add(g, new RoundedBoxGeometry(0.03, 0.022, 0.02, 2, 0.004), alloy, c.clone().add(V(-0.01, 0.026, 0)));
    const pc = c.clone().add(V(-0.02, 0.042, 0));
    add(g, new RoundedBoxGeometry(0.095, 0.006, 0.07, 2, 0.002), alloy, pc.clone().add(V(0, -0.006, 0)));
    add(g, new RoundedBoxGeometry(0.09, 0.014, 0.066, 3, 0.006), foamMat, pc.clone().add(V(0, 0.004, 0)));
    const e0 = c.clone().add(V(0.012, 0.018, -s * 0.01));
    add(g, sweep([e0, e0.clone().add(V(0.1, -0.006, -s * 0.004)), e0.clone().add(V(0.2, 0.012, -s * 0.008)), e0.clone().add(V(0.26, 0.03, -s * 0.01))], { profile: 'round', depth: 0.0224, width: 0.0224, seg: 28 }), alloy);
    add(g, new THREE.CylinderGeometry(0.0115, 0.0115, 0.006, 14), rubberMat('#0e0e0e', 0.6), e0.clone().add(V(0.262, 0.031, -s * 0.01))).rotation.z = Math.PI / 2 - 0.3;
  }
}

/** 把帶顏色：原廠／指定色／與車架同色（p.look 由 buildBike 更新） */
const tapeColor = (p, vis) => { const c = p.mods?.bartape?.color; return !c || c === 'stock' ? vis.tape : c === 'frame' ? (p.look?.finish?.usesColor ? p.look.color.primary : '#2a2a2e') : c; };
function buildCockpit(p, vis, bike) {
  if (vis.type === 'tt') return buildTTCockpit(p, vis);
  if (vis.clip) { const g0 = buildCockpit(p, { ...vis, clip: false }, bike); addClipOn(g0, p, vis); return g0; }
  const g = new THREE.Group();
  const integrated = vis.type === 'integrated';
  const barMat = integrated ? paintMat(vis.color, { roughness: 0.5, clearcoatRoughness: 0.2 }) : metalMaterial(vis.color, 0.45, 0.4);
  const tapeMat = rubberMat(tapeColor(p, vis), 0.8);
  const boltMat = metalMaterial('#b0b2b5', 0.25, 1);
  const { c0, dir, barC, curves, steerTilt } = cockpitLayout(p, vis);
  const tapeR = (p.mods?.tapethick?.thick ?? 2.5) >= 3 ? 0.0136 : 0.0128;

  const tSplit = 0.36;
  if (integrated) {
    // 一體把：豎管外殼（包住轉向管的水滴形）→ 龍頭 → 左右上把，三段是同一條連續的掃掠曲面，沒有龍頭束環與面蓋
    const up = p.steer.clone().negate();
    add(g, sweep([c0.clone().addScaledVector(up, -0.024), c0.clone().addScaledVector(up, 0.024)], { profile: 'aero', depth: [0.058, 0.054], width: [0.036, 0.034], seg: 10 }), barMat);
    for (const s of [1, -1]) {
      const c = curves[s];
      const path = [
        c0.clone().addScaledVector(dir, -0.012),
        c0.clone().addScaledVector(dir, 0.03),
        c0.clone().lerp(barC, 0.72).add(V(0, 0.002, s * 0.008)),
        barC.clone().add(V(-0.004, 0.001, s * 0.04)),
        ...[0.2, 0.27, 0.33, tSplit + 0.02].map((t) => c.getPoint(t)),
      ];
      add(g, sweep(path, { profile: 'aero', depth: [0.05, 0.05, 0.03], width: [0.03, 0.017, 0.024], seg: 40 }), barMat);
    }
    if (bike?.shape?.cockpitStyle === 'pace') {
      // Canyon PACE Bar「Gear Groove」：把手中央上方的凹槽（放車表／燈座），用深色內凹槽表現
      const groove = add(g, new RoundedBoxGeometry(0.07, 0.006, 0.026, 2, 0.002), rubberMat('#0b0b0c', 0.6), c0.clone().lerp(barC, 0.62).add(V(0, 0.017, 0)));
      groove.rotation.z = Math.atan2(dir.y, dir.x);
    }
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
    add(g, new THREE.CylinderGeometry(0.017, 0.019, 0.006, 24), boltMat, c0.clone().addScaledVector(p.steer, -0.024), steerTilt); // 上蓋
  }

  for (const s of [1, -1]) {
    const curve = curves[s];
    if (!integrated) add(g, new THREE.TubeGeometry(subCurve(curve, 0, tSplit + 0.02), 24, 0.0118, 16, false), barMat);
    add(g, new THREE.TubeGeometry(subCurve(curve, tSplit, 1, 24), 64, tapeR, 16, false), tapeMat);
    // 把尾塞
    const end = curve.getPoint(1), tan = curve.getTangentAt(1);
    add(g, new THREE.CylinderGeometry(tapeR, tapeR, 0.006, 16), rubberMat('#0e0e0e', 0.6), end).quaternion.setFromUnitVectors(V(0, 1, 0), tan);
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
    // 變速：延伸把末端。沿延伸把方向建一個局部座標（f 前、u 上、n 外側），零件貼齊管身，不會浮在空中
    const tip = L.exts[s].getPoint(1), f = L.exts[s].getTangentAt(1).normalize();
    const n = V(0, 0, s).sub(f.clone().multiplyScalar(f.z * s)).normalize();
    const u = new THREE.Vector3().crossVectors(n, f).multiplyScalar(s).normalize();
    const at = (df, du, dn) => tip.clone().addScaledVector(f, df).addScaledVector(u, du).addScaledVector(n, dn);
    const orient = (m) => { m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(n, f, u)); return m; }; // 物件 y 軸 → 延伸把方向
    if (sram) {
      // AXS Blips：兩顆圓角按鍵貼在延伸把末端內下側，末端是同管徑的端蓋
      add(g, new THREE.CylinderGeometry(0.0112, 0.0112, 0.006, 16), leverMat, at(0.002, 0, 0)).quaternion.setFromUnitVectors(V(0, 1, 0), f);
      for (const [df, col] of [[-0.012, btnMat], [-0.03, btnMat]]) {
        const b = orient(add(g, new RoundedBoxGeometry(0.012, 0.016, 0.007, 2, 0.003), col, at(df, -0.004, -0.0105)));
        b.rotateY(0.25);
      }
      add(g, new THREE.TorusGeometry(0.0113, 0.0012, 6, 20), accentMat, at(-0.04, 0, 0)).quaternion.setFromUnitVectors(V(0, 0, 1), f); // 固定環
    } else {
      // Shimano 計時把撥桿（bar-end）：插進延伸把的本體＋向下外撇的撥片＋飾環
      add(g, new THREE.CylinderGeometry(0.0112, 0.0102, 0.028, 16), leverMat, at(0.014, 0, 0)).quaternion.setFromUnitVectors(V(0, 1, 0), f);
      add(g, new THREE.TorusGeometry(0.0113, 0.0013, 6, 20), accentMat, at(0.001, 0, 0)).quaternion.setFromUnitVectors(V(0, 0, 1), f);
      const paddle = [at(0.026, -0.004, 0), at(0.04, -0.016, 0.004), at(0.046, -0.034, 0.008), at(0.044, -0.048, 0.012)];
      add(g, sweep(paddle, { profile: 'flat', depth: [0.016, 0.013, 0.01], width: 0.006, seg: 12 }), leverMat);
      add(g, new THREE.SphereGeometry(0.0055, 12, 8), btnMat, paddle[3]);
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
  const { curves, c0, barC } = cockpitLayout(p, ck);
  if (ck.type === 'split') {
    // 分離式把手：煞車油管從把手中段下方出來，繞一小段弧線進入頭管上方（一體把則完全內走）
    const hose = rubberMat('#111112', 0.45);
    for (const s of [1, -1]) {
      const out = barC.clone().add(V(-0.004, -0.014, s * 0.05));
      const into = c0.clone().addScaledVector(p.steer, 0.048).addScaledVector(p.steerN, 0.028).add(V(0, 0, s * 0.008));
      const mid = out.clone().lerp(into, 0.5).add(V(0.05, -0.02, s * 0.03));
      add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3([out, mid, into]), 24, 0.0026, 8, false), hose);
    }
  }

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

/** 坐墊外緣輪廓（上蓋與底殼的接縫線），用來做滾邊與底殼外露的邊 */
function saddleEdge(vis, inset = 0, drop = 0) {
  const sh = SADDLE_SHAPES[vis.shape] ?? SADDLE_SHAPES.standard;
  const L = vis.length * MM, W = vis.width * MM, pts = [];
  const at = (t, side) => {
    const x = -L * 0.5 + t * L, w = W * interp(sh.w, t) / 2 - inset;
    const ytop = 0.004 * Math.pow(1 - t, 3) - 0.003 * Math.sin(Math.PI * t) - 0.008 * Math.pow(t, 4);
    const th = 0.03 - 0.012 * t;
    return V(x, ytop - th * 0.6 - drop, side * w);
  };
  for (let i = 1; i <= 30; i++) pts.push(at(i / 31, 1));
  for (let i = 30; i >= 1; i--) pts.push(at(i / 31, -1));
  return new THREE.CatmullRomCurve3(pts, true, 'centripetal');
}

function buildSaddle(p, vis, bike) {
  const g = new THREE.Group();
  const lattice = vis.lattice ? getLatticeTextures() : null;
  const shellMat = new THREE.MeshPhysicalMaterial({
    color: lattice ? '#ffffff' : vis.color, roughness: lattice ? 0.6 : 0.62, specularIntensity: 0.35, sheen: lattice ? 0 : 0.5, sheenRoughness: 0.6, sheenColor: new THREE.Color('#555'),
    map: lattice?.map ?? null, normalMap: lattice?.normal ?? null,
  });
  const tex = getCarbonTextures();
  const baseMat = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.15 });
  const pipingMat = rubberMat('#3c3c40', 0.5);
  const saddle = new THREE.Group();
  saddle.position.copy(p.seatDir.clone().multiplyScalar(p.saddleH)).add(V(-(p.mods?.seatpost?.setback ?? 0) * MM, 0, 0)); // 偏移座管：坐墊後移
  const L = vis.length * MM;
  // 上蓋（坐墊皮）＋碳纖維底殼（略小、略低，從側面看得到一圈底殼）
  add(saddle, saddleGeo(vis), shellMat);
  add(saddle, saddleGeo(vis), lattice ? new THREE.MeshPhysicalMaterial({ color: '#141414', roughness: 0.5 }) : baseMat, V(0, -0.006, 0)).scale.set(0.985, 0.85, 0.96);
  // 接縫滾邊
  add(saddle, new THREE.TubeGeometry(saddleEdge(vis, 0.0005, 0.0005), 160, 0.0012, 6, true), pipingMat);
  // 後緣防磨片（兩側後角）＋尾端止滑區
  for (const s of [1, -1]) {
    const k = add(saddle, new RoundedBoxGeometry(0.03, 0.014, 0.012, 2, 0.004), pipingMat, V(-L * 0.47, -0.012, s * (vis.width * MM * 0.36)));
    k.rotation.y = s * 0.5;
  }
  // 中央減壓溝 / 開孔：深色內襯
  const sh = SADDLE_SHAPES[vis.shape] ?? SADDLE_SHAPES.standard;
  if (sh.channel > 0.005) {
    const cut = add(saddle, new THREE.SphereGeometry(1, 24, 12), rubberMat('#0c0c0c', 0.7), V(-L * 0.02, -0.006, 0));
    cut.scale.set(L * 0.2, 0.004, 0.011);
  }
  // 坐墊弓：前後插入底殼的接座＋弓
  const railMat = metalMaterial(vis.rails, 0.3, 0.9);
  for (const s of [1, -1]) {
    const rail = new THREE.CatmullRomCurve3([V(-L * 0.42, -0.02, s * 0.034), V(-L * 0.25, -0.042, s * 0.022), V(L * 0.12, -0.044, s * 0.02), V(L * 0.36, -0.016, s * 0.008)]);
    add(saddle, new THREE.TubeGeometry(rail, 32, 0.0035, 10, false), railMat);
    add(saddle, new THREE.CylinderGeometry(0.0065, 0.005, 0.012, 12), baseMat, V(-L * 0.42, -0.016, s * 0.034));
  }
  add(saddle, new RoundedBoxGeometry(0.018, 0.012, 0.02, 2, 0.004), baseMat, V(L * 0.36, -0.014, 0));
  // 座桿頭夾具：下座＋上夾片＋前後兩根螺絲
  const clampMat = metalMaterial('#1b1b1b', 0.4, 0.6);
  add(saddle, new RoundedBoxGeometry(0.05, 0.014, 0.05, 2, 0.004), clampMat, V(0.013, -0.052, 0));
  add(saddle, new RoundedBoxGeometry(0.044, 0.006, 0.058, 2, 0.002), clampMat, V(0.013, -0.04, 0));
  for (const dx of [-0.014, 0.04]) add(saddle, new THREE.CylinderGeometry(0.0028, 0.0028, 0.03, 8), metalMaterial('#b0b2b5', 0.25, 1), V(dx, -0.05, 0));
  if (bike?.kind === 'tri') addRearCages(saddle, L);
  g.add(saddle);
  return g;
}

/** 三鐵：坐墊後方的雙水壺架（夾在坐墊弓上的碳纖維支架＋兩個水壺架＋水壺） */
function addRearCages(saddle, L) {
  const tex = getCarbonTextures();
  const carbon = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 });
  const clampMat = metalMaterial('#1c1c1c', 0.4, 0.6);
  const bottleMat = new THREE.MeshPhysicalMaterial({ color: '#f1efe9', roughness: 0.45, clearcoat: 0.4, specularIntensity: 0.4 });
  const capMat = rubberMat('#151515', 0.5);
  // 坐墊弓夾座 → 向後延伸的支架
  const root = V(-L * 0.4, -0.03, 0);
  add(saddle, new RoundedBoxGeometry(0.03, 0.016, 0.08, 2, 0.004), clampMat, root);
  const arm = [root.clone(), root.clone().add(V(-0.05, -0.012, 0)), root.clone().add(V(-0.085, -0.02, 0))];
  add(saddle, sweep(arm, { profile: 'flat', depth: 0.014, width: 0.05, seg: 12 }), carbon);
  const tilt = 0.32; // 水壺向後傾，方便伸手拿取
  for (const s of [1, -1]) {
    const base = root.clone().add(V(-0.095, -0.02, s * 0.042));
    const cage = new THREE.Group();
    cage.position.copy(base);
    cage.rotation.set(s * 0.12, 0, tilt);
    // 水壺架：背板＋兩道環＋底托
    const back = new THREE.Mesh(new RoundedBoxGeometry(0.008, 0.15, 0.022, 2, 0.003), carbon); back.position.set(0.04, 0.075, 0);
    const ringA = new THREE.Mesh(new THREE.TorusGeometry(0.039, 0.0035, 8, 28, Math.PI * 1.6), carbon); ringA.rotation.set(Math.PI / 2, 0, Math.PI * 0.2); ringA.position.y = 0.05;
    const ringB = ringA.clone(); ringB.position.y = 0.12;
    const foot = new THREE.Mesh(new RoundedBoxGeometry(0.03, 0.006, 0.02, 2, 0.002), carbon); foot.position.set(0.0, -0.002, 0);
    // 水壺（750ml）：瓶身、瓶肩、瓶蓋與吸嘴
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.0365, 0.0365, 0.17, 28), bottleMat); body.position.y = 0.088;
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.0365, 0.022, 28), bottleMat); neck.position.y = 0.184;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 0.018, 24), capMat); cap.position.y = 0.204;
    const nipple = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.009, 0.014, 16), capMat); nipple.position.y = 0.219;
    [back, ringA, ringB, foot, body, neck, cap, nipple].forEach((m) => { m.castShadow = true; cage.add(m); });
    saddle.add(cage);
  }
}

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

/**
 * 楔形本體：俯視外框（x 前後、z 側向）＋沿 x 變化的頂面／底面高度 → 封閉幾何，邊緣做小倒角
 *   pts：外框點（逆時針或順時針皆可）；top(x)、bot(x)：頂／底面 y；r：倒角大小
 */
function wedgeBody(pts0, top, bot, r = 0.0022) {
  const pts = pts0.filter((q, i) => i === 0 || Math.hypot(q[0] - pts0[i - 1][0], q[1] - pts0[i - 1][1]) > 1e-6);
  if (Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-6) pts.pop();   // 去掉重複的首尾點
  const n = pts.length;
  let cx = 0, cz = 0;
  pts.forEach(([x, z]) => { cx += x / n; cz += z / n; });
  const inset = pts.map(([x, z]) => { const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1; return [x + (dx / l) * r, z + (dz / l) * r]; });
  // 四圈：底面內縮 → 底面外框 → 頂面外框 → 頂面內縮（倒角）
  const rings = [
    inset.map(([x, z]) => [x, bot(x), z]),
    pts.map(([x, z]) => [x, bot(x) + r * 0.6, z]),
    pts.map(([x, z]) => [x, top(x) - r * 0.6, z]),
    inset.map(([x, z]) => [x, top(x), z]),
  ];
  const pos = [], idx = [];
  rings.forEach((ring) => ring.forEach((q) => pos.push(...q)));
  const P = (i) => new THREE.Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
  // 每個三角形各自檢查方向：側面朝外（離開中心）、頂面朝上、底面朝下；方向錯就交換頂點順序
  const tri = (a, b, c, want) => {
    const pa = P(a), n = new THREE.Vector3().crossVectors(P(b).sub(pa), P(c).sub(pa));
    const w = want ?? P(a).add(P(b)).add(P(c)).divideScalar(3).sub(new THREE.Vector3(cx, 0, cz)).setY(0);
    idx.push(...(n.dot(w) >= 0 ? [a, b, c] : [a, c, b]));
  };
  for (let k = 0; k < 3; k++) for (let i = 0; i < n; i++) {
    const a = k * n + i, b = k * n + ((i + 1) % n), c = a + n, d = b + n;
    tri(a, b, d); tri(a, d, c);
  }
  const UP = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(inset.map(([x, z]) => new THREE.Vector2(x, z)), [])) {
    tri(3 * n + a, 3 * n + b, 3 * n + c, UP);
    tri(a, b, c, DOWN);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/* =====================================================================
 * 卡踏（軸心沿 z、踏面水平）——每款依 visual.signature 做出招牌外型
 *   Shimano SPD-SL（R8000 / R9100）：後寬前窄、前薄後厚的楔形本體＋前勾＋後扣環與張力螺絲；
 *       R9100（tier: dura）＝碳纖維本體、較薄，大面積不鏽鋼護片（前端＋中央）；R8000＝複合材料、較厚、只有前端小護片、金屬後扣環
 *   Look Keo Blade（blade: true）：細長尖鼻本體、大面積不鏽鋼踏面，底部外露碳纖維板簧（延伸到後端上勾），沒有張力螺絲
 *   Look Keo 外型＋功率（pod: true，Garmin Rally RK200）：軸心內側的圓筒感測器外殼＋LED，後端有張力螺絲
 *   Speedplay Zero：雙面圓盤「棒棒糖」（上下不鏽鋼板＋外圈卡扣環），細頸連到軸心
 * ===================================================================== */
function buildPedals(p, vis) {
  const g = new THREE.Group();
  if (vis.style === 'none') return g;
  const tex = getCarbonTextures();
  const carbonMat = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.08 });
  const dura = vis.tier === 'dura';
  const pedalCarbon = new THREE.MeshPhysicalMaterial({ color: '#16161a', map: tex.map, normalMap: tex.normal, roughness: 0.42, metalness: 0, clearcoat: 0.55, clearcoatRoughness: 0.3, envMapIntensity: 0.6 }); // R9100 本體：深色碳纖維、半霧面
  const bodyMat = vis.style === 'shimano' && dura ? pedalCarbon
    : vis.style === 'shimano' ? new THREE.MeshPhysicalMaterial({ color: vis.body, roughness: 0.62, specularIntensity: 0.35 })   // R8000：霧面複合材料
      : paintMat(vis.body, { roughness: 0.42, clearcoatRoughness: 0.25 });
  const plateMat = metalMaterial(vis.plate, 0.18, 1);
  const steel = metalMaterial('#a3a6aa', 0.28, 1);
  const darkMat = new THREE.MeshPhysicalMaterial({ color: '#0b0b0c', roughness: 0.7 });
  const bladeMat = new THREE.MeshPhysicalMaterial({ color: '#3a3a40', map: tex.map, normalMap: tex.normal, roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.25 }); // 板簧：霧面碳纖維，和亮面本體區分
  const podMat = new THREE.MeshPhysicalMaterial({ color: '#2b2c2e', roughness: 0.55, clearcoat: 0.3 });
  const ledMat = new THREE.MeshPhysicalMaterial({ color: '#39d353', emissive: new THREE.Color('#39d353'), emissiveIntensity: 1.6, roughness: 0.3 });

  for (const side of [1, -1]) {
    const a = side > 0 ? CRANK_PHI : CRANK_PHI + Math.PI;
    const CLp = (p.mods?.crank?.length ?? CRANK_LEN * 1000) / 1000;
    const E = V(CLp * Math.cos(a), CLp * Math.sin(a));
    const Z = (lat) => side * lat;
    const at = (x, y, lat) => V(E.x + x, E.y + y, Z(lat));
    const cyl = (r, lat0, lat1, mat, x = 0, y = 0, segs = 20) => { // 沿軸心方向的圓柱
      const m = add(g, new THREE.CylinderGeometry(r, r, Math.abs(lat1 - lat0), segs), mat, at(x, y, (lat0 + lat1) / 2));
      m.rotation.x = Math.PI / 2;
      return m;
    };

    // 軸心（從曲柄外側露出的鋼軸，帶六角）
    cyl(0.0065, 0.071, 0.094, steel);
    const hex = add(g, new THREE.CylinderGeometry(0.0085, 0.0085, 0.006, 6), steel, at(0, 0, 0.077));
    hex.rotation.x = Math.PI / 2;
    if (vis.pod) {                                   // Rally：軸心內側的圓筒感測器外殼（明顯比軸心粗）＋LED
      cyl(0.0165, 0.08, 0.099, podMat, 0, 0, 28);
      cyl(0.0172, 0.0795, 0.0815, steel, 0, 0, 28);  // 內側金屬環
      add(g, new THREE.SphereGeometry(0.0016, 10, 8), ledMat, at(0.004, 0.0165, 0.09));
    }

    if (vis.style === 'speedplay') {
      cyl(0.0085, 0.092, 0.106, steel);              // 細頸
      const disc = new THREE.Shape(); disc.absarc(0, 0, 0.028, 0, Math.PI * 2, false);
      add(g, slab(disc, 0.0085, 0.0028), bodyMat, at(0, 0, 0)).position.z = Z(0.128);
      const DR = 0.15, dth = Math.asin(0.0245 / DR), dh = DR * (1 - Math.cos(dth)), y0 = 0.0062;
      for (const sgn of [1, -1]) {                   // 上下兩面略為隆起的不鏽鋼圓板（雙面可踩）
        const plate = add(g, new THREE.SphereGeometry(DR, 48, 6, 0, Math.PI * 2, 0, dth), plateMat, at(0, sgn * (y0 + dh - DR), 0.128));
        if (sgn < 0) plate.rotation.x = Math.PI;
      }
      add(g, new THREE.TorusGeometry(0.0292, 0.0017, 8, 56), steel, at(0, 0, 0.128)).rotation.x = Math.PI / 2;  // 外圈卡扣環
      add(g, new THREE.CylinderGeometry(0.0075, 0.0075, 0.0016, 24), steel, at(0, y0 + dh + 0.0004, 0.128));          // 中央軸承蓋
      continue;
    }

    const look = vis.style === 'look';
    const blade = !!vis.blade;
    const rearX = look ? -0.05 : -0.045, noseX = look ? 0.047 : 0.036;
    const inner = 0.093, wRear = look ? 0.058 : 0.068, wNose = look ? 0.02 : 0.03;
    const { shape, c } = pedalOutline(rearX, noseX, inner, wRear, wNose, side);
    const outline = shape.getPoints(24).map((q) => [q.x, -q.y]);   // shape 座標 → (x, z)
    // 楔形：後端厚（扣環機構）、鼻端薄
    const hR = look ? (blade ? 0.0105 : 0.013) : dura ? 0.012 : 0.0145;
    const hN = look ? 0.0055 : 0.006;
    const tt = (x) => Math.min(1, Math.max(0, (x - rearX) / (noseX - rearX)));
    const top = (x) => 0.0085 - (0.0085 - 0.0045) * tt(x) ** 1.6;
    const bot = (x) => top(x) - (hR + (hN - hR) * tt(x) ** 1.2);
    const bodyGeo = wedgeBody(outline, top, bot);
    add(g, bodyGeo, bodyMat, V(E.x, E.y, 0));
    cyl(0.0105, 0.088, 0.1, bodyMat);                // 軸承座
    cyl(0.0052, 0.1, c + 0.008, steel, 0, bot(0) + 0.004);    // 軸心穿過本體（不凸出外側）
    // 後半部的扣片窗（深色凹槽，看得到彈簧機構）
    const winX0 = rearX + 0.012, winX1 = look ? -0.006 : -0.008;
    add(g, new RoundedBoxGeometry(winX1 - winX0, 0.0007, wRear * 0.32, 2, 0.0003), darkMat, at((winX0 + winX1) / 2, top((winX0 + winX1) / 2) + 0.00015, c));

    // 不鏽鋼踏面：沿頂面斜度貼一片薄板
    const plateOn = (x0, x1, w) => {
      const pts = pedalOutline(x0, x1, c - w / 2, w, Math.min(w, wNose - 0.006), side).shape.getPoints(16).map((q) => [q.x, -q.y]);
      add(g, wedgeBody(pts, (x) => top(x) + 0.0011, (x) => top(x) - 0.0002, 0.0006), plateMat, V(E.x, E.y, 0));
    };
    if (look) plateOn(-0.012, noseX - 0.006, wRear * 0.62);                 // Keo：大面積不鏽鋼踏面
    else if (dura) plateOn(-0.007, noseX - 0.006, wRear * 0.74);           // R9100：從前端延伸到中央的大護片
    else plateOn(noseX - 0.034, noseX - 0.008, wRear * 0.42);              // R8000：只有前端小護片

    // 前勾：鼻端上方的弧形唇
    const R = look ? 0.009 : 0.011;
    const hook = Array.from({ length: 9 }, (_, k) => { const t = (-80 + k * 20) * Math.PI / 180; return at(noseX - 0.009 + R * Math.cos(t), top(noseX - 0.009) + 0.0035, c + R * Math.sin(t)); });
    add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hook), 24, 0.0028, 8, false), look ? plateMat : bodyMat);

    const tr = top(rearX + 0.004);
    if (blade) {
      // Keo Blade：碳纖維板簧——前端固定在本體底部，往後外露、到後端往上勾住後扣爪
      const bl = [
        at(noseX - 0.016, bot(noseX - 0.016) - 0.0006, c),
        at(0.0, bot(0) - 0.0058, c),
        at(rearX + 0.012, bot(rearX + 0.012) - 0.0066, c),
        at(rearX - 0.009, bot(rearX) - 0.0022, c),
        at(rearX - 0.012, tr - 0.002, c),
      ];
      add(g, sweep(bl, { profile: 'flat', depth: 0.0034, width: 0.03, seg: 40, radial: 16 }), bladeMat);
      // 後扣爪（金屬）：沒有張力螺絲
      add(g, new RoundedBoxGeometry(0.008, 0.006, 0.034, 2, 0.002), plateMat, at(rearX - 0.005, tr + 0.001, c));
    } else {
      // 後扣環（橫跨後緣的弧）＋支撐＋張力調整螺絲
      const bail = [at(rearX + 0.006, tr + 0.002, c - 0.024), at(rearX - 0.001, tr + 0.006, c - 0.01), at(rearX - 0.002, tr + 0.0065, c), at(rearX - 0.001, tr + 0.006, c + 0.01), at(rearX + 0.006, tr + 0.002, c + 0.024)];
      add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bail), 24, 0.0026, 8, false), look ? bodyMat : dura ? darkMat : plateMat);
      for (const d of [-0.022, 0.022]) add(g, new RoundedBoxGeometry(0.01, 0.008, 0.006, 2, 0.002), bodyMat, at(rearX + 0.006, tr - 0.001, c + d));
      add(g, new THREE.CylinderGeometry(0.0034, 0.0034, 0.005, 6), steel, at(rearX + 0.012, tr + 0.0012, c));   // 張力螺絲
    }
  }
  return g;
}

/* =====================================================================
 * 卡鞋（BB 座標，扣在左右踏板上）：鞋底扣片依卡踏系統
 *   SPD-SL 黃色三孔扣片／Look Keo 灰色三孔扣片／Speedplay 四孔圓形扣片
 *   扣片中心對準踏板中心、鞋底貼在踏板上；預設隱藏（buildBike.setShoes 開關）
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
  if (style === 'speedplay') { const s = new THREE.Shape(); s.absellipse(0, 0, 0.036, 0.03, 0, Math.PI * 2, false); return slab(s, 0.01, 0.002); }
  const s = new THREE.Shape(); // 三孔扣片：前窄後寬的三角
  const k = style === 'look' ? 1.08 : 1;
  s.moveTo(0.04 * k, 0); s.quadraticCurveTo(0.042 * k, 0.012, 0.02 * k, 0.026); s.lineTo(-0.03 * k, 0.034);
  s.quadraticCurveTo(-0.04 * k, 0.034, -0.04 * k, 0.02); s.lineTo(-0.04 * k, -0.02); s.quadraticCurveTo(-0.04 * k, -0.034, -0.03 * k, -0.034);
  s.lineTo(0.02 * k, -0.026); s.quadraticCurveTo(0.042 * k, -0.012, 0.04 * k, 0);
  return slab(s, 0.0105, 0.002);
}
const CLEAT_COLOR = { shimano: '#F2C200', look: '#8A8D90', speedplay: '#1E1E1E' };

export function buildShoes(p, vis) {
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
    // 扣片（鞋底前掌，約 1 cm 厚，凸出鞋底）＋固定螺絲
    const cx = L * 0.13, cy = -0.006;
    add(s, cleatGeo(vis.style), cleatMat, V(cx, cy, 0));
    const holes = vis.style === 'speedplay' ? [[0.012, 0.012], [0.012, -0.012], [-0.012, 0.012], [-0.012, -0.012]] : [[0.024, 0], [-0.02, 0.018], [-0.02, -0.018]];
    for (const [dx, dz] of holes) add(s, new THREE.CylinderGeometry(0.0034, 0.0034, 0.002, 12), screwMat, V(cx + dx, cy - 0.0062, dz));
    if (vis.style !== 'speedplay') add(s, new RoundedBoxGeometry(0.014, 0.004, 0.03, 2, 0.0015), padMat, V(cx + 0.033, cy - 0.004, 0)); // 前端耐磨墊
    mergeByMaterial(s);
    // 鞋頭上翹（toe spring）：前掌以後的鞋面與鞋底往上彎，扣片不變形
    const x0 = L * 0.18, span = L / 2 - x0;
    s.traverse((o) => {
      if (!o.isMesh || o.material === cleatMat || o.material === screwMat) return;
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) { const x = pos.getX(i); if (x > x0) pos.setY(i, pos.getY(i) + 0.022 * ((x - x0) / span) ** 2); }
      pos.needsUpdate = true;
      o.geometry.computeBoundingBox(); o.geometry.computeBoundingSphere();
    });
    return s;
  };
  // 扣在踏板上：依曲柄長度與角度（傳動側朝前下、非傳動側朝後上）放到踏板中心，扣片底面貼齊踏板頂面
  const CLp = (p.mods?.crank?.length ?? CRANK_LEN * 1000) / 1000;
  const speedplay = vis.style === 'speedplay';
  const padTop = 0.0084;                                                       // 踏板頂面（相對軸心；buildPedals 的楔形本體頂面＋踏板片）
  const padX = speedplay ? 0 : -0.004;                        // 踏板中心（相對軸心，前後）
  const cleatX = L * 0.13, cleatBottom = 0.013;               // 扣片在鞋上的位置與底面深度
  const place = (s, side) => {
    const a = side > 0 ? CRANK_PHI : CRANK_PHI + Math.PI;
    const E = V(CLp * Math.cos(a), CLp * Math.sin(a));
    s.position.set(E.x + padX - cleatX, E.y + padTop + cleatBottom, side * 0.126);
  };
  const left = shoe(-1), right = shoe(1);
  place(left, -1);
  place(right, 1);
  g.add(left, right);
  return g;
}

/** 圓角矩形外框（x 長、z 寬）；taper：+x 端（機頭）寬度比例 */
function roundRectPts(L, W, r, taper = 1, n = 6) {
  const pts = [];
  const hw = (x) => (W / 2) * (1 + (taper - 1) * Math.max(0, x / (L / 2)));
  const corner = (cx, cz, a0) => { for (let k = 0; k <= n; k++) { const a = a0 + (k / n) * (Math.PI / 2); pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]); } };
  corner(L / 2 - r, hw(L / 2) - r, 0);
  corner(-L / 2 + r, hw(-L / 2) - r, Math.PI / 2);
  corner(-L / 2 + r, -hw(-L / 2) + r, Math.PI);
  corner(L / 2 - r, -hw(L / 2) + r, Math.PI * 1.5);
  return pts;
}

/* =====================================================================
 * 車表（碼表）：前伸式車表座＋本體——每款依 visual.signature 做出招牌外型（不畫品牌字樣）
 *   本機座標：x = 機身長向（+x 機頭、朝車頭）、y = 螢幕朝向、z = 寬
 *   layout：
 *     edge-touch（Edge 1050／850）：大觸控螢幕窄邊框、左右側鍵、底緣兩鍵；speaker: 底緣喇叭孔
 *     edge-buttons（Edge 550）：螢幕較小、左 2 右 3 共 5 顆側鍵
 *     karoo：整片玻璃前面板、螢幕下方一排 4 鍵、側面紅色飾條
 *     wahoo（ROAM 3／BOLT 3）：機頭上緣一排 LED、螢幕下方一排 3 鍵、側鍵；aeroNose：機頭收窄並往下斜（BOLT）
 *     bryton：方正厚邊框、側鍵
 * 位置依把手：一般把手在把手中央前方；休息把在水袋前端或兩支延伸把之間的連接橋
 * ===================================================================== */
export function buildComputer(p, vis, ck) {
  const g = new THREE.Group();
  if (!vis || vis.brand === 'none' || !ck) return g;
  const W = vis.w * MM, H = vis.h * MM, D = vis.d * MM;
  const mountMat = metalMaterial('#1d1d1f', 0.45, 0.6);
  const body = paintMat(vis.color, { roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.4 });
  const glassMat = new THREE.MeshPhysicalMaterial({ color: '#050607', roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02, specularIntensity: 0.9 });
  const screenMat = new THREE.MeshPhysicalMaterial({ color: '#0b1410', roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02, emissive: new THREE.Color('#10241d'), emissiveIntensity: 0.7 });
  const btnMat = rubberMat('#2a2a2c', 0.5);
  const accent = paintMat(vis.accent, { roughness: 0.4 });
  const holeMat = new THREE.MeshPhysicalMaterial({ color: '#050505', roughness: 0.9 });
  const ledMat = new THREE.MeshPhysicalMaterial({ color: '#d8dde0', roughness: 0.2, transmission: 0, emissive: new THREE.Color('#4a5560'), emissiveIntensity: 0.4 });

  // 位置與車表座
  let c, tilt = 0.22;
  if (ck.type === 'tt') {
    const L = ttLayout(p, ck);
    const bA = L.exts[1].getPoint(0.5), bB = L.exts[-1].getPoint(0.5), mid = bA.clone().lerp(bB, 0.5);
    c = ck.hydration ? mid.clone().add(V(0.13, -0.012, 0)) : mid.clone().add(V(0.01, 0.006, 0));
    tilt = ck.hydration ? 0.25 : 0.12;
  } else {
    const { barC } = cockpitLayout(p, ck);
    c = barC.clone().add(V(0.085, 0.018, 0));
    // 前伸座：夾在把手中央的雙夾環＋往前的臂
    for (const dz of [-0.014, 0.014]) { const ring = add(g, new THREE.CylinderGeometry(0.0172, 0.0172, 0.01, 20, 1, true), mountMat, barC.clone().add(V(0, 0, dz))); ring.rotation.x = Math.PI / 2; }
    add(g, sweep([barC.clone().add(V(0.012, 0.002, 0)), barC.clone().add(V(0.05, 0.006, 0)), c.clone().add(V(-0.012, -0.012, 0))], { profile: 'flat', depth: 0.012, width: 0.03, seg: 8 }), mountMat);
  }
  const unit = new THREE.Group();
  unit.position.copy(c);
  unit.rotation.z = tilt;                                     // 螢幕朝向騎士
  const part = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; unit.add(m); return m; };
  const layout = vis.layout ?? 'edge-touch';
  part(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 20), mountMat, 0, -D / 2 - 0.003, 0);           // 1/4 轉卡座

  // ---- 機身：楔形本體（BOLT 的機頭收窄並往下斜）
  const nose = !!vis.aeroNose;
  const r = Math.min(W, H) * (layout === 'bryton' ? 0.12 : 0.2);
  const top = (x) => D / 2 - (nose ? Math.max(0, (x - H * 0.27) / (H * 0.23)) ** 1.6 * D * 0.55 : 0);   // BOLT：機頭往下斜
  const bot = (x) => -D / 2 + (nose ? Math.max(0, (x - H * 0.3) / (H * 0.2)) ** 2 * D * 0.15 : 0);
  part(wedgeBody(roundRectPts(H, W, r, nose ? 0.72 : 1), top, bot, Math.min(D, W) * 0.12), body, 0, 0, 0);
  const face = (x) => top(x) + 0.0002;

  // ---- 螢幕（＋玻璃面板）：位置／大小依 layout
  const btnRowX = -H / 2 + (layout === 'karoo' ? 0.012 : 0.009);           // 螢幕下方按鍵列（靠騎士那端）
  let scrL, scrW, scrX;
  if (layout === 'karoo') {
    part(new RoundedBoxGeometry(H * 0.94, 0.0012, W * 0.93, 2, 0.004), glassMat, 0, face(0), 0);       // 整片玻璃前面板（邊到邊）
    scrL = H * 0.7; scrW = W * 0.84; scrX = H * 0.1;
  } else if (layout === 'wahoo') {
    scrL = H * (nose ? 0.46 : 0.6); scrW = W * 0.8; scrX = nose ? -H * 0.06 : H * 0.04;
  } else if (layout === 'edge-buttons') {
    scrL = H * 0.66; scrW = W * 0.74; scrX = 0;
  } else if (layout === 'bryton') {
    scrL = H * 0.74; scrW = W * 0.76; scrX = 0;                              // 厚邊框
  } else {
    scrL = H * 0.86; scrW = W * 0.88; scrX = H * 0.01;                       // Edge 觸控：窄邊框
  }
  part(new RoundedBoxGeometry(scrL, 0.0014, scrW, 2, 0.0008), screenMat, scrX, face(scrX) + (layout === 'karoo' ? 0.0011 : 0.0001), 0);

  // ---- 按鍵
  const sideBtn = (x, zSign, len = 0.011) => part(new RoundedBoxGeometry(len, D * 0.32, 0.0026, 2, 0.001), btnMat, x, 0, zSign * (W / 2 + 0.0006));
  const endBtn = (z, wid = 0.011) => part(new RoundedBoxGeometry(0.0026, D * 0.3, wid, 2, 0.001), btnMat, -H / 2 - 0.0006, 0, z);
  const faceBtn = (x, z, wid) => part(new RoundedBoxGeometry(0.0052, 0.0024, wid, 2, 0.0011), btnMat, x, face(x) + 0.0006, z);
  if (layout === 'edge-touch') {
    sideBtn(H * 0.3, 1); sideBtn(H * 0.3, -1);                              // 左右側鍵（電源／選單）
    endBtn(-W * 0.22); endBtn(W * 0.22);                                    // 底緣兩鍵（圈數／開始暫停）
    if (vis.speaker) for (let k = -2; k <= 2; k++) part(new THREE.CylinderGeometry(0.0007, 0.0007, 0.001, 8), holeMat, -H / 2 - 0.0002, -D * 0.18, k * 0.0022).rotation.z = Math.PI / 2; // 喇叭孔
  } else if (layout === 'edge-buttons') {
    sideBtn(H * 0.22, -1); sideBtn(-H * 0.12, -1);                          // 左 2
    sideBtn(H * 0.25, 1); sideBtn(0, 1); sideBtn(-H * 0.25, 1);             // 右 3
  } else if (layout === 'karoo') {
    for (let k = 0; k < 4; k++) faceBtn(btnRowX, (k - 1.5) * W * 0.21, W * 0.16);  // 螢幕下方一排 4 鍵（在玻璃面板上）
    part(new RoundedBoxGeometry(H * 0.55, D * 0.18, 0.0012, 2, 0.0005), accent, -H * 0.05, 0, W / 2 + 0.0004);  // 側面紅色飾條
    sideBtn(H * 0.28, -1, 0.009);
  } else if (layout === 'wahoo') {
    for (let k = 0; k < 3; k++) faceBtn(btnRowX + 0.002, (k - 1) * W * 0.27, k === 1 ? W * 0.2 : W * 0.15);   // 螢幕下方 3 鍵
    sideBtn(H * 0.12, -1); sideBtn(H * 0.12, 1);
    const ledX = nose ? H * 0.215 : scrX + scrL / 2 + (H / 2 - (scrX + scrL / 2)) * 0.45;   // 螢幕上方的 LED 燈號列（BOLT 在斜面之前）
    for (let k = -3; k <= 3; k++) part(new THREE.CylinderGeometry(0.0011, 0.0011, 0.0008, 10), ledMat, ledX, face(ledX) + 0.0003, k * W * 0.1);
  } else {
    sideBtn(H * 0.25, -1); sideBtn(H * 0.25, 1); sideBtn(-H * 0.2, 1);      // Bryton：側鍵
    endBtn(0, 0.014);
  }
  g.add(unit);
  return g;
}

/* =====================================================================
 * 座管：原廠碳纖維（依車架管型）／避震座管（頂部連桿＋彈簧蓋）／偏移 20mm（頂部往後彎）
 * ISP 車款由車架畫座管帽，這裡不畫
 * ===================================================================== */
function buildSeatpost(p, vis, bike) {
  const g = new THREE.Group();
  if (bike?.shape?.isp) return g;
  const aero = bike?.shape?.tubeProfile && bike.shape.tubeProfile !== 'round' && vis.style === 'stock';
  const tex = getCarbonTextures();
  const carbon = new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: tex.map, normalMap: tex.normal, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.1 });
  const alloy = metalMaterial('#2b2c2f', 0.4, 0.7);
  const bottom = p.seatJ.clone().addScaledVector(p.seatDir, -0.05);
  if (vis.style === 'suspension') {
    // 圓管主體＋上方連桿頭（四連桿外殼）＋防塵套
    const top = p.postTop.clone().addScaledVector(p.seatDir, -0.045);
    add(g, sweep([bottom, top], { profile: 'round', depth: 0.0272, width: 0.0272, seg: 4 }), alloy);
    const head = p.postTop.clone().addScaledVector(p.seatDir, -0.02);
    add(g, new RoundedBoxGeometry(0.05, 0.034, 0.03, 3, 0.008), alloy, head.clone().add(V(-0.006, 0, 0)));
    for (const s of [1, -1]) add(g, new THREE.CylinderGeometry(0.0045, 0.0045, 0.034, 10), metalMaterial('#b0b2b5', 0.25, 1), head.clone().add(V(s * 0.016, 0.006, 0))).rotation.x = Math.PI / 2;
    const boot = add(g, new THREE.CylinderGeometry(0.017, 0.017, 0.026, 16), rubberMat('#151515', 0.85), top.clone().addScaledVector(p.seatDir, 0.004));
    boot.quaternion.setFromUnitVectors(V(0, 1, 0), p.seatDir);
    return g;
  }
  if (vis.style === 'offset') {
    // 偏移座管：上段往後彎出 20mm
    const bend = p.postTop.clone().addScaledVector(p.seatDir, -0.06);
    add(g, sweep([bottom, bend, p.postTop.clone().add(V(-(vis.setback ?? 20) * MM, -0.004, 0))], { profile: 'round', depth: 0.0272, width: 0.0272, seg: 16 }), carbon);
    return g;
  }
  add(g, sweep([bottom, p.postTop], { profile: aero ? 'aero' : 'round', depth: aero ? 0.036 : 0.0272, width: aero ? 0.022 : 0.0272, seg: 4 }), carbon);
  return g;
}

/* =====================================================================
 * 水壺架與水壺：下管上方、座管前方（車架有整合收納盒或沒有座管時少一個位置）
 * ===================================================================== */
function buildBottles(p, vis, bike) {
  const g = new THREE.Group();
  if (!vis?.count) return g;
  const sh = bike?.shape ?? {};
  const spots = [];
  const dtA = p.htTop.clone().addScaledVector(p.steer, p.g.headTube * MM * 0.72), dtB = V(0.005, 0.012);
  const dDir = dtA.clone().sub(dtB).normalize();
  if (!sh.storage) spots.push({ a: dtB.clone().lerp(dtA, 0.3), dir: dDir, n: V(-dDir.y, dDir.x), off: (sh.downTubeWidth ?? 55) * MM * 0.55 });
  if (!sh.beam) spots.push({ a: p.seatDir.clone().multiplyScalar(0.11), dir: p.seatDir.clone(), n: V(Math.sin(p.sa), Math.cos(p.sa)), off: 0.024 });
  const cageMat = vis.aero ? new THREE.MeshPhysicalMaterial({ color: '#2a2a2e', map: getCarbonTextures().map, normalMap: getCarbonTextures().normal, roughness: 0.35, clearcoat: 1 }) : metalMaterial('#1c1c1e', 0.45, 0.5);
  const bottleMat = new THREE.MeshPhysicalMaterial({ color: vis.aero ? '#1e1f22' : '#e9e6df', roughness: 0.45, clearcoat: 0.4, specularIntensity: 0.4 });
  const capMat = rubberMat('#151515', 0.5);
  spots.slice(0, vis.count).forEach((sp) => {
    const grp = new THREE.Group();
    grp.position.copy(sp.a.clone().addScaledVector(sp.n, sp.off));
    grp.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(sp.n, sp.dir, new THREE.Vector3().crossVectors(sp.n, sp.dir))); // 本地 y = 管件方向、x = 離開管件（右手座標）
    const part = (geo, mat, x, y, sx = 1, sz = 1) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, 0); m.scale.set(sx, 1, sz); m.castShadow = true; grp.add(m); return m; };
    const R = 0.036, L = 0.17;
    if (vis.aero) {
      part(new RoundedBoxGeometry(0.006, 0.16, 0.03, 2, 0.002), cageMat, 0.003, 0.085);
      part(new THREE.CylinderGeometry(R, R, L, 28), bottleMat, 0.006 + R * 0.62, 0.095, 0.62, 1.15); // 扁壺：貼著管件、側向較寬
      part(new THREE.CylinderGeometry(0.014, 0.018, 0.02, 16), capMat, 0.006 + R * 0.62, 0.095 + L / 2 + 0.01, 0.62, 1);
    } else {
      part(new RoundedBoxGeometry(0.005, 0.15, 0.016, 2, 0.002), cageMat, 0.003, 0.08);
      for (const y of [0.04, 0.12]) { const ring = part(new THREE.TorusGeometry(R + 0.002, 0.0028, 8, 24, Math.PI * 1.5), cageMat, 0.006 + R, y); ring.rotation.set(Math.PI / 2, 0, Math.PI * 0.75); }
      part(new THREE.CylinderGeometry(R, R, L, 28), bottleMat, 0.006 + R, 0.095);
      part(new THREE.CylinderGeometry(0.022, R, 0.022, 28), bottleMat, 0.006 + R, 0.095 + L / 2 + 0.011);
      part(new THREE.CylinderGeometry(0.02, 0.022, 0.016, 20), capMat, 0.006 + R, 0.095 + L / 2 + 0.03);
    }
    g.add(grp);
  });
  return g;
}

/* =====================================================================
 * 車燈：前燈（把手下方延伸座）＋尾燈（座管後方）。lens 標 userData.lamp，buildBike.setLights 切換發光
 * ===================================================================== */
function glowTexture(color) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, color); grd.addColorStop(0.35, color.replace('1)', '0.45)')); grd.addColorStop(1, color.replace('1)', '0)'));
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function buildLights(p, vis, ck, bike) {
  const g = new THREE.Group();
  if (!vis?.on || !ck) return g;
  const body = paintMat('#151517', { roughness: 0.45 });
  const lamp = (pos, size, color, glowCol, facing) => {
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(size, size, 0.004, 20), new THREE.MeshStandardMaterial({ color: '#222', emissive: new THREE.Color(color), emissiveIntensity: 0, roughness: 0.2 }));
    lens.position.copy(pos); lens.quaternion.setFromUnitVectors(V(0, 1, 0), facing); lens.userData.lamp = true;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(glowCol), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    halo.position.copy(pos).addScaledVector(facing, 0.01); halo.scale.setScalar(size * 9); halo.visible = false; halo.userData.lamp = true;
    const light = new THREE.PointLight(color, 0, 0.9, 2); light.position.copy(pos).addScaledVector(facing, 0.05); light.userData.lamp = true;
    g.add(lens, halo, light);
  };
  // 前燈：把手中央下方的延伸座
  const front = ck.type === 'tt' ? (() => { const L = ttLayout(p, ck); return L.barC.clone().add(V(0.04, -0.03, 0)); })() : cockpitLayout(p, ck).barC.clone().add(V(0.055, -0.03, 0));
  add(g, new RoundedBoxGeometry(0.05, 0.03, 0.032, 3, 0.008), body, front.clone().add(V(-0.012, 0, 0)));
  add(g, new RoundedBoxGeometry(0.03, 0.022, 0.012, 2, 0.004), metalMaterial('#2b2c2f', 0.4, 0.6), front.clone().add(V(-0.04, 0.02, 0)));
  lamp(front.clone().add(V(0.0145, 0, 0)), 0.012, '#fff6e0', 'rgba(255,246,224,1)', V(1, 0, 0));
  // 尾燈：座管後方、坐墊下約 11cm
  const rear = p.postTop.clone().addScaledVector(p.seatDir, bike?.shape?.isp ? -0.06 : -0.11).add(V(-0.026, 0, 0));
  add(g, new RoundedBoxGeometry(0.02, 0.06, 0.026, 3, 0.007), body, rear.clone().add(V(0.006, 0, 0)));
  add(g, new RoundedBoxGeometry(0.004, 0.05, 0.02, 2, 0.002), new THREE.MeshStandardMaterial({ color: '#4a0d0d', emissive: new THREE.Color('#ff2414'), emissiveIntensity: 0, roughness: 0.25 }), rear.clone().add(V(-0.005, 0, 0))).userData.lamp = true;
  lamp(rear.clone().add(V(-0.006, 0.0, 0)), 0.008, '#ff2414', 'rgba(255,40,24,1)', V(-1, 0, 0));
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
  seatpost: buildSeatpost,
  bottles: buildBottles,
};
