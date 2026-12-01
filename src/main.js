import { reducedMotion } from './scene/setupScene.js';
import { DATA, getState, setState, subscribe, bikeById, partById, widthBlockReason, encodeHash, decodeHash } from './state.js';
import { setupScene } from './scene/setupScene.js';
import { setMaxAnisotropy } from './scene/textures.js';
import { buildBike, FOCUS } from './scene/buildBike.js';
import { initBikePicker, initViewerMeta } from './ui/bikePicker.js';
import { initSizePicker } from './ui/sizePicker.js';
import { initPartsPanel, focusCategory } from './ui/partsPanel.js';
import * as THREE from 'three';
import { initSummary } from './ui/summary.js';

const viewer = document.getElementById('viewer');
const { scene, renderer, controls, camera, resetView } = setupScene(viewer);
setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

const lookOf = (s) => {
  const bike = bikeById(s.bikeId);
  return { finish: DATA.finishes.find((f) => f.id === s.finishId) ?? DATA.finishes[0], color: bike.colors[s.colorIndex] ?? bike.colors[0] };
};
/** 給 3D 用的零件：輪胎把目前寬度併進 visual */
const partFor = (cat, id, s) => {
  const part = partById(id);
  return cat === 'tires' && part ? { ...part, visual: { ...part.visual, width: s.tireWidth } } : part;
};
const resolveBuild = (s) => Object.fromEntries(Object.entries(s.build).map(([c, id]) => [c, partFor(c, id, s)]));

// ---- 3D：換車款/尺寸 → 整台重建；換塗裝/配色 → 只改材質；換零件 → 只換該插槽 ----
let current = null, token = 0;
async function rebuild(s) {
  const my = ++token;
  const start = { build: s.build, tireWidth: s.tireWidth }; // build 物件每次整個替換，保留參考即為快照
  const built = await buildBike(bikeById(s.bikeId), s.sizeLabel, lookOf(s), resolveBuild(s));
  if (my !== token) { built.dispose(); return; }             // 被更新的請求取代
  current?.dispose();
  current = built;
  const now = getState();                                    // 建置期間若有變更，補套最新狀態
  built.setLook(lookOf(now));
  syncParts(now, start, false);
  scene.add(built.group);
  if (focused) built.setFocus(focused);
  document.body.toggleAttribute('data-model-approx', built.fromModel && now.sizeLabel !== bikeById(now.bikeId).defaultSize);
}
function syncParts(s, prev, animate = true) {
  for (const [c, id] of Object.entries(s.build)) {
    if (id !== prev.build[c] || (c === 'tires' && s.tireWidth !== prev.tireWidth)) current.setPart(c, partFor(c, id, s), animate);
  }
}

subscribe((s, prev) => {
  if (s.bikeId !== prev.bikeId || s.sizeLabel !== prev.sizeLabel) rebuild(s);
  else if (current) {
    if (s.finishId !== prev.finishId || s.colorIndex !== prev.colorIndex) current.setLook(lookOf(s));
    syncParts(s, prev);
  }
});

// ---- UI ----
const pickBike = (id) => {
  const b = bikeById(id);
  const s = getState();
  let tireWidth = b.defaultTireWidth ?? s.tireWidth;
  while (widthBlockReason(b, tireWidth) && tireWidth > 25) tireWidth -= tireWidth === 30 ? 2 : 3;
  setState({ bikeId: id, sizeLabel: b.defaultSize, colorIndex: 0, build: { ...b.defaultBuild }, tireWidth });
};
initBikePicker(document.getElementById('bike-picker'), DATA.bikes, pickBike);
initViewerMeta(document.getElementById('viewer-meta'), DATA);
initSizePicker(document.getElementById('size-picker'));
initPartsPanel(document.getElementById('parts-panel'));
initSummary(document.getElementById('summary'));

// 開發用：?bike=<id>&finish=<id>&parts=<id,id>&color=<n>&cam=x,y,z[,tx,ty]&still（截圖/除錯）
const q = new URLSearchParams(location.search);
if (q.has('still')) controls.autoRotate = false;
if (q.get('cam')) { const [x, y, z, tx = 0, ty = 0.46, tz = 0] = q.get('cam').split(',').map(Number); controls.object.position.set(x, y, z); controls.target.set(tx, ty, tz); }
const fromHash = decodeHash(location.hash);
if (fromHash) setState(fromHash);
else pickBike(bikeById(q.get('bike')) ? q.get('bike') : DATA.bikes[0].id);
if (q.get('finish')) setState({ finishId: q.get('finish') });
if (q.get('color')) setState({ colorIndex: +q.get('color'), finishId: 'paint' });
if (q.get('click')) setTimeout(() => q.get('click').split(',').forEach((sel) => document.querySelector(sel)?.click()), 1200);
if (q.get('parts')) { const b = { ...getState().build }; q.get('parts').split(',').forEach((id) => { const pt = partById(id); if (pt) b[pt.category] = id; }); setState({ build: b }); }

// ---- 網址分享：狀態 → hash（replaceState 不產生歷史紀錄）；手動貼上連結 → 套用 ----
subscribe((s) => { const h = encodeHash(s); if (h && h !== location.hash) history.replaceState(null, '', h); });
addEventListener('hashchange', () => { const p = decodeHash(location.hash); if (p) setState(p); });
document.querySelector('.share-btn')?.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try { await navigator.clipboard.writeText(location.href); btn.textContent = '已複製連結'; }
  catch { prompt('複製這個連結分享組合：', location.href); }
  setTimeout(() => { btn.textContent = '分享組合'; }, 1600);
});

// ---- 手機版抽屜：點把手或上下拖曳開合 ----
const drawer = document.getElementById('drawer');
const handle = drawer.querySelector('.drawer-handle');
let y0 = null, dragged = false;
handle.addEventListener('click', () => { if (!dragged) drawer.classList.toggle('open'); dragged = false; });
handle.addEventListener('pointerdown', (e) => { y0 = e.clientY; dragged = false; });
addEventListener('pointerup', (e) => {
  if (y0 === null) return;
  const dy = e.clientY - y0; y0 = null;
  if (Math.abs(dy) > 30) { dragged = true; drawer.classList.toggle('open', dy < 0); }
});

// ---- 開發用效能檢查：?perf → 依序切換所有車款與零件，記錄 draw call 與 GPU 記憶體（geometry / texture 數）----
if (import.meta.env.DEV && q.has('perf')) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const snap = (label) => { const i = renderer.info; console.log(`PERF ${label} calls=${i.render.calls} tris=${i.render.triangles} geo=${i.memory.geometries} tex=${i.memory.textures}`); };
  (async () => {
    await wait(1500); snap('start');
    for (let round = 0; round < 3; round++) {
      for (const b of DATA.bikes) { pickBike(b.id); await wait(700); }
      for (const part of DATA.parts) { setState({ build: { ...getState().build, [part.category]: part.id } }); await wait(120); }
      for (const w of [25, 28]) { setState({ tireWidth: w }); await wait(150); }
      snap(`round${round}`);
    }
    for (const b of DATA.bikes) { pickBike(b.id); await wait(700); snap(b.id); }
  })();
}

// ---- 點擊 3D 零件 → 右側打開對應欄位，其他部分降低彩度 ----
const CAT_NAMES = Object.fromEntries(DATA.categories.map((c) => [c.id, c.name]));
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const chip = document.querySelector('.focus-chip');
let focused = null, focusAnim = 0;
function tweenFocus(to) {
  cancelAnimationFrame(focusAnim);
  const from = FOCUS.value, t0 = performance.now();
  const step = (now) => {
    const k = reducedMotion ? 1 : Math.min(1, (now - t0) / 280);
    FOCUS.value = from + (to - from) * k;
    if (k < 1) focusAnim = requestAnimationFrame(step);
  };
  focusAnim = requestAnimationFrame(step);
}
function setFocus(cat) {
  focused = cat;
  current?.setFocus(cat);
  tweenFocus(cat ? 1 : 0);
  chip.hidden = !cat;
  if (cat) {
    chip.textContent = `聚焦：${CAT_NAMES[cat]}　×`;
    document.body.classList.remove('r-collapsed');
    drawer.classList.add('open');
    focusCategory(cat);
  }
}
chip.addEventListener('click', () => setFocus(null));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && focused) setFocus(null); });
document.querySelector('.view-reset').addEventListener('click', resetView);

const pickAt = (e) => {
  if (!current) return null;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return current.pick(raycaster);
};
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), b: e.button }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!down || down.b !== 0) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 || performance.now() - down.t > 450;
  down = null;
  if (moved) return; // 拖曳旋轉 / 平移，不當作點擊
  const cat = pickAt(e);
  setFocus(cat && cat !== 'frame' && CAT_NAMES[cat] && cat !== focused ? cat : null);
});
// 滑過可換零件時顯示手指游標（節流，避免每次移動都做射線偵測）
let hoverT = 0;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (e.buttons || performance.now() - hoverT < 120) return;
  hoverT = performance.now();
  const cat = pickAt(e);
  renderer.domElement.style.cursor = cat && cat !== 'frame' ? 'pointer' : '';
});

// ---- 左右欄整欄收合（記住偏好）----
const COLLAPSE_KEY = 'bikelab-collapsed';
let collapsed = {};
try { collapsed = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}'); } catch {}
const applyCollapse = () => {
  document.body.classList.toggle('l-collapsed', !!collapsed.left);
  document.body.classList.toggle('r-collapsed', !!collapsed.right);
  document.querySelectorAll('.col-collapse').forEach((b) => {
    const c = !!collapsed[b.dataset.side];
    b.setAttribute('aria-expanded', String(!c));
    b.setAttribute('aria-label', `${c ? '展開' : '收合'}${b.dataset.side === 'left' ? '左' : '右'}欄`);
  });
};
document.querySelectorAll('.col-collapse').forEach((b) => b.addEventListener('click', () => {
  collapsed[b.dataset.side] = !collapsed[b.dataset.side];
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed)); } catch {}
  applyCollapse();
}));
applyCollapse();

// 開發用：?pickat=x,y → 在畫面座標模擬一次點擊（測試點選零件）
if (import.meta.env.DEV && q.get('pickat')) setTimeout(() => {
  const [x, y] = q.get('pickat').split(',').map(Number);
  const opt = { clientX: x, clientY: y, button: 0, bubbles: true };
  renderer.domElement.dispatchEvent(new PointerEvent('pointerdown', opt));
  renderer.domElement.dispatchEvent(new PointerEvent('pointerup', opt));
}, 1500);
