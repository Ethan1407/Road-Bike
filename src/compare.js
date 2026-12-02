// 車款比較頁：左右各一台車（各自的 store＋3D），中間共用一個零件欄位，編輯「目前選取」的那一台
import { DATA, createStore, bikeById, bikePatch, computeSummary, sizeOf, encodeHash, decodeHash, hashBikeId, indexById } from './state.js';
import { loadCore, loadBike } from './dataLoader.js';
import { showFatalError, showToastError } from './ui/loadError.js';
import { restoreCustomBikes } from './customBike.js';
import { createBikeView } from './scene/bikeView.js';
import { createBikeList, fmtNT } from './ui/bikePicker.js';
import { initPartsPanel } from './ui/partsPanel.js';
import { t, translateDom } from './i18n.js';
import { initPrefs } from './ui/prefs.js';

// 啟動：先載入核心資料，失敗顯示錯誤與「重試」
translateDom();
function boot() { loadCore().then(start, (e) => showFatalError(e, boot)); }
boot();

async function start() {
  restoreCustomBikes();
  const LETTER = ['A', 'B'];
  const CAT_NAMES = Object.fromEntries(DATA.categories.map((c) => [c.id, c.name]));
  const STAT_LABELS = { aero: t('空力'), comfort: t('舒適'), climbing: t('爬坡'), efficiency: t('效率') };
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const kg = (g) => (g / 1000).toFixed(2) + ' kg';

  const stores = [createStore(), createStore()];
  let active = 0;

  // ---- 中間零件欄：代理 store，永遠指向目前選取的那一台 ----
  const proxyListeners = new Set();
  const proxy = {
    get: () => stores[active].get(),
    set: (p) => stores[active].set(p),
    subscribe: (fn) => { proxyListeners.add(fn); return () => proxyListeners.delete(fn); },
  };
  stores.forEach((st, i) => st.subscribe((s, prev) => { if (i === active) proxyListeners.forEach((fn) => fn(s, prev)); }));
  const panel = initPartsPanel(document.getElementById('cmp-parts'), proxy);
  initPrefs(document.querySelector('.nav-links'), () => stores.forEach((st) => st.set({}))); // 換貨幣 → 兩側價格重新顯示

  // ---- 左右兩側 ----
  const sides = [...document.querySelectorAll('.cmp-side')].map((el, i) => {
    const store = stores[i];
    const view = createBikeView(el.querySelector('.cmp-viewer'), store, {
      onPick(cat) {
        setActive(i);
        if (cat === 'frame') { openPicker(i); return; }
        const next = cat && CAT_NAMES[cat] && cat !== view.focused ? cat : null;
        sides.forEach((x, k) => x.view.setFocus(k === i ? next : null));
        if (next) panel.focusCategory(next);
      },
    });
    el.addEventListener('pointerdown', () => setActive(i));
    el.querySelector('.cmp-pick').addEventListener('click', (e) => { e.stopPropagation(); openPicker(i); });
    el.querySelector('.cmp-title').addEventListener('change', (e) => {
      if (e.target.matches('[data-size]')) store.set({ sizeLabel: e.target.value });
    });
    store.subscribe(() => { renderSide(i); renderDiff(); renderTabs(); syncHash(); });
    return { el, store, view };
  });

  function renderSide(i) {
    const { el, store } = sides[i];
    const s = store.get();
    const bike = bikeById(s.bikeId);
    el.classList.toggle('empty', !bike);
    el.querySelector('.cmp-pick').textContent = bike ? t('更換車款') : t('＋ 選擇車款 {x}', { x: LETTER[i] });
    el.querySelector('.cmp-title').innerHTML = bike ? `
      <span class="brand">${esc(bike.brand)}</span>
      <span class="cmp-model">${esc(bike.model)}</span>
      <label class="cmp-size">${t('尺寸')} <select data-size>${bike.sizes.map((z) => `<option ${z.label === s.sizeLabel ? 'selected' : ''}>${esc(z.label)}</option>`).join('')}</select></label>
      ${bike.custom ? `<span class="custom-note">${t('程式推估')}</span>` : ''}` : '';
    const sum = computeSummary(s);
    el.querySelector('.cmp-mini').innerHTML = sum ? `
      <div class="cmp-mini-row mono"><b>${fmtNT(sum.price)}</b><span>${kg(sum.weight)}</span></div>
      <div class="sum-stats">${Object.entries(sum.stats).map(([k, v]) => `<div class="stat"><span class="stat-label">${STAT_LABELS[k]}</span><span class="stat-bar"><i style="width:${v * 10}%"></i></span><span class="stat-val mono">${v}</span></div>`).join('')}</div>` : '';
  }

  function renderTabs() {
    document.querySelector('.cmp-tabs').innerHTML = stores.map((st, i) => {
      const b = bikeById(st.get().bikeId);
      return `<button role="tab" class="cmp-tab ${i === active ? 'active' : ''}" aria-selected="${i === active}" data-tab="${i}"><span class="cmp-letter">${LETTER[i]}</span>${b ? esc(b.model) : t('尚未選擇')}</button>`;
    }).join('');
    const has = !!stores[active].get().bikeId;
    document.getElementById('cmp-parts').hidden = !has;
    document.querySelector('.cmp-empty-hint').hidden = has;
  }
  document.querySelector('.cmp-tabs').addEventListener('click', (e) => { const tb = e.target.closest('[data-tab]'); if (tb) setActive(+tb.dataset.tab); });

  function setActive(i) {
    if (i === active) return;
    active = i;
    sides.forEach((x, k) => { x.el.classList.toggle('active', k === i); if (k !== i) x.view.setFocus(null); });
    renderTabs();
    if (stores[i].get().bikeId) panel.render();
  }

  /** A / B 數字比較表（價格、重量、指標、幾何） */
  function renderDiff() {
    const sums = stores.map((st) => computeSummary(st.get()));
    const box = document.querySelector('.cmp-diff');
    if (!sums[0] || !sums[1]) { box.innerHTML = ''; return; }
    const [a, b] = sums;
    const row = (label, va, vb, fmt, lowerBetter) => {
      const d = vb - va;
      const cls = d === 0 ? 'muted' : (d < 0) === lowerBetter ? 'good' : 'bad';
      return `<tr><th>${label}</th><td>${fmt(va)}</td><td>${fmt(vb)}</td><td class="${cls}">${d === 0 ? '—' : (d > 0 ? '+' : '−') + fmt(Math.abs(d)).replace(/^(NT|US)\$ /, '')}</td></tr>`;
    };
    const n = (v) => String(+v.toFixed(1));
    const mm = (v) => `${Math.round(v)}`;
    box.innerHTML = `<h3>${t('數據比較')}</h3>
      <table class="geo-table mono"><thead><tr><th></th><th>A</th><th>B</th><th>B − A</th></tr></thead><tbody>
      ${row(t('總價'), a.price, b.price, fmtNT, true)}
      ${row(t('重量 (g)'), a.weight, b.weight, mm, true)}
      ${Object.keys(STAT_LABELS).map((k) => row(STAT_LABELS[k], a.stats[k], b.stats[k], n, false)).join('')}
      ${row('Stack', a.size.geometry.stack, b.size.geometry.stack, mm, null)}
      ${row('Reach', a.size.geometry.reach, b.size.geometry.reach, mm, null)}
      ${row(t('座管角'), a.size.geometry.seatAngle, b.size.geometry.seatAngle, n, null)}
      ${row(t('頭管角'), a.size.geometry.headAngle, b.size.geometry.headAngle, n, null)}
      </tbody></table>
      <p class="sum-note">${t('綠色＝B 較有利（較便宜、較輕、指標較高）；幾何沒有好壞，只標示差異。')}</p>`;
  }

  // ---- 選車視窗 ----
  const dlg = document.querySelector('.pick-dialog');
  let pickFor = 0;
  async function pickInto(side, id) {
    const st = stores[side];
    try { await loadBike(id); }
    catch (e) { showToastError(t('無法載入車款：{msg}', { msg: e.message }), () => pickInto(side, id)); return; }
    st.set(bikePatch(id, st.get().tireWidth));
    dlg.close();
    setActive(side);
  }
  const list = createBikeList({
    onPick: (id) => pickInto(pickFor, id),
    activeId: () => stores[pickFor].get().bikeId,
  });
  dlg.querySelector('.pick-body').append(list.el);
  function openPicker(i) {
    pickFor = i;
    dlg.querySelector('.pick-for').textContent = LETTER[i];
    list.syncKind();
    list.render();
    dlg.showModal();
    list.el.querySelector('input').focus();
  }
  dlg.querySelector('.cmp-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') sides.forEach((x) => x.view.setFocus(null)); });

  // ---- 網址：#<A 的組合>|<B 的組合>（格式同設定頁）----
  function syncHash() {
    const h = '#' + stores.map((st) => encodeHash(st.get()).slice(1)).join('|');
    if (h !== location.hash && h !== '#|') history.replaceState(null, '', h);
  }
  const parts = location.hash.slice(1).split('|');
  for (const [i, p] of parts.slice(0, 2).entries()) {
    if (!p) continue;
    const id = hashBikeId('#' + p);
    if (id) await loadBike(id).catch((e) => console.warn('[BikeLab] 網址中的車款無法載入', e.message));
    const patch = decodeHash('#' + p);
    if (patch) stores[i].set(patch);
  }
  sides.forEach((_, i) => renderSide(i));
  sides[0].el.classList.add('active');
  renderTabs();
  renderDiff();
  document.querySelector('.share-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    try { await navigator.clipboard.writeText(location.href); btn.textContent = t('已複製連結'); }
    catch { prompt(t('複製這個連結分享比較：'), location.href); }
    setTimeout(() => { btn.textContent = t('分享比較'); }, 1600);
  });

  // 開發用：?a=<bikeId>&b=<bikeId>
  const q = new URLSearchParams(location.search);
  for (const [i, k] of ['a', 'b'].entries()) {
    const id = q.get(k);
    if (indexById(id)) { await loadBike(id); stores[i].set(bikePatch(id)); }
  }
  if (q.has('still')) sides.forEach((x) => { x.view.controls.autoRotate = false; });
}
