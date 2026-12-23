import { SHOW_BRAND_LOGOS } from '../config.js';
import { DATA, mainStore, bikeById } from '../state.js';
import { addCustomBike, archetypeFor } from '../customBike.js';
import { prefetchBike } from '../dataLoader.js';
import { t } from '../i18n.js';
import { money, onCurrencyChange } from '../currency.js';

/** 金額顯示（依目前貨幣；保留舊名稱給既有呼叫端） */
export const fmtNT = money;

/** 品牌：預設純文字；開關開啟時嘗試 /logos/<brand>.svg → .png → 退回文字 */
export function brandEl(brand) {
  const span = document.createElement('span');
  span.className = 'brand';
  span.textContent = brand;
  if (!SHOW_BRAND_LOGOS) return span;
  const slug = brand.toLowerCase().replace(/\s+/g, '-');
  const img = new Image();
  img.alt = brand;
  img.className = 'brand-logo';
  const exts = ['svg', 'png'];
  img.onerror = () => { exts.length ? (img.src = `/logos/${slug}.${exts.shift()}`) : img.replaceWith(span); };
  img.src = `/logos/${slug}.${exts.shift()}`;
  return img;
}

const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const KINDS = [{ id: 'road', name: t('公路車') }, { id: 'tri', name: t('三鐵 / 計時') }];
const kindOf = (b) => b.kind ?? 'road';

/**
 * 車款清單＋搜尋框（設定頁左欄、比較頁選車視窗共用）
 * 搜尋不到 → 可用輸入的型號名稱「程式產生」一台推估車架
 */
export function createBikeList({ onPick, activeId = () => null }) {
  const el = document.createElement('div');
  el.className = 'bike-browser';
  el.innerHTML = `
    <div class="kind-tabs" role="tablist" aria-label="${t('車種')}">${KINDS.map((k) => `<button role="tab" class="kind-tab" data-kind="${k.id}">${k.name}</button>`).join('')}</div>
    <label class="bike-search"><span class="sr-only">${t('搜尋或輸入車架型號')}</span>
      <input type="search" placeholder="${t('搜尋或輸入型號，例：Giant Propel')}" autocomplete="off" enterkeyhint="go"></label>
    <div class="bike-groups"></div>`;
  const input = el.querySelector('input');
  const groups = el.querySelector('.bike-groups');
  // 先選車種（公路車 / 三鐵），預設為目前車款的車種
  let kind = kindOf(bikeById(activeId()) ?? {});
  // 品牌分組的展開狀態：使用者點過的品牌記住開關；沒點過的預設只展開目前車款的品牌
  const openBrands = new Set(), touched = new Set();
  groups.addEventListener('toggle', (e) => {
    const d = e.target.closest?.('.brand-group');
    if (!d || input.value.trim()) return;              // 搜尋時的展開不記錄
    touched.add(d.dataset.brand);
    if (d.open) openBrands.add(d.dataset.brand); else openBrands.delete(d.dataset.brand);
  }, true);

  const card = (b) => `<button class="bike-card ${b.id === activeId() ? 'active' : ''}" data-id="${esc(b.id)}">
      <span class="brand">${esc(b.brand)}</span>
      <span class="bike-model">${esc(b.model)}</span>
      <span class="bike-meta"><span>${esc(b.type)}</span><span class="mono">${t('車架組')} ${fmtNT(b.basePrice)}</span></span></button>`;

  function render() {
    el.querySelectorAll('.kind-tab').forEach((tb) => { const on = tb.dataset.kind === kind; tb.classList.toggle('active', on); tb.setAttribute('aria-selected', String(on)); });
    input.placeholder = kind === 'tri' ? t('搜尋或輸入型號，例：Felt IA') : t('搜尋或輸入型號，例：Giant Propel');
    const q = input.value.trim().toLowerCase();
    const hit = (b) => !q || `${b.brand} ${b.model} ${b.type}`.toLowerCase().includes(q);
    const exact = DATA.index.some((b) => `${b.brand} ${b.model}`.toLowerCase() === q || b.model.toLowerCase() === q);
    const inKind = DATA.index.filter((b) => kindOf(b) === kind && hit(b)).sort((a, b) => b.basePrice - a.basePrice); // 車架組價格由高到低
    // 原廠車款依品牌分組（品牌按字母排序、各組可收合）；搜尋時全部展開；自訂車款另成一組
    const brands = new Map();
    for (const b of inKind.filter((x) => !x.custom)) { if (!brands.has(b.brand)) brands.set(b.brand, []); brands.get(b.brand).push(b); }
    const activeBrand = bikeById(activeId())?.brand;
    let html = [...brands].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([brand, list]) => {
      const open = q || openBrands.has(brand) || (!touched.has(brand) && brand === activeBrand);
      return `<details class="brand-group" data-brand="${esc(brand)}" ${open ? 'open' : ''}><summary class="bike-group-title"><span>${esc(brand)}</span><span>${list.length}</span></summary><div class="bike-list">${list.map(card).join('')}</div></details>`;
    }).join('');
    const custom = inKind.filter((b) => b.custom);
    if (custom.length) html += `<div class="bike-group"><div class="bike-group-title">${t('自訂（程式推估）')}<span>${custom.length}</span></div><div class="bike-list">${custom.map(card).join('')}</div></div>`;
    // 另一個車種有符合的 → 提示切換
    const other = KINDS.find((k) => k.id !== kind);
    const otherHits = q ? DATA.index.filter((b) => kindOf(b) === other.id && hit(b)).length : 0;
    if (otherHits) html += `<button class="kind-hint" data-kind="${other.id}">${t('「{name}」有 {n} 台符合 →', { name: other.name, n: otherHits })}</button>`;
    if (q && !exact) {
      const a = archetypeFor(input.value);
      html += `<button class="bike-gen" data-gen>
        <span class="bike-gen-title">${t('＋ 產生「{name}」的 3D 車架', { name: esc(input.value.trim()) })}</span>
        <span class="bike-gen-sub">${t('資料庫沒有這台：依名稱判斷為「{type}」類型，用程式推估外型、幾何與價格（非原廠資料）', { type: esc(a.label) })}</span></button>`;
    }
    groups.innerHTML = html || `<p class="muted">${t('找不到車款')}</p>`;
    if (SHOW_BRAND_LOGOS) groups.querySelectorAll('.bike-card .brand').forEach((sp) => sp.replaceWith(brandEl(sp.textContent)));
  }
  el.addEventListener('click', (e) => {
    const k = e.target.closest('[data-kind]');
    if (k) { kind = k.dataset.kind; render(); }
  });
  // 滑過／鍵盤移到車款卡片時預先載入完整資料，點下去幾乎不用等
  const pre = (e) => { const c = e.target.closest?.('.bike-card'); if (c) prefetchBike(c.dataset.id); };
  groups.addEventListener('pointerover', pre);
  groups.addEventListener('focusin', pre);
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') groups.querySelector('[data-gen], .bike-card')?.click(); });
  groups.addEventListener('click', (e) => {
    const c = e.target.closest('.bike-card');
    if (c) { onPick(c.dataset.id); return; }
    if (e.target.closest('[data-gen]')) {
      const b = addCustomBike(input.value);
      if (b) { input.value = ''; kind = kindOf(b); onPick(b.id); render(); }
    }
  });
  /** 外部（例如換車後）同步車種分頁 */
  const syncKind = () => { const b = bikeById(activeId()); if (b) kind = kindOf(b); };
  onCurrencyChange(render);   // 換貨幣 → 車架組價格重新顯示
  render();
  return { el, render, syncKind };
}

export function initBikePicker(root, onPick, store = mainStore) {
  root.querySelector('.placeholder')?.remove();
  const sec = document.createElement('details');
  sec.className = 'acc side-acc';
  sec.id = 'bike-acc';
  sec.open = true;
  sec.innerHTML = `<summary><span class="acc-title">${t('車款')}</span><span class="acc-current"></span></summary>`;
  root.querySelector('.col-title').replaceWith(sec);
  const list = createBikeList({ onPick, activeId: () => store.get().bikeId });
  sec.append(list.el);

  const sync = (s, prev) => {
    if (prev && s.bikeId === prev.bikeId) return;
    list.syncKind();
    list.render();
    const b = bikeById(s.bikeId);
    sec.querySelector('.acc-current').textContent = b ? `${b.brand} ${b.model}` : '';
  };
  store.subscribe(sync);
  sync(store.get());
  return {
    /** 從 3D 點到車架：展開左欄車款清單並聚焦搜尋框 */
    reveal() {
      sec.open = true;
      sec.classList.remove('acc-focus'); void sec.offsetWidth; sec.classList.add('acc-focus');
      sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
      list.el.querySelector('.bike-card.active')?.focus({ preventScroll: true });
    },
  };
}

/** 3D 畫面左上：車名＋塗裝/配色（配色正式 UI 於階段 7 完善） */
export function initViewerMeta(root, data, store = mainStore) {
  const render = (s) => {
    const bike = bikeById(s.bikeId);
    if (!bike) { root.innerHTML = ''; return; }
    const finish = data.finishes.find((f) => f.id === s.finishId);
    root.innerHTML = '';
    root.append(brandEl(bike.brand));
    root.insertAdjacentHTML('beforeend', `<h1 class="viewer-title">${esc(bike.model)}</h1>${bike.custom ? `<span class="custom-note" role="note">${t('推估車款・非原廠資料')}<small>${t('外型、幾何、重量與價格皆由程式依車型推估')}</small></span>` : ''}
      <div class="finish-row">${data.finishes.map((f) => `<button class="chip ${f.id === s.finishId ? 'active' : ''}" data-finish="${f.id}">${esc(f.name)}</button>`).join('')}</div>
      <div class="swatch-row ${finish?.usesColor ? '' : 'disabled'}">${bike.colors.map((c, i) => `<button class="swatch ${i === s.colorIndex ? 'active' : ''}" data-color="${i}" title="${esc(c.name)}" style="--c1:${c.primary};--c2:${c.secondary}"></button>`).join('')}</div>`);
  };
  root.addEventListener('click', (e) => {
    const f = e.target.closest('[data-finish]'), c = e.target.closest('[data-color]');
    if (f) store.set({ finishId: f.dataset.finish });
    if (c) store.set({ colorIndex: +c.dataset.color, finishId: 'paint' });
  });
  store.subscribe(render);
  render(store.get());
}
