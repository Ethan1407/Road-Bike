import { t, translateDom } from './i18n.js';
import { initPrefs } from './ui/prefs.js';
import { initAbout } from './ui/about.js';
import { toast, shareLink } from './ui/toast.js';
import { DATA, mainStore, getState, setState, subscribe, bikeById, partById, bikePatch, encodeHash, decodeHash, decodeHashWithNotes, hashBikeId, indexById } from './state.js';
import { loadCore, loadBike } from './dataLoader.js';
import { DEFAULT_BIKE } from './config.js';
import { showFatalError, showToastError } from './ui/loadError.js';
import { restoreCustomBikes } from './customBike.js';
import { createBikeView } from './scene/bikeView.js';
import { geometryCacheSize } from './scene/buildBike.js';
import { initBikePicker, initViewerMeta } from './ui/bikePicker.js';
import { initSizePicker } from './ui/sizePicker.js';
import { initPartsPanel } from './ui/partsPanel.js';
import { initSummary } from './ui/summary.js';
import { createOverview } from './ui/overview.js';
import * as THREE from 'three';

// 啟動：先載入核心資料（public/data/），成功才初始化介面；失敗顯示錯誤與「重試」，不會白畫面
translateDom();
initAbout();
function boot() { loadCore().then(start, (e) => showFatalError(e, boot)); }
boot();

async function start() {
  restoreCustomBikes();
  const CAT_NAMES = Object.fromEntries(DATA.categories.map((c) => [c.id, c.name]));
  const chip = document.querySelector('.focus-chip');
  const drawer = document.getElementById('drawer');

  // ---- 3D：點零件 → 右側打開該分類並凸顯；點車架 → 左側打開車款清單 ----
  const view = createBikeView(document.getElementById('viewer'), mainStore, {
    onPick(cat) {
      if (cat === 'frame') { setFocus(null); openLeft(); picker.reveal(); return; }
      setFocus(cat && CAT_NAMES[cat] && cat !== view.focused ? cat : null);
    },
  });
  const { renderer, controls, resetView } = view;
  function setFocus(cat) {
    view.setFocus(cat);
    chip.hidden = !cat;
    if (!cat) return;
    chip.textContent = t('聚焦：{name}　×', { name: CAT_NAMES[cat] });
    openRight();
    drawer.classList.add('open');
    panel.focusCategory(cat);
  }
  chip.addEventListener('click', () => setFocus(null));
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && view.focused) setFocus(null); });
  document.querySelector('.view-reset').addEventListener('click', resetView);
  // 車燈開關：裝了車燈才顯示
  const lightBtn = document.querySelector('.light-toggle:not(.shoe-toggle)');
  lightBtn.addEventListener('click', () => setState({ lightsOn: !getState().lightsOn }));
  subscribe((s) => {
    const has = partById(s.build.lights)?.visual?.on;
    lightBtn.hidden = !has;
    lightBtn.textContent = s.lightsOn ? t('車燈 開') : t('車燈 關');
    lightBtn.setAttribute('aria-pressed', String(!!s.lightsOn));
    lightBtn.classList.toggle('on', !!s.lightsOn);
  });
  // 卡鞋開關：有卡踏才顯示；開啟時卡鞋扣在踏板上
  const shoeBtn = document.querySelector('.shoe-toggle');
  shoeBtn.addEventListener('click', () => setState({ shoesOn: !getState().shoesOn }));
  subscribe((s) => {
    const style = partById(s.build.pedals)?.visual?.style;
    shoeBtn.hidden = !style || style === 'none';
    shoeBtn.textContent = s.shoesOn ? t('卡鞋 開') : t('卡鞋 關');
    shoeBtn.setAttribute('aria-pressed', String(!!s.shoesOn));
    shoeBtn.classList.toggle('on', !!s.shoesOn);
  });

  // ---- UI ----
  const pickBike = async (id) => {
    try { await loadBike(id); }
    catch (e) { showToastError(t('無法載入車款：{msg}', { msg: e.message }), () => pickBike(id)); return; }
    setState(bikePatch(id, getState().tireWidth));
  };
  const picker = initBikePicker(document.getElementById('bike-picker'), pickBike);
  initViewerMeta(document.getElementById('viewer-meta'), DATA);
  initSizePicker(document.getElementById('size-picker'));
  const panel = initPartsPanel(document.getElementById('parts-panel'));
  initPrefs(document.querySelector('.nav-links'), () => setState({})); // 換貨幣 → 所有價格重新顯示
  /**
   * 3D 截圖（總覽與分享圖卡用）：離屏改成固定側面視角、2 倍解析度算一張，再還原畫面
   *   一律不畫卡鞋；transparent: true 時連地面陰影也不畫（只輸出車子，背景透明）
   */
  function capture({ scale = 2, transparent = false } = {}) {
    const { renderer, scene, camera, controls, ground } = view;
    const size = renderer.getSize(new THREE.Vector2()), pr = renderer.getPixelRatio();
    const saved = { pos: camera.position.clone(), aspect: camera.aspect, fov: camera.fov, focus: view.current?.focus.value, shoes: getState().shoesOn, ground: ground.visible };
    if (view.current) { view.current.focus.value = 0; view.current.setShoes(false); }
    if (transparent) ground.visible = false;
    renderer.shadowMap.needsUpdate = true;                                // 卡鞋拿掉了 → 陰影重算
    renderer.setPixelRatio(1);
    renderer.setSize(1600 * scale, 1000 * scale, false);
    camera.aspect = 1.6; camera.fov = 26;
    camera.position.set(0.2, 0.62, 3.05); camera.lookAt(0, 0.47, 0); camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    renderer.setPixelRatio(pr); renderer.setSize(size.x, size.y, false);
    camera.aspect = saved.aspect; camera.fov = saved.fov; camera.position.copy(saved.pos); camera.lookAt(controls.target); camera.updateProjectionMatrix();
    ground.visible = saved.ground;
    if (view.current) { if (saved.focus !== undefined) view.current.focus.value = saved.focus; view.current.setShoes(saved.shoes); }
    view.wake(true); // 還原尺寸後重新算一張（含陰影）
    return url;
  }
  const overview = createOverview({ capture });
  if (new URLSearchParams(location.search).has('ogshot')) window.__bikelab = { renderCard: (o) => overview.renderCard(o) };   // 開發用：產生 public/og-image.png
  initSummary(document.getElementById('summary'), { onOverview: () => overview.open() });

  // 開發用：?bike=<id>&finish=<id>&parts=<id,id>&color=<n>&cam=x,y,z[,tx,ty]&still（截圖/除錯）
  const q = new URLSearchParams(location.search);
  if (q.has('still')) controls.autoRotate = false;
  if (q.has('lightson')) setTimeout(() => setState({ lightsOn: true }), 300);
  if (q.has('shoes')) setTimeout(() => setState({ shoesOn: true }), 300);
  if (q.get('cam')) { const [x, y, z, tx = 0, ty = 0.46, tz = 0] = q.get('cam').split(',').map(Number); controls.object.position.set(x, y, z); controls.target.set(tx, ty, tz); }
  // 網址裡的車款先載入完整資料，再解析其餘欄位（不存在的 id 會被忽略，退回預設車款）
  const hid = hashBikeId(location.hash);
  if (hid) await loadBike(hid).catch((e) => console.warn('[BikeLab] 網址中的車款無法載入，改用預設車款', e.message));
  const fromHash = decodeHashWithNotes(location.hash);
  if (fromHash) {
    setState(fromHash.patch);
    if (fromHash.replaced.length) toast(t('部分零件已更新：舊連結裡已下架的零件換成了目前的替代品'), 4000);
  } else await pickBike(indexById(q.get('bike')) ? q.get('bike') : indexById(DEFAULT_BIKE) ? DEFAULT_BIKE : DATA.index[0].id);
  if (q.get('finish')) setState({ finishId: q.get('finish') });
  if (q.get('color')) setState({ colorIndex: +q.get('color'), finishId: 'paint' });
  if (q.get('click')) setTimeout(() => q.get('click').split(',').forEach((sel) => document.querySelector(sel)?.click()), +(q.get('clickdelay') ?? 1200));
  if (q.get('parts')) { const b = { ...getState().build }; q.get('parts').split(',').forEach((id) => { const pt = partById(id); if (pt) b[pt.category] = id; }); setState({ build: b }); }
  // 開發用：照片比對模式（?match=<bike-id>&view=side|front，見 tools/match/）；正式版不會打包
  if (import.meta.env.DEV && q.has('match')) import('./dev/match.js').then((m) => m.startMatch({ view, q, setState, getState, bikePatch, partById, loadBike }))
    .catch((e) => console.warn('[match] 比對模式失敗', e));

  // ---- 網址分享：狀態 → hash（replaceState 不產生歷史紀錄）；手動貼上連結 → 套用 ----
  subscribe((s) => { const h = encodeHash(s); if (h && h !== location.hash) history.replaceState(null, '', h); });
  { const h0 = encodeHash(getState()); if (h0 && h0 !== location.hash) history.replaceState(null, '', h0); } // 首次載入也寫入，分享連結立即可用
  addEventListener('hashchange', async () => {
    const id = hashBikeId(location.hash);
    if (id) await loadBike(id).catch((e) => console.warn('[BikeLab] 網址中的車款無法載入', e.message));
    const p = decodeHashWithNotes(location.hash);
    if (p) setState(p.patch);
    if (p?.replaced.length) toast(t('部分零件已更新：舊連結裡已下架的零件換成了目前的替代品'), 4000);
  });
  // 右上「分享組合」：選單二選一 → 分享網頁連結／分享貼文圖卡（IG 圖卡）
  {
    const btn = document.querySelector('.share-btn');
    const wrap = document.createElement('div');
    wrap.className = 'share-wrap';
    btn.replaceWith(wrap);
    wrap.append(btn);
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.className = 'share-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    menu.innerHTML = `
      <button role="menuitem" data-share="link"><b>${t('分享網頁連結')}</b><span>${t('複製這個組合的網址，對方打開就是同一台車')}</span></button>
      <button role="menuitem" data-share="post"><b>${t('分享貼文圖卡')}</b><span>${t('產生 IG 貼文、限時動態或橫式圖卡（附 QR code）')}</span></button>`;
    wrap.append(menu);
    const setOpen = (on) => { menu.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (on) menu.querySelector('button').focus(); };
    btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(menu.hidden); });
    addEventListener('click', (e) => { if (!wrap.contains(e.target)) setOpen(false); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
    menu.addEventListener('click', async (e) => {
      const item = e.target.closest('[data-share]');
      if (!item) return;
      setOpen(false);
      if (item.dataset.share === 'post') { await overview.openCard(); return; }
      // 手機有系統分享面板就用它；否則複製到剪貼簿＋提示
      await shareLink(location.href, { title: document.title, copiedText: t('已複製組合連結'), promptText: t('複製這個連結分享組合：') });
    });
  }

  // ---- 手機版抽屜：點把手或上下拖曳開合 ----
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
        for (const b of DATA.index) { await pickBike(b.id); await wait(700); }
        for (const part of DATA.parts) { setState({ build: { ...getState().build, [part.category]: part.id } }); await wait(120); }
        for (const w of [25, 28]) { setState({ tireWidth: w }); await wait(150); }
        snap(`round${round}`);
      }
      for (const b of DATA.index) { await pickBike(b.id); await wait(700); snap(b.id); }
    })();
  }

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
      b.setAttribute('aria-label', t(`${c ? '展開' : '收合'}${b.dataset.side === 'left' ? '左' : '右'}欄`));
    });
  };
  document.querySelectorAll('.col-collapse').forEach((b) => b.addEventListener('click', () => {
    collapsed[b.dataset.side] = !collapsed[b.dataset.side];
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(collapsed)); } catch {}
    applyCollapse();
  }));
  applyCollapse();
  function openLeft() { if (collapsed.left) { collapsed.left = false; applyCollapse(); } }
  function openRight() { if (collapsed.right) { collapsed.right = false; applyCollapse(); } }

  // 開發用：?pickat=x,y → 在畫面座標模擬一次點擊（測試點選零件）
  if (import.meta.env.DEV && q.get('pickat')) setTimeout(() => view.clickAt(...q.get('pickat').split(',').map(Number)), 1500);

  // ---- 開發用效能面板：?debug → FPS、draw calls、三角形、geometry／texture 數、是否在算圖 ----
  if (q.has('debug')) {
    const panel = document.createElement('div');
    panel.className = 'debug-panel';
    document.getElementById('viewer').append(panel);
    let lastFrames = view.frames, lastT = performance.now();
    setInterval(() => {
      const now = performance.now(), fps = ((view.frames - lastFrames) * 1000) / (now - lastT);
      lastFrames = view.frames; lastT = now;
      const i = renderer.info;
      panel.textContent = [
        `FPS ${fps.toFixed(0)} ${view.running ? '（算圖中）' : '（閒置，已停止）'}`,
        `draw calls ${i.render.calls}　三角形 ${i.render.triangles.toLocaleString()}`,
        `geometries ${i.memory.geometries}　textures ${i.memory.textures}`,
        `幾何快取 ${geometryCacheSize()} 組　總幀數 ${view.frames}`,
        `上次換車：生成 ${view.timing.build.toFixed(0)}ms　首次算圖 ${view.timing.firstRender.toFixed(0)}ms`,
      ].join('\n');
    }, 500);
  }
}
