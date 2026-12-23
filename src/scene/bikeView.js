// 一個 3D 檢視器：綁定一個 store（設定頁一個、比較頁左右各一個）
// 換車款/尺寸 → 整台重建；換塗裝/配色 → 只改材質；換零件 → 只換該插槽（含拆裝動畫）
import * as THREE from 'three';
import { setupScene, reducedMotion, requestRender } from './setupScene.js';
import { t } from '../i18n.js';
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
  // 換車時的載入提示（舊車留在畫面上，新車在背景分段生成，好了再交叉淡入淡出）
  const loading = document.createElement('div');
  loading.className = 'view-loading';
  loading.setAttribute('role', 'status');
  loading.textContent = t('載入中…');
  loading.hidden = true;
  container.append(loading);
  const canvas = renderer.domElement;
  canvas.style.transition = reducedMotion ? 'none' : 'opacity .22s ease';
  const timing = { build: 0, firstRender: 0 };
  async function rebuild(s) {
    const my = ++token;
    const start = { build: s.build, tireWidth: s.tireWidth }; // build 物件每次整個替換，保留參考即為快照
    const t0 = performance.now();
    // 舊車淡出（用整張畫布的透明度，不改材質，避免重新編譯 shader）；很快就好的話不閃提示
    const showTimer = setTimeout(() => { if (my === token) { loading.hidden = false; if (current) canvas.style.opacity = '0.35'; } }, 120);
    const built = await buildBike(bikeById(s.bikeId), s.sizeLabel, lookOf(s), resolveBuild(s));
    if (my !== token) { clearTimeout(showTimer); built.dispose(); return; }             // 被更新的請求取代
    const now = store.get();                                   // 建置期間若有變更，補套最新狀態
    const prev = current;
    current = built;
    built.setLook(lookOf(now));
    syncParts(now, start, false);
    if (focused) { built.setFocus(focused); built.focus.value = 1; }
    built.setLights(now.lightsOn);
    built.setShoes(now.shoesOn);
    // 先在背景編譯新車的 shader（支援 KHR_parallel_shader_compile 的瀏覽器不會卡住主執行緒）
    try { await renderer.compileAsync(built.group, camera, scene); }
    catch (e) { console.warn('[BikeLab] compileAsync 失敗，改為算圖時同步編譯', e); }
    if (my !== token) return;
    timing.build = performance.now() - t0;
    clearTimeout(showTimer);
    if (prev) prev.group.visible = false;
    scene.add(built.group);
    const r0 = performance.now();
    renderer.render(scene, camera);                            // 先算一張車子本身（陰影下一幀再補，拆成兩個較短的任務）
    timing.firstRender = performance.now() - r0;
    prev?.dispose();                                           // 新車算過之後才釋放舊車：共用的 shader 程式不會被釋放又重編
    loading.hidden = true;
    canvas.style.opacity = '1';                                // 新車淡入
    requestAnimationFrame(() => view.wake(true));             // 下一幀更新陰影
    opts.onBuilt?.(built);
  }
  function syncParts(s, prev, animate = true) {
    for (const [c, id] of Object.entries(s.build)) {
      if (id !== prev.build[c] || (c === 'tires' && s.tireWidth !== prev.tireWidth)) current.setPart(c, partFor(c, id, s), animate);
    }
  }
  store.subscribe((s, prev) => { if (s.lightsOn !== prev.lightsOn) current?.setLights(s.lightsOn); if (s.shoesOn !== prev.shoesOn) current?.setShoes(s.shoesOn); });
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
      view.wake();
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
    get running() { return view.running; },
    get frames() { return view.frames; },
    timing,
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
