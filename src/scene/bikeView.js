// 一個 3D 檢視器：綁定一個 store（設定頁一個、比較頁左右各一個）
// 換車款/尺寸 → 整台重建；換塗裝/配色 → 只改材質；換零件 → 只換該插槽（含拆裝動畫）
import * as THREE from 'three';
import { setupScene, reducedMotion } from './setupScene.js';
import { setMaxAnisotropy } from './textures.js';
import { buildBike } from './buildBike.js';
import { DATA, bikeById, partById } from '../state.js';

/**
 * @param container 3D 容器
 * @param store     createStore() 的實例
 * @param opts.onPick(cat) 點到零件（cat）或空白處（null）；cat === 'frame' 表示點到車架
 */
export function createBikeView(container, store, opts = {}) {
  const view = setupScene(container, opts.scene);
  const { scene, renderer, camera } = view;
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

  let current = null, token = 0, focused = null, focusAnim = 0;
  async function rebuild(s) {
    const my = ++token;
    const start = { build: s.build, tireWidth: s.tireWidth }; // build 物件每次整個替換，保留參考即為快照
    const built = await buildBike(bikeById(s.bikeId), s.sizeLabel, lookOf(s), resolveBuild(s));
    if (my !== token) { built.dispose(); return; }             // 被更新的請求取代
    current?.dispose();
    current = built;
    const now = store.get();                                   // 建置期間若有變更，補套最新狀態
    built.setLook(lookOf(now));
    syncParts(now, start, false);
    scene.add(built.group);
    if (focused) { built.setFocus(focused); built.focus.value = 1; }
    built.setLights(now.lightsOn);
    opts.onBuilt?.(built);
  }
  function syncParts(s, prev, animate = true) {
    for (const [c, id] of Object.entries(s.build)) {
      if (id !== prev.build[c] || (c === 'tires' && s.tireWidth !== prev.tireWidth)) current.setPart(c, partFor(c, id, s), animate);
    }
  }
  store.subscribe((s, prev) => { if (s.lightsOn !== prev.lightsOn) current?.setLights(s.lightsOn); });
  store.subscribe((s, prev) => {
    if (!s.bikeId) return;
    if (s.bikeId !== prev.bikeId || s.sizeLabel !== prev.sizeLabel) rebuild(s);
    else if (current) {
      if (s.finishId !== prev.finishId || s.colorIndex !== prev.colorIndex) current.setLook(lookOf(s));
      syncParts(s, prev);
    }
  });
  if (store.get().bikeId) rebuild(store.get());

  // ---- 聚焦：被選零件保持原色，其他降低彩度（0.28 秒補間）----
  function setFocus(cat) {
    focused = cat;
    current?.setFocus(cat);
    cancelAnimationFrame(focusAnim);
    if (!current) return;
    const u = current.focus, from = u.value, to = cat ? 1 : 0, t0 = performance.now();
    const step = (now) => {
      const k = reducedMotion ? 1 : Math.min(1, (now - t0) / 280);
      u.value = from + (to - from) * k;
      if (k < 1) focusAnim = requestAnimationFrame(step);
    };
    focusAnim = requestAnimationFrame(step);
  }

  // ---- 點選：短按（< 5px、< 450ms）才算點擊，拖曳旋轉/平移不算 ----
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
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
    if (!moved) opts.onPick?.(pickAt(e));
  });
  let hoverT = 0;
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.buttons || performance.now() - hoverT < 120) return;
    hoverT = performance.now();
    renderer.domElement.style.cursor = pickAt(e) ? 'pointer' : '';
  });

  return {
    ...view,
    setFocus,
    get focused() { return focused; },
    get current() { return current; },
    /** 開發用：在畫面座標模擬一次點擊 */
    clickAt(x, y) {
      const o = { clientX: x, clientY: y, button: 0, bubbles: true };
      renderer.domElement.dispatchEvent(new PointerEvent('pointerdown', o));
      renderer.domElement.dispatchEvent(new PointerEvent('pointerup', o));
    },
  };
}
