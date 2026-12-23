import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

/* HDRI 環境光（Poly Haven「Studio Small 09」，CC0，public/env/）：先用程式生成的攝影棚立即顯示，HDR 下載完再換上；
 * 載入失敗就維持程式生成的攝影棚（console.warn 說明原因）。多個檢視器（比較頁）共用同一份下載。 */
const HDRI_URL = `${import.meta.env.BASE_URL}env/studio_small_09_1k.hdr`;
let hdrPromise = null;
const loadHdr = () => (hdrPromise ??= new HDRLoader().loadAsync(HDRI_URL).then((tex) => { tex.mapping = THREE.EquirectangularReflectionMapping; return tex; }));

/**
 * 自製攝影棚環境（取代 RoomEnvironment 的細長燈管倒影）：
 * 深灰背景球＋暖灰地面反光＋大面積柔邊燈箱 → 亮面車漆上是一片柔和亮帶，而不是兩條白線。
 */
function softboxTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grd.addColorStop(0, '#fff'); grd.addColorStop(0.45, '#d8d8d8'); grd.addColorStop(1, '#000');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function createStudioEnv() {
  const env = new THREE.Scene();
  const sky = new THREE.SphereGeometry(20, 48, 24);
  const col = [], top = new THREE.Color('#4a4a4c'), mid = new THREE.Color('#202022'), floor = new THREE.Color('#77736d');
  for (let i = 0; i < sky.attributes.position.count; i++) {
    const y = sky.attributes.position.getY(i) / 20;
    const c = y >= 0 ? mid.clone().lerp(top, Math.pow(y, 0.7)) : mid.clone().lerp(floor, Math.min(1, -y * 2.5));
    col.push(c.r, c.g, c.b);
  }
  sky.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  env.add(new THREE.Mesh(sky, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const tex = softboxTexture();
  const box = (w, h, pos, intensity) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(intensity, intensity, intensity), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    m.position.set(...pos); m.lookAt(0, 0, 0); env.add(m);
  };
  box(14, 9, [0, 9, 1], 2.6);     // 頂燈：大面積柔光
  box(9, 7, [6, 3.5, 7], 1.8);    // 前側主燈
  box(5, 10, [-8, 3, -4], 1.6);   // 後側輪廓燈
  box(8, 4, [-2, 1.2, 9], 0.7);   // 低位補光
  return { env, dispose: () => { env.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); tex.dispose(); } };
}

export const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMobile = window.matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 820;

/* ---------- 按需算圖（render on demand） ----------
 * 每個檢視器平常不跑迴圈；有變動（拖曳、自動旋轉、動畫、換零件、縮放視窗）時 wake()，閒置 1 秒後停止。
 * 其他模組只要呼叫 requestRender()：所有檢視器都會被喚醒；shadows=true 時陰影貼圖也重算（相機移動不需要）。 */
const views = new Set();
export function requestRender(shadows = false) { views.forEach((v) => v.wake(shadows)); }

/**
 * 座標系：x = 車長方向（+x 朝車頭），y = 上，z = 側向。單位：公尺。地面 y = 0。
 */
export function setupScene(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile ? 1.5 : 2)); // 手機最多 1.5
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // r18x 起 PCF 即柔和陰影（搭配 shadow.radius）
  renderer.shadowMap.autoUpdate = false;        // 陰影只在場景改變時重算（見 wake(shadows)）
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();

  // 環境光照（反射用）
  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = createStudioEnv();
  scene.environment = pmrem.fromScene(studio.env, 0.02).texture;
  studio.dispose();
  scene.environmentIntensity = 1.0;
  loadHdr().then((hdr) => {
    const old = scene.environment;
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.environmentRotation.set(0, Math.PI * 0.35, 0);     // 大面柔光箱落在車身側面，亮面車漆有一整片反光
    scene.environmentIntensity = 0.95;
    old.dispose();
    pmrem.dispose();
    requestRender(true);
  }).catch((e) => {
    console.warn('[BikeLab] HDRI 載入失敗，改用程式生成的攝影棚環境：', e?.message ?? e);
    pmrem.dispose();
  });

  const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
  camera.position.set(0.55, 1.0, 3.1);

  // 主光（投影）＋ 補光
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(1.5, 4, 2);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 6;
  key.shadow.bias = -0.0005;
  Object.assign(key.shadow.camera, { left: -1.5, right: 1.5, top: 1.5, bottom: -1.5, near: 0.5, far: 10 });
  scene.add(key);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xd8d4cc, 0.7));
  const rim = new THREE.DirectionalLight(0xffffff, 0.8); // 輪廓光：勾出管件邊緣
  rim.position.set(-2, 1.5, -2.5);
  scene.add(rim);

  // 接觸陰影地面：只顯示陰影的透明平面
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 8),
    new THREE.ShadowMaterial({ opacity: 0.22 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.46, 0);
  controls.enableDamping = true;
  controls.enablePan = true;
  controls.screenSpacePanning = true;   // 平移方向跟著畫面（水平 / 垂直）
  controls.zoomToCursor = true;         // 滾輪朝游標位置縮放，不只對中心
  controls.panSpeed = 0.9;
  // 平移限制：目標點不離開車身範圍，避免把車拖出畫面
  const bounds = new THREE.Box3(new THREE.Vector3(-1.0, 0.05, -0.45), new THREE.Vector3(1.0, 1.15, 0.45));
  controls.addEventListener('change', () => { controls.target.clamp(bounds.min, bounds.max); });
  controls.minDistance = 0.45; // 可貼近看碳纖維編織
  controls.maxDistance = 6;
  controls.maxPolarAngle = Math.PI / 2 - 0.05; // 不鑽到地面下
  controls.autoRotate = !reducedMotion;
  controls.autoRotateSpeed = 0.6;
  controls.addEventListener('start', () => { controls.autoRotate = false; });
  // 自動旋轉只在剛開啟的 15 秒內（之後停止，閒置就不再算圖、省電）
  if (controls.autoRotate) setTimeout(() => { controls.autoRotate = false; }, 15000);
  controls.update();

  // 尺寸跟隨容器
  const resize = () => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // 直式螢幕：維持約 36° 水平視角，整台車才不會被裁切
    const hFov = 36 * Math.PI / 180;
    camera.fov = Math.max(32, (2 * Math.atan(Math.tan(hFov / 2) / camera.aspect)) * 180 / Math.PI);
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(container);
  resize();

  // ---- 按需算圖迴圈 ----
  const frameCallbacks = new Set();
  const timer = new THREE.Timer();
  let running = false, lastActive = 0, frames = 0;
  const IDLE_MS = 1000;
  function loop(t) {
    timer.update(t);
    const dt = timer.getDelta();
    frameCallbacks.forEach((fn) => fn(dt));
    if (controls.update() || controls.autoRotate) lastActive = performance.now(); // 慣性滑動、自動旋轉都算活動
    renderer.render(scene, camera);
    frames++;
    if (performance.now() - lastActive > IDLE_MS) { running = false; renderer.setAnimationLoop(null); }
  }
  const view = {
    wake(shadows = false) {
      lastActive = performance.now();
      if (shadows) renderer.shadowMap.needsUpdate = true;
      if (!running) { running = true; renderer.setAnimationLoop(loop); }
    },
  };
  views.add(view);
  controls.addEventListener('change', () => view.wake());
  controls.addEventListener('start', () => view.wake());
  new ResizeObserver(() => view.wake(true)).observe(container);
  view.wake(true);
  const home = { pos: camera.position.clone(), target: controls.target.clone() };
  const resetView = () => {
    const p0 = camera.position.clone(), t0 = controls.target.clone(), s = performance.now();
    const step = (now) => {
      const k = reducedMotion ? 1 : Math.min(1, (now - s) / 450), e = 1 - Math.pow(1 - k, 3);
      camera.position.lerpVectors(p0, home.pos, e); controls.target.lerpVectors(t0, home.target, e);
      view.wake();
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  return {
    resetView,
    ground,   // 接觸陰影地面（透明背景截圖時暫時隱藏）
    scene,
    camera,
    renderer,
    controls,
    onFrame: (fn) => { frameCallbacks.add(fn); return () => frameCallbacks.delete(fn); },
    wake: (shadows) => view.wake(shadows),
    get running() { return running; },
    get frames() { return frames; },
    dispose() { views.delete(view); renderer.setAnimationLoop(null); },
  };
}
