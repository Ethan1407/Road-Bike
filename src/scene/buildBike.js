import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { getCarbonTextures, CARBON_TILE_M } from './textures.js';
import { sweep, shaped, lerp, metalMaterial, PART_BUILDERS, buildShifters, buildShoes, buildComputer, buildLights, tireOuterR, mergeByMaterial, CRANK_PHI, CRANK_LEN, BEAD_R } from './parts.js';
import { reducedMotion, requestRender } from './setupScene.js';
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
    sheen: raw ? 0.25 : 0.4,          // 邊緣高光（掠射角變亮）：暗色車漆的輪廓也看得清楚
    sheenRoughness: 0.32,
    sheenColor: new THREE.Color(raw ? '#8a8a90' : '#d8d8dc'),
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
  // 三鐵車：管件前後方向很深（大面積翼型）、側向很窄 → 深度放大、寬度收窄
  const TD = (s.tri ? 1.32 : 1) * (s.depthScale ?? 1), TW = (s.tri ? 0.8 : 1) * (s.widthScale ?? 1); // depthScale：管型深淺（爬坡車淺、空力車深）
  const dep = (arr) => arr.map((v) => v * TD), lat = (arr) => arr.map((v) => v * TW);

  // ---- 頭管（錐形：下粗上細）----
  const htA = p.htTop.clone().addScaledVector(p.steer, -0.012);
  const htB = p.htBot.clone().addScaledVector(p.steer, 0.012);
  add(sweep([htA, htA.clone().lerp(htB, 0.5), htB], {
    profile: aero ? 'aero' : 'round',
    depth: s.tri ? [0.082, 0.11] : aero ? [0.058, 0.074] : [0.046, 0.058],
    width: aero ? [0.040, 0.050] : [0.044, 0.056],
    seg: 24, flare: { start: [1.08, 0.2], end: [1.14, 0.25] }, // 下端外擴銜接叉肩
  }));
  if (s.noseCone) {
    // Tarmac SL8「Speed Sniffer」：頭管前方往前突出的鼻錐，前緣尖銳，轉向管位於加長頭管的後側
    const nA = p.htTop.clone().addScaledVector(p.steer, 0.004).addScaledVector(p.steerN, 0.022);
    const nB = p.htBot.clone().addScaledVector(p.steer, -0.006).addScaledVector(p.steerN, 0.034);
    add(sweep([nA, nA.clone().lerp(nB, 0.5).addScaledVector(p.steerN, 0.004), nB], { profile: 'blade', depth: [0.05, 0.068, 0.074], width: [0.034, 0.042, 0.05], seg: 24, flare: { end: [1.06, 0.2] } }));
  }
  if (s.integratedFork) {
    // 一體式前叉：叉肩做成頭管的延伸（同截面、平順收進叉腿），看不到明顯的叉肩分界
    add(sweep([p.htBot.clone().addScaledVector(p.steer, -0.03), p.htBot.clone().addScaledVector(p.steer, 0.028)], { profile: aero ? 'aero' : 'round', depth: [0.078, 0.07], width: [0.056, 0.09], seg: 16 }));
  }

  // ---- 上管 ----
  const ttA = p.htTop.clone().addScaledVector(p.steer, 0.024).addScaledVector(p.steerN, -0.008); // 起點略在轉向軸後方，端蓋藏進頭管
  // 上管尾端：IsoFlow 往後延伸成座管懸臂；Compact（TCR）在座管較低處接上，後三角變小
  const ttEnd = s.seatTubeCutout ? p.seatJ.clone().add(V(-0.085, -0.02))
    : s.compactRear ? p.seatDir.clone().multiplyScalar(p.seatLen * 0.8) : p.seatJ.clone();
  // Beam（無座管）：上管就是承受座桿的主樑，越往後越粗
  add(sweep(shaped(ttA, ttEnd, [[0.5, s.beam ? 0.01 : 0.006]]), {
    profile: aero ? 'aero' : 'round',
    depth: dep(s.beam ? [ttw * 1.15, ttw * 1.05, ttw * 1.25] : aero ? [ttw * 1.3, ttw * 0.95, ttw * 0.8] : [ttw * 1.2, ttw * 0.88, ttw * 0.8]),
    width: lat(aero ? [ttw * 0.85, ttw * 0.7, ttw * 0.62] : [ttw * 1.0, ttw * 0.85, ttw * 0.8]),
    seg: 64, flare: { start: [1.55, 0.16], end: s.beam ? [1, 0.1] : [1.35, 0.14] }, // Beam 尾端接主樑尾段，不外擴
  }));

  // ---- 下管（略帶弧度，靠 BB 端最粗）----
  const dtA = p.htTop.clone().addScaledVector(p.steer, p.g.headTube * MM * 0.72).addScaledVector(p.steerN, -0.01);
  const dtB = V(0.005, 0.012);
  const dtProf = s.downTubeProfile ?? prof;
  add(sweep(shaped(dtA, dtB, [[0.45, -0.01]]), {
    profile: dtProf,
    depth: dep(dtProf === 'aero' ? [dtw * 0.95, dtw * 0.9, dtw] : dtProf === 'flat' ? [dtw * 0.75, dtw * 0.72, dtw * 0.8] : [dtw * 0.82, dtw * 0.86, dtw * 0.95]),
    width: lat(dtProf === 'aero' ? [dtw * 0.62, dtw * 0.6, dtw * 0.75] : dtProf === 'flat' ? [dtw * 0.82, dtw * 0.85, dtw * 0.95] : [dtw * 0.8, dtw * 0.85, dtw * 1.0]).map((v) => v * (s.downTubeWide ?? 1)),
    seg: 64, flare: { start: [1.5, 0.17], end: [1.3, 0.12] },
  }));

  // ---- 座管（空力車沿後輪微彎）----
  // ISP（一體式座管）：座管直接延伸到坐墊下方，上面只接一個座管帽
  const stTop = s.isp ? p.postTop.clone().addScaledVector(p.seatDir, -0.07) : p.seatJ.clone().addScaledVector(p.seatDir, 0.01);
  if (!s.beam) add(sweep(shaped(V(0, 0), stTop, s.tri ? [[0.3, -0.022], [0.68, -0.01]] : aero ? [[0.32, -0.012], [0.7, -0.004]] : [[0.5, -0.002]]), {
    profile: aero ? 'aero' : 'round',
    depth: (s.tri ? [0.078, 0.064, 0.056] : aero ? [0.05, 0.042, 0.04] : [0.042, 0.036, 0.034]).map((v) => v * (s.seatTubeScale ?? 1)),
    width: (aero ? [0.036, 0.028, 0.03] : [0.04, 0.034, 0.033]).map((v) => v * (s.seatTubeScale ?? 1)),
    seg: 56, flare: { start: [1.45, 0.16], end: [1.18, 0.1] },
  }));

  // ---- 座桿（ISP 則是座管帽；一般車架在座管頂端有座管束，整合式束環的車架看不到） ----
  if (s.isp) {
    add(sweep([stTop.clone().addScaledVector(p.seatDir, -0.03), p.postTop], { profile: 'aero', depth: [0.04, 0.034], width: [0.03, 0.026], seg: 6 }), mats.accent);
  } else {
    // 座管本體改由「座管」零件（parts.js buildSeatpost）生成，可換避震／偏移座管
    if (!s.integratedClamp && !s.beam && !s.seatTubeCutout) {
      const clamp = new THREE.Mesh(new THREE.CylinderGeometry(aero ? 0.024 : 0.019, aero ? 0.024 : 0.019, 0.014, 24), mats.accent);
      clamp.position.copy(stTop.clone().addScaledVector(p.seatDir, -0.004));
      clamp.quaternion.setFromUnitVectors(V(0, 1, 0), p.seatDir);
      clamp.scale.set(aero ? 1.25 : 1, 1, aero ? 0.75 : 1);
      clamp.castShadow = true;
      frame.add(clamp);
    }
  }

  // ---- 座管頂端接點（平滑銜接）----
  const ttDir = ttEnd.clone().sub(ttA).normalize();
  if (s.beam) {
    // 主樑尾端：越過座桿後收成圓頭，座桿從這裡插入
    add(sweep([ttEnd.clone().addScaledVector(ttDir, -0.04), ttEnd.clone().addScaledVector(ttDir, 0.035)], { profile: 'aero', depth: [ttw * 1.25 * TD, ttw * 0.85 * TD], width: [ttw * 0.6 * TW, ttw * 0.5 * TW], seg: 12 }));
  }

  // ---- IsoFlow 式開孔：上管延伸到座管後方，下方以連桿封出孔洞 ----
  let ssStart;
  if (s.seatTubeCutout) {
    // IsoFlow：座管上段變成懸臂（座管頂端與上管尾端之間是大開孔），後上叉接到下方連桿
    const link = p.seatDir.clone().multiplyScalar(p.seatLen * 0.56);
    add(sweep(shaped(ttEnd, link, [[0.5, 0.016]]), { profile: 'aero', depth: [0.03, 0.026, 0.03], width: 0.026, seg: 24, flare: { start: [1.2, 0.2], end: [1.6, 0.25] } }));
    // 上管尾端轉進連桿處的平滑轉角
    add(sweep([ttEnd.clone().addScaledVector(ttDir, -0.03), ttEnd.clone().add(V(-0.008, -0.004)), ttEnd.clone().lerp(link, 0.18)], { profile: 'aero', depth: [ttw * 0.85, 0.034, 0.028], width: [ttw * 0.62, 0.028, 0.025], seg: 18 }));
    ssStart = link.clone().add(V(-0.01, 0.004));
  } else if (s.compactRear) {
    ssStart = ttEnd.clone().add(V(-0.012, -0.004));
  } else {
    const f = s.droppedSeatstay ? s.seatstayDrop : 0.97;
    ssStart = p.seatDir.clone().multiplyScalar(p.seatLen * f).add(V(-0.008, 0));
  }

  // ---- 後上叉、後下叉（左右各一）----
  const wave = s.wavyForks ? (s.onda ? (s.ondaAmp ?? 0.013) : 0.006) : 0; // Onda：明顯的 S 形波浪（ondaAmp 調幅度，與 Blender 腳本共用）
  for (const side of [1, -1]) {
    const heavy = (s.asymmetric && side === DRIVE ? 1.22 : 1) * (s.beam ? 1.35 : 1); // Beam 車只靠後下叉撐住後輪
    const zs = (z) => V(0, 0, z * side);
    const drop = p.rear.clone().add(V(0.008, 0.012)).add(zs(0.064));

    const ssA = ssStart.clone().add(zs(0.012));
    let ssPts = shaped(ssA, drop, s.wavyForks ? [[0.35, wave * 0.6], [0.7, -wave * 0.6]] : [[0.5, 0.004]]);
    if (s.horizontalStays) {
      // 水平後上叉：從後勾往上，接近座管高度時急轉成水平，再接到座管
      const cornerX = drop.x + 0.05;
      ssPts = [ssA, V(lerp(ssA.x, cornerX, 0.5), ssA.y - 0.004), V(cornerX + 0.01, ssA.y - 0.012), V(cornerX - 0.012, ssA.y - 0.05), V(drop.x + 0.012, lerp(ssA.y, drop.y, 0.6)), drop];
    }
    ssPts.forEach((q, i) => { if (i > 0 && i < ssPts.length - 1) q.z = side * lerp(0.012, 0.064, i / (ssPts.length - 1)) * 1.15; });
    const ssK = (s.slimStays ? 0.78 : 1) * (s.asymmetric && side === DRIVE ? 1.15 : 1);
    if (!s.beam) add(sweep(ssPts, { profile: aero ? 'aero' : 'round', depth: [0.02 * ssK, 0.016 * ssK, 0.013 * ssK], width: [0.016 * ssK, 0.013 * ssK, 0.011], seg: 56, flare: { start: [1.55, 0.2], end: [1.3, 0.12] } }));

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
  if (s.bbKeel) {
    // Dogma F「Aero-Keel」：五通往前延伸的粗壯龍骨，沿下管底部收尖
    add(sweep([V(-0.02, -0.004), V(0.03, -0.012), V(0.09, 0.0), V(0.15, 0.03)], { profile: 'aero', depth: [0.07, 0.074, 0.06, 0.05], width: [0.09, 0.08, 0.06, 0.05], seg: 32, flare: { end: [0.9, 0.3] } }));
  }
  // 座管根部包覆五通上緣
  if (!s.beam) add(sweep([V(-0.006, 0.004), V(0, 0).addScaledVector(stDir, 0.07)], { profile: aero ? 'aero' : 'round', depth: [0.06, 0.046], width: [0.07, 0.04], seg: 16, flare: { end: [0.9, 0.4] } }));

  // ---- 前叉 ----
  const crown = p.htBot.clone().addScaledVector(p.steer, -0.03); // 叉肩從頭管內部長出
  for (const side of [1, -1]) {
    const tip = p.front.clone().add(V(0, 0, side * 0.054));
    const a = crown.clone().add(V(0, 0, side * 0.012));
    const pts = s.wavyForks
      ? (s.onda ? shaped(a, tip, [[0.12, 0], [0.36, 0.013 * (s.ondaAmp ?? 0.013) / 0.013], [0.64, -0.012 * (s.ondaAmp ?? 0.013) / 0.013], [0.87, 0.006 * (s.ondaAmp ?? 0.013) / 0.013]]) : shaped(a, tip, [[0.12, 0], [0.4, 0.005], [0.68, -0.004], [0.88, 0.002]]))
      : shaped(a, tip, [[0.12, 0], [0.55, -0.004], [0.85, 0.002]]);
    pts.forEach((q, i) => { if (i > 0 && i < pts.length - 1) q.z = side * (i === 1 ? 0.03 : lerp(0.042, 0.054, (i - 1) / (pts.length - 2))); });
    add(sweep(pts, { profile: aero ? 'aero' : 'round', depth: s.tri ? [0.078, 0.054, 0.032] : aero ? [0.05, 0.034, 0.022] : [0.042, 0.028, 0.02], width: [0.03, 0.02, 0.014], seg: 56, flare: { start: [1.3, 0.16], end: [1.25, 0.1] } }));
    if (s.dropoutCovers) {
      // 前叉後勾護蓋：把貫通軸頭包起來的水滴形整流罩
      add(sweep([tip.clone().add(V(0.024, 0.012, side * 0.004)), tip.clone().add(V(-0.026, -0.006, side * 0.006))], { profile: 'aero', depth: [0.03, 0.05], width: [0.016, 0.02], seg: 12 }));
    } else {
      const tipBox = new THREE.Mesh(new RoundedBoxGeometry(0.026, 0.028, 0.01, 3, 0.0045), mats.frame);
      tipBox.position.copy(tip); tipBox.castShadow = true;
      frame.add(tipBox);
    }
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
  if (s.dSpacer) {
    // D 形豎管與墊圈（後側平切），兩片墊圈中間有細縫
    for (const k of [0, 1]) add(sweep([p.htTop.clone().addScaledVector(p.steer, -0.0125 * k - 0.0005), p.htTop.clone().addScaledVector(p.steer, -0.0125 * (k + 1) + 0.0005)], { profile: 'aero', depth: 0.042, width: 0.036, seg: 2 }), mats.accent);
  } else {
    const spacer = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.025, 28), s.integratedCockpit ? mats.frame : mats.accent);
    spacer.position.copy(p.htTop).addScaledVector(p.steer, -0.0125);
    spacer.rotation.z = -(Math.PI / 2 - p.ha);
    spacer.castShadow = true;
    frame.add(spacer);
  }

  if (s.tri) {
    // 三鐵：座管後方、五通上方的整合式後煞車／儲物整流罩
    const back = V(-Math.sin(p.sa), -Math.cos(p.sa));
    const k0 = p.seatDir.clone().multiplyScalar(0.05).addScaledVector(back, 0.03), k1 = p.seatDir.clone().multiplyScalar(0.19).addScaledVector(back, 0.022);
    add(sweep([k0, k0.clone().lerp(k1, 0.5).addScaledVector(back, 0.006), k1], { profile: 'aero', depth: [0.05, 0.062, 0.04], width: [0.05, 0.054, 0.04], seg: 24, flip: true, flare: { start: [0.9, 0.25], end: [0.85, 0.3] } }));
  }

  // ---- 輪軸（金屬）＋非傳動側的貫通軸把手 ----
  const axleMat = metalMaterial('#2a2a2a', 0.35);
  for (const [pt, w] of [[p.rear, 0.15], [p.front, 0.12]]) {
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, w, 12), axleMat);
    axle.rotation.x = Math.PI / 2; axle.position.copy(pt);
    frame.add(axle);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 20), axleMat);
    cap.rotation.x = Math.PI / 2; cap.position.copy(pt).add(V(0, 0, -w / 2 - 0.002));
    const lever = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.008, 0.005, 2, 0.002), axleMat);
    lever.position.copy(pt).add(V(-0.022, 0.006, -w / 2 - 0.005)); lever.rotation.z = 0.25;
    frame.add(cap, lever);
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
 * 預先建好的車架模型（Blender，tools/blender/build_frame.py）：public/models/frames/<id>/<size>.glb
 * manifest.json 列出有哪些車款／尺寸；沒有就退回程式生成。座標與程式生成相同（BB 原點、公尺）。
 * ===================================================================== */
const frameLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
let manifestP = null;
function frameManifest() {
  manifestP ??= fetch(`${import.meta.env.BASE_URL}models/frames/manifest.json`)
    .then((r) => (r.ok ? r.json() : {}))
    .catch((e) => { console.warn('[BikeLab] 讀不到車架模型清單，全部改用程式生成', e.message); return {}; });
  return manifestP;
}
async function hasFrameModel(bike, size) {
  if (bike.custom) return false;
  return ((await frameManifest())[bike.id] ?? []).includes(size.label);
}
/** 載入 glb 車架：套上網頁的車漆材質（漸層／裸碳）＋模型烘焙的 AO 貼圖；輪軸等金屬小零件仍用程式生成 */
async function loadFrameModel(bike, size, mats) {
  const url = `${import.meta.env.BASE_URL}models/frames/${bike.id}/${encodeURIComponent(size.label)}.glb`;
  const gltf = await frameLoader.loadAsync(url);
  let src = null;
  gltf.scene.traverse((o) => { if (o.isMesh && !src) src = o; });
  if (!src) throw new Error(`${url} 裡沒有網格`);
  // Meshopt 量化：座標存成整數、還原用的縮放／位移放在節點上 → 轉回 float 並套用節點變換（才能和其他零件合併、計算）
  gltf.scene.updateMatrixWorld(true);
  const geo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.geometry.attributes)) {
    const arr = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) for (let c = 0; c < attr.itemSize; c++) arr[i * attr.itemSize + c] = attr.getComponent(i, c);
    geo.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize));
  }
  geo.setIndex(src.geometry.index ? Array.from(src.geometry.index.array) : null);
  geo.applyMatrix4(src.matrixWorld);
  src.geometry.dispose();
  const ao = src.material?.aoMap ?? null;
  // UV：模型的 UV 是 0–1 的展開（給 AO 用，放到第二組 uv1）；碳纖維紋路需要以公尺計的 UV → 依 uvMeters 縮放第一組
  const uvMeters = src.userData?.uvMeters ?? gltf.scene.userData?.uvMeters ?? 1;
  if (geo.attributes.uv) {
    geo.setAttribute('uv1', geo.attributes.uv.clone());
    const uv = geo.attributes.uv, k = uvMeters / CARBON_TILE_M;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * k, uv.getY(i) * k);
  }
  if (ao) { ao.channel = 1; mats.frame.aoMap = ao; mats.frame.aoMapIntensity = 0.6; } // AO 只加深凹處與接縫，不讓整台車變暗
  src.material?.dispose();
  const frame = new THREE.Group();
  frame.name = 'frame';
  const mesh = new THREE.Mesh(geo, mats.frame);
  mesh.castShadow = true;
  frame.add(mesh);
  mats.paintMeshes = [mesh];
  const p = computePoints(size);
  addFrameHardware(frame, p, bike.shape, mats);
  mergeByMaterial(frame);
  mats.paintMeshes = frame.children.filter((m) => m.material === mats.frame);
  return { frame, points: p, ao };
}
/** 模型車架上的金屬小零件：前後輪軸、貫通軸把手、頭管墊圈（程式生成，與程式生成車架相同） */
function addFrameHardware(frame, p, s, mats) {
  const spacer = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.025, 28), s.integratedCockpit ? mats.frame : mats.accent);
  spacer.position.copy(p.htTop).addScaledVector(p.steer, -0.0125);
  spacer.rotation.z = -(Math.PI / 2 - p.ha);
  frame.add(spacer);
  const axleMat = metalMaterial('#2a2a2a', 0.35);
  for (const [pt, w] of [[p.rear, 0.15], [p.front, 0.12]]) {
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, w, 12), axleMat);
    axle.rotation.x = Math.PI / 2; axle.position.copy(pt);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.006, 20), axleMat);
    cap.rotation.x = Math.PI / 2; cap.position.copy(pt).add(V(0, 0, -w / 2 - 0.002));
    const lever = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.008, 0.005, 2, 0.002), axleMat);
    lever.position.copy(pt).add(V(-0.022, 0.006, -w / 2 - 0.005)); lever.rotation.z = 0.25;
    frame.add(axle, cap, lever);
  }
  frame.traverse((o) => { if (o.isMesh) o.castShadow = true; });
}
const FRAME_AO = new Map(); // 快取 key → AO 貼圖（快取命中時補回材質）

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
export function tween(ms, fn) {
  return new Promise((res) => {
    if (reducedMotion) { fn(1); requestRender(true); res(); return; }
    const t0 = performance.now();
    // 用 performance.now()（rAF 的時間戳在部分環境與 performance.now 不同步，可能讓動畫卡住）
    // rAF 為主；另以 setTimeout 備援（背景分頁或無頭瀏覽器 rAF 可能暫停，動畫不能因此卡住）
    let done = false, raf = 0, to = 0;
    const step = () => {
      cancelAnimationFrame(raf); clearTimeout(to);
      if (done) return;
      const k = Math.min(1, Math.max(0, (performance.now() - t0) / ms));
      fn(k);
      requestRender(true); // 動畫中持續算圖（含陰影）
      if (k >= 1) { done = true; res(); return; }
      raf = requestAnimationFrame(step); to = setTimeout(step, 50);
    };
    raf = requestAnimationFrame(step); to = setTimeout(step, 50);
  });
}
export function setOpacity(root, a) {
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
/** 落地式打氣筒：底座、筒身、壓力錶、T 形握把（handle 會上下打氣）、氣嘴頭與軟管 */
function floorPump(base, valve) {
  const g = new THREE.Group();
  const body = new THREE.MeshPhysicalMaterial({ color: '#d9381e', metalness: 0.4, roughness: 0.35, clearcoat: 0.6 });
  const dark = new THREE.MeshPhysicalMaterial({ color: '#1b1b1d', roughness: 0.6 });
  const steel = new THREE.MeshPhysicalMaterial({ color: '#b9bcc0', metalness: 1, roughness: 0.25 });
  const mesh = (geo, mat, pos) => { const m = new THREE.Mesh(geo, mat); m.position.copy(pos); m.castShadow = true; g.add(m); return m; };
  const H = 0.58;
  mesh(new THREE.BoxGeometry(0.2, 0.016, 0.05), dark, V(base.x, base.y + 0.008, base.z));                 // 底座踏板
  mesh(new THREE.CylinderGeometry(0.019, 0.022, H, 20), body, V(base.x, base.y + H / 2 + 0.016, base.z));  // 筒身
  const gauge = mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.014, 24), dark, V(base.x, base.y + 0.07, base.z + 0.03));
  gauge.rotation.x = Math.PI / 2;
  mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.002, 24), new THREE.MeshBasicMaterial({ color: '#f4f2ec' }), V(base.x, base.y + 0.07, base.z + 0.038)).rotation.x = Math.PI / 2;
  const handle = new THREE.Group();                                                                       // 活塞桿＋T 形握把
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.16, 10), steel); rod.position.y = -0.08;
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.17, 16), dark); grip.rotation.x = Math.PI / 2;
  handle.add(rod, grip);
  handle.position.set(base.x, base.y + H + 0.1, base.z);
  g.add(handle);
  const start = V(base.x, base.y + 0.05, base.z - 0.02);                                                   // 軟管：筒底 → 地面 → 氣嘴
  const hose = new THREE.CatmullRomCurve3([start, start.clone().add(V(0, -0.03, -0.06)), base.clone().lerp(valve, 0.5).setY(base.y + 0.02), valve.clone().add(V(0, -0.06, 0.04)), valve.clone().add(V(0, -0.01, 0.012))]);
  mesh(new THREE.TubeGeometry(hose, 40, 0.004, 8, false), dark, V(0, 0, 0));
  mesh(new RoundedBoxGeometry(0.02, 0.03, 0.02, 2, 0.005), dark, valve.clone().add(V(0, -0.005, 0.012)));     // 氣嘴頭
  return { g, handle, top: handle.position.y };
}

/* =====================================================================
 * 對外 API
 * ===================================================================== */
const disposeTree = (root) => root.traverse((o) => {
  if (o.geometry && !o.geometry.userData.cached) o.geometry.dispose(); // 快取中的 geometry 留給下次重用
  if (o.material) [].concat(o.material).forEach((m) => m.dispose());  // 快取貼圖（textures.js）不在此釋放
});

/* =====================================================================
 * Geometry 快取：每個插槽（車架、輪組、套件…）生成過一次就把合併後的 geometry 存起來，
 * 下次同一台車、同尺寸、同零件組合時直接重用（只複製材質，避免聚焦淡化／動畫互相影響）。
 * 含燈光或 Sprite 的插槽（車燈）不快取。LRU：超過上限時釋放最久沒用的。
 * ===================================================================== */
const GEO_CACHE = new Map();
const GEO_CACHE_MAX = 160;
const _inv = new THREE.Matrix4();
function snapshot(root, roleOf = () => null) {
  let ok = true;
  root.traverse((o) => { if (o.isSprite || o.isLight) ok = false; });
  if (!ok) return null;
  root.updateMatrixWorld(true);
  _inv.copy(root.matrixWorld).invert();
  const entries = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.userData.cached = true;
    const role = roleOf(o.material);
    entries.push({
      geometry: o.geometry, role, material: role ? null : o.material.clone(), // 未經聚焦／淡化修改的原始材質
      matrix: o.matrixWorld.clone().premultiply(_inv), castShadow: o.castShadow, userData: { ...o.userData },
      instanced: o.isInstancedMesh ? { count: o.count, array: o.instanceMatrix.array.slice() } : null,
    });
  });
  return entries;
}
function instantiate(entries, roleMats = {}, ownGeo = () => false) {
  const g = new THREE.Group();
  for (const e of entries) {
    const mat = e.role ? roleMats[e.role] : e.material.clone();
    // 車架烤漆的漸層寫在頂點色：每個實例用自己的 color attribute（共用位置／法線／UV）
    let geo = e.geometry;
    if (ownGeo(e)) { geo = new THREE.BufferGeometry(); geo.index = e.geometry.index; for (const [k, a] of Object.entries(e.geometry.attributes)) if (k !== 'color') geo.setAttribute(k, a); geo.userData.shared = true; }
    const m = e.instanced ? new THREE.InstancedMesh(geo, mat, e.instanced.count) : new THREE.Mesh(geo, mat);
    if (e.instanced) m.instanceMatrix.array.set(e.instanced.array);
    e.matrix.decompose(m.position, m.quaternion, m.scale);
    m.castShadow = e.castShadow;
    Object.assign(m.userData, e.userData);
    g.add(m);
  }
  return g;
}
function cacheGet(key) {
  const e = GEO_CACHE.get(key);
  if (e) { GEO_CACHE.delete(key); GEO_CACHE.set(key, e); }   // LRU：移到最新
  return e;
}
function cachePut(key, entries) {
  GEO_CACHE.set(key, entries);
  while (GEO_CACHE.size > GEO_CACHE_MAX) {
    const [oldKey, old] = GEO_CACHE.entries().next().value;
    GEO_CACHE.delete(oldKey);
    old.forEach((e) => { e.geometry.userData.cached = false; e.geometry.dispose(); e.material?.dispose(); });
  }
}
/** 零件插槽：有快取就重用，沒有就生成並存起來 */
function cachedSlot(key, make) {
  const hit = cacheGet(key);
  if (hit) return instantiate(hit);
  const root = mergeByMaterial(make());
  const entries = snapshot(root);
  if (entries) cachePut(key, entries);
  return root;
}
/** 讓出主執行緒：長時間的生成拆成多個短任務，畫面不會卡住 */
const yieldMain = () => new Promise((r) => (globalThis.scheduler?.yield ? globalThis.scheduler.yield().then(r) : setTimeout(r, 0)));
export const geometryCacheSize = () => GEO_CACHE.size;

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
  if (!built) {
    const model = await hasFrameModel(bike, size);
    const fkey = `${model ? 'glb' : 'frame'}|${bike.id}|${size.label}`;
    const hit = cacheGet(fkey);
    if (hit && FRAME_AO.has(fkey)) { mats.frame.aoMap = FRAME_AO.get(fkey); mats.frame.aoMapIntensity = 0.6; }
    if (!hit && model) {
      try {
        built = await loadFrameModel(bike, size, mats);
        if (built.ao) FRAME_AO.set(fkey, built.ao);
        const entries = snapshot(built.frame, (m) => (m === mats.frame ? 'frame' : m === mats.accent ? 'accent' : null));
        if (entries) cachePut(fkey, entries);
      } catch (e) {
        console.warn(`[BikeLab] 車架模型載入失敗（${bike.id} ${size.label}），改用程式生成：`, e.message);
        built = null;
      }
    }
    if (built) { /* 已由模型建好 */ } else if (hit) {
      const frame = instantiate(hit, { frame: mats.frame, accent: mats.accent }, (e) => e.role === 'frame');
      frame.name = 'frame';
      mats.paintMeshes = frame.children.filter((m) => m.material === mats.frame);
      built = { frame, points: computePoints(size) };
    } else {
      built = buildProceduralFrame(bike, size, mats);
      const entries = snapshot(built.frame, (m) => (m === mats.frame ? 'frame' : m === mats.accent ? 'accent' : null));
      if (entries) cachePut(fkey, entries);
    }
    await yieldMain();
  }
  applyLook(mats, look); // 車架建好後再套（漸層需要頂點）

  // group（世界）→ bikeG（隨胎高上下）→ frame / partsRoot（卡鞋也在 partsRoot：扣在踏板上）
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
  const focus = { value: 0 };
  let shoesOn = false;   // 卡鞋開關（mount 時就要用到，所以放在前面）

  // 每類零件：拆下方向（partsRoot 座標）與裝上後鎖螺絲的位置（null = 不需要扳手）
  const crankEnd = V(CRANK_LEN * Math.cos(CRANK_PHI), CRANK_LEN * Math.sin(CRANK_PHI), 0.1);
  const SWAP_DIR = {
    wheels: [V(0, 0, 0.42), () => p.front.clone().add(V(0, 0, 0.07))],
    tires: [V(0, 0.05, 0.36), null],                // 換胎用打氣筒，不用扳手
    groupset: [V(0, -0.04, 0.3), () => V(0, 0, 0.06)],
    cockpit: [V(0.12, 0.14, 0), () => p.htTop.clone().addScaledVector(p.steer, -0.05).add(V(0.02, 0, 0))],
    saddle: [p.seatDir.clone().multiplyScalar(0.2), () => p.postTop.clone().add(V(0, -0.02, 0.025))],
    pedals: [V(0, 0, 0.22), () => crankEnd],
    seatpost: [p.seatDir.clone().multiplyScalar(0.16), () => p.seatJ.clone().addScaledVector(p.seatDir, 0.01).add(V(-0.02, 0, 0.02))],
    shifters: [V(0.08, 0.1, 0), null],
    bottles: [V(0, 0, 0.3), null],
    lights: [V(0, 0.08, 0.2), null],
    computer: [V(0.06, 0.12, 0), null],             // 1/4 轉卡座，不用工具
    shoes: [V(0, 0.12, 0), null],
  };

  const slots = {}, visuals = {};
  p.mods = visuals;      // 零件 builder 透過 p.mods 讀取改裝選項（曲柄長度、大盤、功率計、導輪、座管、把寬…）
  p.look = look;
  // 改裝分類 → 需要跟著重建的零件插槽
  const REBUILD = { crank: ['groupset', 'pedals'], chainring: ['groupset'], powermeter: ['groupset'], pulley: ['groupset'], rotor: ['groupset'], seatpost: ['saddle'], cockpit: [], barwidth: ['cockpit'], stem: ['cockpit'], riser: ['cockpit'], bartape: ['cockpit'], tapethick: ['cockpit'] };
  const parts = {}; // category → 目前的零件物件（重建時用）
  // 快取 key：車款＋尺寸＋插槽＋所有會影響該插槽外觀的零件
  const SLOT_DEPS = {
    groupset: ['groupset', 'crank', 'chainring', 'powermeter', 'pulley', 'rotor'], pedals: ['pedals', 'crank'],
    cockpit: ['cockpit', 'barwidth', 'stem', 'riser', 'bartape', 'tapethick'], saddle: ['saddle', 'seatpost'],
    shifters: ['groupset', 'cockpit', 'barwidth', 'stem', 'riser'], computer: ['computer', 'cockpit', 'barwidth', 'stem', 'riser'],
    tires: ['tires'], shoes: ['pedals', 'crank'],
  };
  const slotKey = (name) => {
    const ids = (SLOT_DEPS[name] ?? [name]).map((c) => (c === 'tires' ? `${parts.tires?.id}-${visuals.tires?.width}` : parts[c]?.id)).join(',');
    const tape = name === 'cockpit' && visuals.bartape?.color === 'frame' ? `|${p.look?.color?.primary}${p.look?.finish?.id}` : '';
    return `${bike.id}|${size.label}|${name}|${ids}${tape}`;
  };
  const slotBuild = (name, make) => cachedSlot(slotKey(name), make);
  let swapChain = Promise.resolve(), batch = null;
  /** 一次換裝：同一批零件（例如套件＋連動的煞變把）同時拆、同時裝，最後才出現工具 */
  async function runSwap(items, tool) {
    const dirOf = (n) => (SWAP_DIR[n] ?? [V(0, 0.1, 0)])[0];
    await Promise.all(items.filter((x) => x.old).map(({ name, old }) => tween(SWAP.out, (k) => {
      const e = ease(k); old.position.copy(dirOf(name)).multiplyScalar(e); setOpacity(old, 1 - e);
    })));
    items.forEach(({ old }) => { if (old) { disposeTree(old); old.removeFromParent(); } });
    items.forEach(({ wrap }) => { wrap.visible = true; });
    await Promise.all(items.map(({ name, wrap }) => tween(SWAP.in, (k) => {
      const e = ease(k); wrap.position.copy(dirOf(name)).multiplyScalar(1 - e); setOpacity(wrap, Math.min(1, e * 1.4));
    })));
    items.forEach(({ wrap }) => { wrap.position.set(0, 0, 0); setOpacity(wrap, 1); });
    if (tool === 'pump') await pumpUp();
    else if (tool) await screwIn(tool);
  }
  /** 裝上後才鎖螺絲：六角扳手在固定點轉 2 圈 */
  async function screwIn(at) {
    const key = hexKey();
    key.position.copy(at);
    partsRoot.add(key);
    await tween(SWAP.screw, (k) => { key.rotation.y = k * Math.PI * 4; key.position.y = at.y + 0.01 * (1 - k); key.scale.setScalar(k < 0.15 ? k / 0.15 : k > 0.85 ? (1 - k) / 0.15 : 1); });
    disposeTree(key); key.removeFromParent();
  }
  /** 換輪胎：前輪旁出現打氣筒，握把上下打氣 3 次 */
  async function pumpUp() {
    const groundY = -(bikeG.position.y + offset.y);
    const R = BEAD_R - 0.03, a = -Math.PI / 2 + 0.5;                         // 氣嘴：輪框內側、前輪偏前下方
    const valve = p.front.clone().add(V(R * Math.cos(a), R * Math.sin(a), 0.03));
    const pump = floorPump(V(p.front.x + 0.36, groundY, 0.2), valve);
    partsRoot.add(pump.g);
    setOpacity(pump.g, 0);
    await tween(250, (k) => setOpacity(pump.g, k));
    await tween(SWAP.screw * 1.8, (k) => { pump.handle.position.y = pump.top - 0.14 * Math.abs(Math.sin(k * Math.PI * 3)); });
    await tween(250, (k) => setOpacity(pump.g, 1 - k));
    disposeTree(pump.g); pump.g.removeFromParent();
  }
  function mount(name, slot, animate) {
    const parent = partsRoot;
    const old = slots[name];
    const wrap = new THREE.Group();
    wrap.name = name;
    wrap.add(slot);
    if (name === 'shoes') slot.visible = shoesOn;           // 卡鞋預設隱藏，由開關控制
    wrap.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    parent.add(wrap);
    slots[name] = wrap;
    if (animate && !reducedMotion && batch) { wrap.visible = false; batch.push({ name, wrap, old }); }
    else if (old) { disposeTree(old); old.removeFromParent(); }
  }
  /** 只替換該分類的 mesh；煞變把同時依賴套件與把手 → 兩者任一改變就重建（同一批動畫）；卡鞋跟著卡踏系統 */
  function setPart(category, part, animate = false, init = false) {
    const builder = PART_BUILDERS[category];
    if (!part) return;
    if (fromModel) built.modelSlots[category === 'tires' ? 'wheels' : category]?.forEach((m) => { m.visible = false; });
    visuals[category] = part.visual;
    parts[category] = part;
    batch = animate ? [] : null;
    if (category === 'tires') bikeG.position.y = tireOuterR(part.visual.width) - WHEEL_R; // 胎高改變 → 整車貼地
    if (category === 'pedals' && init) mount('shoes', slotBuild('shoes', () => buildShoes(p, part.visual)), false);
    if (builder) mount(category, slotBuild(category, () => builder(p, part.visual, bike)), animate);
    if (init) { requestRender(true); return; }              // 初次建置：附屬插槽最後一次建好
    if ((category === 'groupset' || category === 'cockpit') && visuals.groupset && visuals.cockpit) {
      mount('shifters', slotBuild('shifters', () => buildShifters(p, visuals.groupset, visuals.cockpit)), animate);
    }
    // 車燈：前燈在把手、尾燈在座管 → 換車燈、把手、座管都要重建
    if (['lights', 'cockpit', 'seatpost', 'barwidth', 'stem', 'riser'].includes(category) && visuals.lights && visuals.cockpit) {
      mount('lights', mergeByMaterial(buildLights(p, visuals.lights, visuals.cockpit, bike)), animate);
      applyLights();
    }
    // 車表裝在把手上：換車表或換把手都要重建
    if ((category === 'computer' || category === 'cockpit') && visuals.computer && visuals.cockpit) {
      mount('computer', slotBuild('computer', () => buildComputer(p, visuals.computer, visuals.cockpit)), animate);
    }
    if (category === 'pedals') mount('shoes', slotBuild('shoes', () => buildShoes(p, part.visual)), animate);
    // 改裝選項：重建受影響的插槽（例如換曲柄長度 → 曲柄組與卡踏）
    for (const dep of REBUILD[category] ?? []) {
      if (!parts[dep] || !PART_BUILDERS[dep]) continue;
      mount(dep, slotBuild(dep, () => PART_BUILDERS[dep](p, parts[dep].visual, bike)), animate);
      if (dep === 'cockpit' && visuals.groupset) mount('shifters', slotBuild('shifters', () => buildShifters(p, visuals.groupset, visuals.cockpit)), animate);
      if (dep === 'pedals' && parts.pedals) mount('shoes', slotBuild('shoes', () => buildShoes(p, visuals.pedals)), animate);
      if (dep === 'cockpit' && visuals.computer) mount('computer', slotBuild('computer', () => buildComputer(p, visuals.computer, visuals.cockpit)), animate);
    }
    if (batch?.length) {
      const items = batch;
      const tool = category === 'tires' ? 'pump' : SWAP_DIR[category]?.[1]?.() ?? null;
      swapChain = swapChain.then(() => runSwap(items, tool)); // 不同次的換裝依序播放
    }
    batch = null;
    applyFocus();
    requestRender(true);
  }

  // ---- 車燈開關：前燈暖白、尾燈紅，發光材質＋光暈＋點光源 ----
  let lightsOn = false;
  function applyLights() {
    group.traverse((o) => {
      if (!o.userData.lamp) return;
      if (o.isPointLight) o.intensity = lightsOn ? (o.color.r > o.color.g * 2 ? 0.25 : 0.6) : 0;
      else if (o.isSprite) o.visible = lightsOn;
      else if (o.material) o.material.emissiveIntensity = lightsOn ? 6 : 0;
    });
  }
  // ---- 聚焦與點選 ----
  let focusCat = null;
  const slotOf = (o) => { while (o && o.parent !== partsRoot && o !== built.frame) o = o.parent; return o; };
  const CAT_OF_SLOT = { shifters: 'groupset', shoes: 'pedals' };
  const catOf = (slot) => (!slot ? null : slot === built.frame ? 'frame' : CAT_OF_SLOT[slot.name] ?? slot.name);
  function applyFocus() {
    group.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) { enableDim(m, focus); m.userData.dim.value = focusCat && catOf(slotOf(o)) !== focusCat ? 1 : 0; }
    });
  }
  // 初次建置：先記下所有零件（改裝選項會影響其他插槽），再每個插槽只建一次，中間讓出主執行緒
  for (const [cat, part] of Object.entries(build)) { if (part) { visuals[cat] = part.visual; parts[cat] = part; } }
  for (const [cat, part] of Object.entries(build)) {
    if (!part || (!PART_BUILDERS[cat] && cat !== 'tires')) { if (part) setPart(cat, part, false, true); continue; }
    setPart(cat, part, false, true);
    await yieldMain();
  }
  if (visuals.groupset && visuals.cockpit) mount('shifters', slotBuild('shifters', () => buildShifters(p, visuals.groupset, visuals.cockpit)), false);
  if (visuals.computer && visuals.cockpit) mount('computer', slotBuild('computer', () => buildComputer(p, visuals.computer, visuals.cockpit)), false);
  if (visuals.lights && visuals.cockpit) { mount('lights', mergeByMaterial(buildLights(p, visuals.lights, visuals.cockpit, bike)), false); applyLights(); }
  applyFocus();

  return {
    group,
    points: p,
    fromModel,
    slots,
    focus,
    setPart,
    setFocus(cat) { focusCat = cat; applyFocus(); requestRender(); },
    setLights(on) { lightsOn = !!on; applyLights(); requestRender(); },
    /** 卡鞋開關：開啟時顯示扣在踏板上的一雙卡鞋 */
    setShoes(on) { shoesOn = !!on; const s = slots.shoes?.children[0]; if (s) s.visible = shoesOn; requestRender(true); },
    /** 射線點到哪一類零件（wheels / tires / groupset / cockpit / saddle / pedals / frame），沒點到回傳 null */
    pick(raycaster) {
      for (const hit of raycaster.intersectObject(group, true)) { if (!hit.object.visible) continue; const c = catOf(slotOf(hit.object)); if (c) return c; }
      return null;
    },
    setLook(l) {
      applyLook(mats, l);
      requestRender();
      p.look = l;
      if (visuals.bartape?.color === 'frame' && parts.cockpit) setPart('cockpit', parts.cockpit, false); // 把帶跟車架同色
    },
    dispose() { disposeTree(group); group.removeFromParent(); requestRender(true); },
  };
}
