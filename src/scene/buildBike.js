import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { getCarbonTextures } from './textures.js';
import { sweep, shaped, lerp, metalMaterial, PART_BUILDERS, buildShifters, buildShoes, tireOuterR, mergeByMaterial, CRANK_PHI, CRANK_LEN } from './parts.js';
import { reducedMotion } from './setupScene.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const MM = 0.001;
const V = (x, y, z = 0) => new THREE.Vector3(x, y, z);
const deg = THREE.MathUtils.degToRad;
export const WHEEL_R = 0.34; // 700c 輪框＋約 28c 胎（m）
const DRIVE = 1;             // 傳動側在 +z（面向 +x 時右手邊 = x × y）

/* =====================================================================
 * 幾何 → 關鍵點（車架本地座標：BB = 原點，x 向前、y 向上，單位 m）
 * ===================================================================== */
export function computePoints(size) {
  const g = size.geometry;
  const ha = deg(g.headAngle), sa = deg(g.seatAngle);
  const stack = g.stack * MM, reach = g.reach * MM, drop = g.bbDrop * MM, rake = g.forkRake * MM;

  const rear = V(-Math.sqrt((g.chainstay * MM) ** 2 - drop ** 2), drop);
  const htTop = V(reach, stack);
  const steer = V(Math.cos(ha), -Math.sin(ha));     // 轉向軸（往下前）
  const steerN = V(Math.sin(ha), Math.cos(ha));     // 垂直轉向軸、朝前
  const htBot = htTop.clone().addScaledVector(steer, g.headTube * MM);
  const t = (stack - drop + Math.cos(ha) * rake) / Math.sin(ha);
  const front = htTop.clone().addScaledVector(steer, t).addScaledVector(steerN, rake);

  const seatDir = V(-Math.cos(sa), Math.sin(sa));
  const seatLen = g.seatTube * MM - 0.015;
  const seatJ = seatDir.clone().multiplyScalar(seatLen);     // 上管與座管交接
  const inseam = (size.rider.inseamMin + size.rider.inseamMax) / 2;
  const saddleH = inseam * 10 * 0.883 * MM;                  // BB → 坐墊頂
  const postTop = seatDir.clone().multiplyScalar(saddleH - 0.045);

  return { g, ha, sa, rear, front, htTop, htBot, steer, steerN, seatDir, seatLen, seatJ, saddleH, postTop, drop };
}

/* =====================================================================
 * 材質
 * ===================================================================== */
function createFrameMaterials() {
  const frame = new THREE.MeshPhysicalMaterial({ metalness: 0 });
  const accent = new THREE.MeshPhysicalMaterial({ metalness: 0, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.08 });
  return { frame, accent };
}

/** look = { finish（bikes.json finishes[]）, color（bikes colors[]） } */
function applyLook(mats, look) {
  const { finish, color } = look;
  const tex = getCarbonTextures();
  const raw = !finish.usesColor;
  const m = mats.frame;
  const fade = !raw && color.pattern === 'fade' && mats.paintMeshes?.length;
  if (fade) writeFade(mats.paintMeshes, new THREE.Color(color.primary), new THREE.Color(color.secondary));
  const metallic = raw ? 0 : color.metallic ?? 0;
  Object.assign(m, {
    color: new THREE.Color(raw ? '#4a4a50' : fade ? '#ffffff' : color.primary),
    vertexColors: !!fade,
    metalness: metallic * 0.6,                 // 金屬漆：底色帶金屬反射，上面再一層 clearcoat
    iridescence: !raw && color.pearl ? 0.45 : 0, // 珍珠漆：轉動時微微虹彩
    iridescenceIOR: 1.35,
    iridescenceThicknessMinimum: 180,
    iridescenceThicknessMaximum: 420,
    map: raw ? tex.map : null,
    normalMap: raw ? tex.normal : null,
    roughnessMap: raw ? tex.roughness : null,
    anisotropyMap: raw ? tex.aniso : null,
    anisotropy: raw ? 0.6 : 0,
    roughness: raw ? finish.roughness : finish.roughness - metallic * 0.12,
    specularIntensity: raw ? 0.6 : 0.35, // 底層高光收斂，主要反射交給 clearcoat
    clearcoat: finish.clearcoat,
    clearcoatRoughness: finish.clearcoatRoughness,
  });
  m.normalScale.set(0.8, 0.8);
  m.needsUpdate = true;
  mats.accent.color.set(raw ? '#1a1a1a' : color.secondary);
  mats.accent.metalness = metallic * 0.6;
}

/** 漸層烤漆：依車架位置寫入頂點色，車頭主色 → 車尾副色（斜向過渡在座管附近） */
function writeFade(meshes, c1, c2) {
  const v = new THREE.Vector3(), c = new THREE.Color();
  for (const mesh of meshes) {
    mesh.updateMatrix();
    const pos = mesh.geometry.attributes.position;
    let attr = mesh.geometry.attributes.color;
    if (!attr) { attr = new THREE.Float32BufferAttribute(new Float32Array(pos.count * 3), 3); mesh.geometry.setAttribute('color', attr); }
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrix);
      const u = v.x - 0.35 * v.y;
      const t = THREE.MathUtils.smoothstep(u, -0.3, 0.12); // u 越小越靠車尾
      c.copy(c2).lerp(c1, t);
      attr.setXYZ(i, c.r, c.g, c.b);
    }
    attr.needsUpdate = true;
  }
}

/* =====================================================================
 * 程式生成車架
 * ===================================================================== */
function buildProceduralFrame(bike, size, mats) {
  const p = computePoints(size);
  const s = bike.shape;
  const frame = new THREE.Group();
  frame.name = 'frame';
  const add = (geo, mat = mats.frame) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    frame.add(mesh);
    return mesh;
  };
  const aero = s.tubeProfile !== 'round';
  const prof = s.tubeProfile;
  const K = 1.15; // 整體管徑係數
  const dtw = s.downTubeWidth * MM * K, ttw = s.topTubeWidth * MM * K;

  // ---- 頭管（錐形：下粗上細）----
  const htA = p.htTop.clone().addScaledVector(p.steer, -0.012);
  const htB = p.htBot.clone().addScaledVector(p.steer, 0.012);
  add(sweep([htA, htA.clone().lerp(htB, 0.5), htB], {
    profile: aero ? 'aero' : 'round',
    depth: s.tri ? [0.07, 0.092] : aero ? [0.058, 0.074] : [0.046, 0.058],
    width: aero ? [0.040, 0.050] : [0.044, 0.056],
    seg: 24, flare: { start: [1.08, 0.2], end: [1.14, 0.25] }, // 下端外擴銜接叉肩
  }));

  // ---- 上管 ----
  const ttA = p.htTop.clone().addScaledVector(p.steer, 0.024).addScaledVector(p.steerN, -0.008); // 起點略在轉向軸後方，端蓋藏進頭管
  const ttEnd = s.seatTubeCutout ? p.seatJ.clone().add(V(-0.07, -0.028)) : p.seatJ.clone();
  add(sweep(shaped(ttA, ttEnd, [[0.5, 0.006]]), {
    profile: aero ? 'aero' : 'round',
    depth: aero ? [ttw * 1.3, ttw * 0.95, ttw * 0.8] : [ttw * 1.2, ttw * 0.88, ttw * 0.8],
    width: aero ? [ttw * 0.85, ttw * 0.7, ttw * 0.62] : [ttw * 1.0, ttw * 0.85, ttw * 0.8],
    seg: 64, flare: { start: [1.55, 0.16], end: [1.35, 0.14] },
  }));

  // ---- 下管（略帶弧度，靠 BB 端最粗）----
  const dtA = p.htTop.clone().addScaledVector(p.steer, p.g.headTube * MM * 0.72).addScaledVector(p.steerN, -0.01);
  const dtB = V(0.005, 0.012);
  add(sweep(shaped(dtA, dtB, [[0.45, -0.01]]), {
    profile: prof,
    depth: prof === 'aero' ? [dtw * 0.95, dtw * 0.9, dtw] : prof === 'flat' ? [dtw * 0.75, dtw * 0.72, dtw * 0.8] : [dtw * 0.82, dtw * 0.86, dtw * 0.95],
    width: prof === 'aero' ? [dtw * 0.62, dtw * 0.6, dtw * 0.75] : prof === 'flat' ? [dtw * 0.82, dtw * 0.85, dtw * 0.95] : [dtw * 0.8, dtw * 0.85, dtw * 1.0],
    seg: 64, flare: { start: [1.5, 0.17], end: [1.3, 0.12] },
  }));

  // ---- 座管（空力車沿後輪微彎）----
  const stTop = p.seatJ.clone().addScaledVector(p.seatDir, 0.01);
  add(sweep(shaped(V(0, 0), stTop, s.tri ? [[0.3, -0.022], [0.68, -0.01]] : aero ? [[0.32, -0.012], [0.7, -0.004]] : [[0.5, -0.002]]), {
    profile: aero ? 'aero' : 'round',
    depth: s.tri ? [0.062, 0.05, 0.044] : aero ? [0.05, 0.042, 0.04] : [0.042, 0.036, 0.034],
    width: aero ? [0.036, 0.028, 0.03] : [0.04, 0.034, 0.033],
    seg: 56, flare: { start: [1.45, 0.16], end: [1.18, 0.1] },
  }));

  // ---- 座桿 ----
  add(sweep([p.seatJ.clone().addScaledVector(p.seatDir, -0.05), p.postTop], {
    profile: aero ? 'aero' : 'round',
    depth: aero ? 0.036 : 0.0272, width: aero ? 0.022 : 0.0272, seg: 4,
  }));

  // ---- 座管頂端接點（平滑銜接）----
  const ttDir = ttEnd.clone().sub(ttA).normalize();

  // ---- IsoFlow 式開孔：上管延伸到座管後方，下方以連桿封出孔洞 ----
  let ssStart;
  if (s.seatTubeCutout) {
    const link = p.seatDir.clone().multiplyScalar(p.seatLen * 0.68);
    add(sweep(shaped(ttEnd, link, [[0.5, 0.012]]), { profile: 'aero', depth: 0.026, width: 0.024, seg: 24, flare: { start: [1.2, 0.2], end: [1.6, 0.25] } }));
    // 上管尾端轉進連桿處的平滑轉角
    add(sweep([ttEnd.clone().addScaledVector(ttDir, -0.03), ttEnd.clone().add(V(-0.008, -0.004)), ttEnd.clone().lerp(link, 0.18)], { profile: 'aero', depth: [ttw * 0.85, 0.034, 0.028], width: [ttw * 0.62, 0.028, 0.025], seg: 18 }));
    ssStart = ttEnd;
  } else {
    const f = s.droppedSeatstay ? s.seatstayDrop : 0.97;
    ssStart = p.seatDir.clone().multiplyScalar(p.seatLen * f).add(V(-0.008, 0));
  }

  // ---- 後上叉、後下叉（左右各一）----
  const wave = s.wavyForks ? 0.006 : 0;
  for (const side of [1, -1]) {
    const heavy = s.asymmetric && side === DRIVE ? 1.22 : 1;
    const zs = (z) => V(0, 0, z * side);
    const drop = p.rear.clone().add(V(0.008, 0.012)).add(zs(0.064));

    const ssA = ssStart.clone().add(zs(0.012));
    const ssPts = shaped(ssA, drop, s.wavyForks ? [[0.35, wave * 0.6], [0.7, -wave * 0.6]] : [[0.5, 0.004]]);
    ssPts.forEach((q, i) => { if (i > 0 && i < ssPts.length - 1) q.z = side * lerp(0.012, 0.064, i / (ssPts.length - 1)) * 1.15; });
    add(sweep(ssPts, { profile: aero ? 'aero' : 'round', depth: [0.02, 0.016, 0.013], width: [0.016, 0.013, 0.011], seg: 56, flare: { start: [1.55, 0.2], end: [1.3, 0.12] } }));

    const csA = V(-0.02, 0.008).add(zs(0.04));
    const csPts = shaped(csA, drop.clone().add(V(0, -0.012)), s.wavyForks ? [[0.3, -wave], [0.62, wave]] : [[0.45, 0.006]]);
    csPts.forEach((q, i) => { if (i > 0 && i < csPts.length - 1) q.z = side * 0.066; });
    add(sweep(csPts, { profile: 'round', depth: [0.032 * heavy, 0.024 * heavy, 0.017], width: [0.024 * heavy, 0.017 * heavy, 0.012], seg: 56, flare: { start: [1.35, 0.2], end: [1.3, 0.12] } }));

    // 後勾（dropout）
    const dropout = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.032, 0.01, 3, 0.0045), mats.frame);
    dropout.position.copy(p.rear).add(V(0.006, 0.004)).add(zs(0.066));
    dropout.rotation.z = -0.35;
    dropout.castShadow = true;
    frame.add(dropout);
  }

  // ---- BB 五通 ----
  const bbShell = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.086, 32), mats.frame);
  bbShell.rotation.x = Math.PI / 2;
  bbShell.castShadow = true;
  frame.add(bbShell);
  const dtDir = dtA.clone().sub(dtB).normalize();
  const stDir = p.seatDir;
  add(sweep([dtB.clone().addScaledVector(dtDir, 0.07), V(0.004, 0.006), V(-0.03, 0.01), V(-0.07, 0.017)], {
    profile: 'round', depth: [dtw * 0.95, 0.056, 0.044, 0.034], width: [dtw * 0.95, 0.078, 0.084, 0.088], seg: 40,
    flare: { start: [0.95, 0.25] },
  }));
  // 座管根部包覆五通上緣
  add(sweep([V(-0.006, 0.004), V(0, 0).addScaledVector(stDir, 0.07)], { profile: aero ? 'aero' : 'round', depth: [0.06, 0.046], width: [0.07, 0.04], seg: 16, flare: { end: [0.9, 0.4] } }));

  // ---- 前叉 ----
  const crown = p.htBot.clone().addScaledVector(p.steer, -0.03); // 叉肩從頭管內部長出
  for (const side of [1, -1]) {
    const tip = p.front.clone().add(V(0, 0, side * 0.054));
    const a = crown.clone().add(V(0, 0, side * 0.012));
    const pts = s.wavyForks
      ? shaped(a, tip, [[0.12, 0], [0.4, 0.005], [0.68, -0.004], [0.88, 0.002]])
      : shaped(a, tip, [[0.12, 0], [0.55, -0.004], [0.85, 0.002]]);
    pts.forEach((q, i) => { if (i > 0 && i < pts.length - 1) q.z = side * (i === 1 ? 0.03 : lerp(0.042, 0.054, (i - 1) / (pts.length - 2))); });
    add(sweep(pts, { profile: aero ? 'aero' : 'round', depth: s.tri ? [0.064, 0.046, 0.03] : aero ? [0.05, 0.034, 0.022] : [0.042, 0.028, 0.02], width: [0.03, 0.02, 0.014], seg: 56, flare: { start: [1.3, 0.16], end: [1.25, 0.1] } }));
    const tipBox = new THREE.Mesh(new RoundedBoxGeometry(0.026, 0.028, 0.01, 3, 0.0045), mats.frame);
    tipBox.position.copy(tip); tipBox.castShadow = true;
    frame.add(tipBox);
  }

  // ---- 三鐵：上管前段的補給盒（bento box）、五通上方的整合收納盒 ----
  if (s.tri) {
    const up = V(-ttDir.y, ttDir.x);
    const b0 = ttA.clone().addScaledVector(ttDir, 0.05).addScaledVector(up, ttw * 0.62);
    add(sweep([b0, b0.clone().addScaledVector(ttDir, 0.07).addScaledVector(up, 0.004), b0.clone().addScaledVector(ttDir, 0.15)], {
      profile: 'flat', depth: [0.034, 0.04, 0.03], width: [0.04, 0.046, 0.04], seg: 24, flare: { start: [0.85, 0.2], end: [0.85, 0.2] },
    }));
  }
  if (s.storage) {
    const dtDirN = dtA.clone().sub(dtB).normalize();
    const back = V(-dtDirN.y, dtDirN.x); // 下管後上方（朝座管）
    const k0 = dtB.clone().addScaledVector(dtDirN, 0.09).addScaledVector(back, dtw * 0.5);
    add(sweep([k0, k0.clone().addScaledVector(dtDirN, 0.11).addScaledVector(back, 0.02), k0.clone().addScaledVector(dtDirN, 0.24).addScaledVector(back, 0.004)], {
      profile: 'aero', depth: [0.05, 0.07, 0.04], width: [0.05, 0.056, 0.044], seg: 32, flare: { start: [0.9, 0.2], end: [0.9, 0.25] },
    }));
  }

  // ---- 轉向管上的墊圈＋上蓋（配色副色）----
  const spacer = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.025, 28), s.integratedCockpit ? mats.frame : mats.accent);
  spacer.position.copy(p.htTop).addScaledVector(p.steer, -0.0125);
  spacer.rotation.z = -(Math.PI / 2 - p.ha);
  spacer.castShadow = true;
  frame.add(spacer);

  // ---- 輪軸（金屬）----
  const axleMat = metalMaterial('#2a2a2a', 0.35);
  for (const [pt, w] of [[p.rear, 0.15], [p.front, 0.12]]) {
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, w, 12), axleMat);
    axle.rotation.x = Math.PI / 2; axle.position.copy(pt);
    frame.add(axle);
  }
  mergeByMaterial(frame); // 減少 draw call
  mats.paintMeshes = [];
  frame.traverse((o) => { if (o.isMesh && o.material === mats.frame) mats.paintMeshes.push(o); });
  return { frame, points: p };
}

/* =====================================================================
 * .glb 模型車架
 * ===================================================================== */
const loader = new GLTFLoader();
const SLOT_PATTERNS = {
  wheels: /wheel|rim|spoke|hub|tire|tyre/i,
  cockpit: /handle|bar|stem|cockpit/i,
  saddle: /saddle|seat(?!.*(tube|post|stay))/i,
  groupset: /crank|chain|cassette|derail|sprocket|cog|brake|caliper|rotor|disc|pedal|shifter|lever/i,
  frame: /frame|fork|tube|stay|post|carbon/i,
};

async function buildModelFrame(bike, size, mats) {
  const gltf = await loader.loadAsync(bike.modelFile);
  const root = gltf.scene;
  const slots = { frame: [], wheels: [], cockpit: [], saddle: [], groupset: [], other: [] };
  const names = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    const chain = [];
    for (let n = o; n && n !== root; n = n.parent) chain.push(n.name);
    const key = chain.join('/');
    names.push(key);
    const slot = Object.keys(SLOT_PATTERNS).find((k) => SLOT_PATTERNS[k].test(key)) ?? 'other';
    slots[slot].push(o);
    if (slot === 'frame' && o.geometry.attributes.uv) o.material = mats.frame;
  });
  console.info('[BikeLab] 模型節點分類', Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v.length])), names);

  // 自動對齊：最長水平軸當車長 → 縮放到「軸距 + 輪徑」→ 置中、兩輪貼地
  let box = new THREE.Box3().setFromObject(root);
  let sz = box.getSize(V(0, 0, 0));
  if (sz.z > sz.x) { root.rotation.y = Math.PI / 2; root.updateMatrixWorld(true); }
  box = new THREE.Box3().setFromObject(root);
  sz = box.getSize(V(0, 0, 0));
  const p = computePoints(size);
  const targetLen = p.front.x - p.rear.x + WHEEL_R * 2;
  root.scale.multiplyScalar(targetLen / sz.x);
  // .glb 無法真正改幾何：非預設尺寸時依 stack 比例近似拉伸高度（UI 會標示「近似比例」）
  const def = bike.sizes.find((x) => x.label === bike.defaultSize);
  root.scale.y *= size.geometry.stack / def.geometry.stack;
  root.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(V(0, 0, 0));
  root.position.sub(V(c.x, box.min.y, c.z));

  const wrap = new THREE.Group();
  wrap.name = 'frame';
  wrap.add(root);
  return { frame: wrap, points: p, modelSlots: slots, fromModel: true };
}

/* =====================================================================
 * 聚焦：被選零件保持原色，其他部分降低彩度並淡化（shader 注入；每台車一個動畫值 focus）
 * ===================================================================== */
function enableDim(mat, focus) {
  if (mat.userData.dim) return;
  mat.userData.dim = { value: 0 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFocus = focus;
    sh.uniforms.uDim = mat.userData.dim;
    sh.fragmentShader = 'uniform float uFocus;\nuniform float uDim;\n' + sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
      float kDim = uFocus * uDim;
      float lum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(vec3(lum), vec3(0.925, 0.918, 0.902), 0.5), kDim * 0.85);`);
  };
  mat.customProgramCacheKey = () => 'bikelab-dim';
  mat.needsUpdate = true;
}

/* =====================================================================
 * 拆裝動畫：舊零件往外拆下並淡出 → 新零件從同方向裝上 → 六角扳手在固定點鎖螺絲
 * ===================================================================== */
const SWAP = { out: 520, in: 620, screw: 700 }; // ms（刻意放慢）
const ease = (k) => 1 - Math.pow(1 - k, 3);
function tween(ms, fn) {
  return new Promise((res) => {
    if (reducedMotion) { fn(1); res(); return; }
    const t0 = performance.now();
    const step = (now) => { const k = Math.min(1, (now - t0) / ms); fn(k); k < 1 ? requestAnimationFrame(step) : res(); };
    requestAnimationFrame(step);
  });
}
function setOpacity(root, a) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (m.userData.baseOpacity === undefined) m.userData.baseOpacity = m.opacity;
      const want = a < 0.999;
      if (m.transparent !== want) { m.transparent = want; m.needsUpdate = true; }
      m.opacity = m.userData.baseOpacity * a;
      m.depthWrite = !want || a > 0.6;
    }
    o.castShadow = a > 0.5;
  });
}
/** 六角扳手（L 形）：在固定點旋轉 2 圈後消失 */
function hexKey() {
  const g = new THREE.Group();
  const mat = new THREE.MeshPhysicalMaterial({ color: '#c9a227', metalness: 0.9, roughness: 0.3 });
  const long = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.07, 6), mat);
  long.position.y = 0.035;
  const short = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.022, 6), mat);
  short.rotation.z = Math.PI / 2; short.position.set(0.011, 0.07, 0);
  g.add(long, short);
  return g;
}

/* =====================================================================
 * 對外 API
 * ===================================================================== */
const disposeTree = (root) => root.traverse((o) => {
  if (o.geometry) o.geometry.dispose();
  if (o.material) [].concat(o.material).forEach((m) => m.dispose()); // 快取貼圖（textures.js）不在此釋放
});

/** @param build { category: part物件 } */
export async function buildBike(bike, sizeLabel, look, build = {}) {
  const size = bike.sizes.find((x) => x.label === sizeLabel) ?? bike.sizes.find((x) => x.label === bike.defaultSize);
  const mats = createFrameMaterials();

  let built = null;
  if (bike.modelFile) {
    try { built = await buildModelFrame(bike, size, mats); }
    catch (e) { console.warn(`[BikeLab] 無法載入 ${bike.modelFile}，改用程式生成車架`, e.message); }
  }
  const fromModel = !!built;
  if (!built) built = buildProceduralFrame(bike, size, mats);
  applyLook(mats, look); // 車架建好後再套（漸層需要頂點）

  // group（世界）→ bikeG（隨胎高上下）→ frame / partsRoot；shoesRoot 固定在地面
  const group = new THREE.Group();
  group.name = bike.id;
  const bikeG = new THREE.Group();
  group.add(bikeG);
  const p = built.points;
  // BB 為原點 → 世界座標：兩輪貼地、軸距中點在 x=0（模型車架已自行對齊，零件仍用同一偏移近似）
  const offset = V(-(p.rear.x + p.front.x) / 2, WHEEL_R - p.drop, 0);
  if (!fromModel) built.frame.position.copy(offset);
  bikeG.add(built.frame);

  const partsRoot = new THREE.Group();
  partsRoot.name = 'parts';
  partsRoot.position.copy(offset);
  bikeG.add(partsRoot);
  const shoesRoot = new THREE.Group();
  shoesRoot.name = 'shoes-root';
  group.add(shoesRoot);
  const focus = { value: 0 };

  // 每類零件：拆下方向（partsRoot 座標）與鎖螺絲的位置
  const crankEnd = V(CRANK_LEN * Math.cos(CRANK_PHI), CRANK_LEN * Math.sin(CRANK_PHI), 0.1);
  const SWAP_DIR = {
    wheels: [V(0, 0, 0.42), () => p.front.clone().add(V(0, 0, 0.07))],
    tires: [V(0, 0.05, 0.36), () => p.front.clone().add(V(0, 0.33, 0))],
    groupset: [V(0, -0.04, 0.3), () => V(0, 0, 0.06)],
    cockpit: [V(0.12, 0.14, 0), () => p.htTop.clone().addScaledVector(p.steer, -0.05).add(V(0.02, 0, 0))],
    saddle: [p.seatDir.clone().multiplyScalar(0.2), () => p.postTop.clone().add(V(0, -0.02, 0.025))],
    pedals: [V(0, 0, 0.22), () => crankEnd],
    shifters: [V(0.08, 0.1, 0), null],
    shoes: [V(0, 0.12, 0), null],
  };

  const slots = {}, visuals = {};
  let swapChain = Promise.resolve();
  async function swapIn(name, wrap, old) {
    const [dir, boltAt] = SWAP_DIR[name] ?? [V(0, 0.1, 0), null];
    if (old) {
      await tween(SWAP.out, (k) => { const e = ease(k); old.position.copy(dir).multiplyScalar(e); setOpacity(old, 1 - e); });
      disposeTree(old); old.removeFromParent();
    }
    wrap.visible = true;
    await tween(SWAP.in, (k) => { const e = ease(k); wrap.position.copy(dir).multiplyScalar(1 - e); setOpacity(wrap, Math.min(1, e * 1.4)); });
    wrap.position.set(0, 0, 0);
    setOpacity(wrap, 1);
    if (!boltAt || reducedMotion) return;
    const key = hexKey();
    key.position.copy(boltAt());
    (name === 'shoes' ? shoesRoot : partsRoot).add(key);
    await tween(SWAP.screw, (k) => { key.rotation.y = k * Math.PI * 4; key.position.y = boltAt().y + 0.01 * (1 - k); key.scale.setScalar(k < 0.15 ? k / 0.15 : k > 0.85 ? (1 - k) / 0.15 : 1); });
    disposeTree(key); key.removeFromParent();
  }
  function mount(name, slot, animate) {
    const parent = name === 'shoes' ? shoesRoot : partsRoot;
    const old = slots[name];
    const wrap = new THREE.Group();
    wrap.name = name;
    wrap.add(slot);
    wrap.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    parent.add(wrap);
    slots[name] = wrap;
    if (animate && !reducedMotion) {
      wrap.visible = false;
      // 依序播放，避免同時換多個零件（例如套件連動變把）時動畫重疊
      swapChain = swapChain.then(() => swapIn(name, wrap, old));
    } else if (old) { disposeTree(old); old.removeFromParent(); }
  }
  /** 只替換該分類的 mesh；煞變把同時依賴套件與把手 → 兩者任一改變就重建；卡鞋跟著卡踏系統 */
  function setPart(category, part, animate = false) {
    const builder = PART_BUILDERS[category];
    if (!builder || !part) return;
    if (fromModel) built.modelSlots[category === 'tires' ? 'wheels' : category]?.forEach((m) => { m.visible = false; });
    visuals[category] = part.visual;
    mount(category, mergeByMaterial(builder(p, part.visual, bike)), animate);
    if ((category === 'groupset' || category === 'cockpit') && visuals.groupset && visuals.cockpit) {
      mount('shifters', mergeByMaterial(buildShifters(p, visuals.groupset, visuals.cockpit)), animate);
    }
    if (category === 'pedals') mount('shoes', mergeByMaterial(buildShoes(part.visual)), animate);
    if (category === 'tires') bikeG.position.y = tireOuterR(part.visual.width) - WHEEL_R; // 胎高改變 → 整車貼地
    applyFocus();
  }

  // ---- 聚焦與點選 ----
  let focusCat = null;
  const slotOf = (o) => { while (o && o.parent !== partsRoot && o.parent !== shoesRoot && o !== built.frame) o = o.parent; return o; };
  const CAT_OF_SLOT = { shifters: 'groupset', shoes: 'pedals' };
  const catOf = (slot) => (!slot ? null : slot === built.frame ? 'frame' : CAT_OF_SLOT[slot.name] ?? slot.name);
  function applyFocus() {
    group.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) { enableDim(m, focus); m.userData.dim.value = focusCat && catOf(slotOf(o)) !== focusCat ? 1 : 0; }
    });
  }
  Object.entries(build).forEach(([cat, part]) => setPart(cat, part));

  return {
    group,
    points: p,
    fromModel,
    slots,
    focus,
    setPart,
    setFocus(cat) { focusCat = cat; applyFocus(); },
    /** 射線點到哪一類零件（wheels / tires / groupset / cockpit / saddle / pedals / frame），沒點到回傳 null */
    pick(raycaster) {
      for (const hit of raycaster.intersectObject(group, true)) { if (!hit.object.visible) continue; const c = catOf(slotOf(hit.object)); if (c) return c; }
      return null;
    },
    setLook: (l) => applyLook(mats, l),
    dispose() { disposeTree(group); group.removeFromParent(); },
  };
}
