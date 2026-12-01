import { SHOW_BRAND_LOGOS } from '../config.js';
import { DATA, mainStore, bikeById } from '../state.js';
import { addCustomBike, archetypeFor } from '../customBike.js';

export const fmtNT = (n) => 'NT$ ' + Math.round(n).toLocaleString('en-US');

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

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const GROUPS = [
  { id: 'road', name: '公路車', test: (b) => !b.custom && (b.kind ?? 'road') === 'road' },
  { id: 'tri', name: '三鐵 / 計時', test: (b) => !b.custom && b.kind === 'tri' },
  { id: 'custom', name: '自訂（程式推估）', test: (b) => b.custom },
];

/**
 * 車款清單＋搜尋框（設定頁左欄、比較頁選車視窗共用）
 * 搜尋不到 → 可用輸入的型號名稱「程式產生」一台推估車架
 */
export function createBikeList({ onPick, activeId = () => null }) {
  const el = document.createElement('div');
  el.className = 'bike-browser';
  el.innerHTML = `
    <label class="bike-search"><span class="sr-only">搜尋或輸入車架型號</span>
      <input type="search" placeholder="搜尋或輸入型號，例：Giant Propel" autocomplete="off" enterkeyhint="go"></label>
    <div class="bike-groups"></div>`;
  const input = el.querySelector('input');
  const groups = el.querySelector('.bike-groups');

  const card = (b) => `<button class="bike-card ${b.id === activeId() ? 'active' : ''}" data-id="${esc(b.id)}">
      <span class="brand">${esc(b.brand)}</span>
      <span class="bike-model">${esc(b.model)}</span>
      <span class="bike-meta"><span>${esc(b.type)}</span><span class="mono">車架組 ${fmtNT(b.basePrice)}</span></span></button>`;

  function render() {
    const q = input.value.trim().toLowerCase();
    const hit = (b) => !q || `${b.brand} ${b.model} ${b.type}`.toLowerCase().includes(q);
    const exact = DATA.bikes.some((b) => `${b.brand} ${b.model}`.toLowerCase() === q || b.model.toLowerCase() === q);
    let html = GROUPS.map((g) => {
      const list = DATA.bikes.filter((b) => g.test(b) && hit(b));
      return list.length ? `<div class="bike-group"><div class="bike-group-title">${g.name}<span>${list.length}</span></div><div class="bike-list">${list.map(card).join('')}</div></div>` : '';
    }).join('');
    if (q && !exact) {
      const a = archetypeFor(input.value);
      html += `<button class="bike-gen" data-gen>
        <span class="bike-gen-title">＋ 產生「${esc(input.value.trim())}」的 3D 車架</span>
        <span class="bike-gen-sub">資料庫沒有這台：依名稱判斷為「${a.label}」類型，用程式推估外型、幾何與價格（非原廠資料）</span></button>`;
    }
    groups.innerHTML = html || '<p class="muted">找不到車款</p>';
    if (SHOW_BRAND_LOGOS) groups.querySelectorAll('.bike-card .brand').forEach((sp) => sp.replaceWith(brandEl(sp.textContent)));
  }
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') groups.querySelector('[data-gen], .bike-card')?.click(); });
  groups.addEventListener('click', (e) => {
    const c = e.target.closest('.bike-card');
    if (c) { onPick(c.dataset.id); return; }
    if (e.target.closest('[data-gen]')) {
      const b = addCustomBike(input.value);
      if (b) { input.value = ''; onPick(b.id); render(); }
    }
  });
  render();
  return { el, render };
}

export function initBikePicker(root, onPick, store = mainStore) {
  root.querySelector('.placeholder')?.remove();
  const sec = document.createElement('details');
  sec.className = 'acc side-acc';
  sec.id = 'bike-acc';
  sec.open = true;
  sec.innerHTML = '<summary><span class="acc-title">車款</span><span class="acc-current"></span></summary>';
  root.querySelector('.col-title').replaceWith(sec);
  const list = createBikeList({ onPick, activeId: () => store.get().bikeId });
  sec.append(list.el);

  const sync = (s, prev) => {
    if (prev && s.bikeId === prev.bikeId) return;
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
    root.insertAdjacentHTML('beforeend', `<h1 class="viewer-title">${esc(bike.model)}</h1>${bike.custom ? '<span class="custom-note">程式推估車架・非原廠外型與數據</span>' : ''}
      <div class="finish-row">${data.finishes.map((f) => `<button class="chip ${f.id === s.finishId ? 'active' : ''}" data-finish="${f.id}">${f.name}</button>`).join('')}</div>
      <div class="swatch-row ${finish?.usesColor ? '' : 'disabled'}">${bike.colors.map((c, i) => `<button class="swatch ${i === s.colorIndex ? 'active' : ''}" data-color="${i}" title="${c.name}" style="--c1:${c.primary};--c2:${c.secondary}"></button>`).join('')}</div>`);
  };
  root.addEventListener('click', (e) => {
    const f = e.target.closest('[data-finish]'), c = e.target.closest('[data-color]');
    if (f) store.set({ finishId: f.dataset.finish });
    if (c) store.set({ colorIndex: +c.dataset.color, finishId: 'paint' });
  });
  store.subscribe(render);
  render(store.get());
}
