import { SHOW_BRAND_LOGOS } from '../config.js';
import { getState, setState, subscribe } from '../state.js';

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

export function initBikePicker(root, bikes, onPick) {
  const list = document.createElement('div');
  list.className = 'bike-list';
  root.querySelector('.placeholder')?.remove();
  const sec = document.createElement('details');
  sec.className = 'acc side-acc';
  sec.open = true;
  sec.innerHTML = '<summary><span class="acc-title">車款</span><span class="acc-current"></span></summary>';
  root.querySelector('.col-title').replaceWith(sec);
  sec.append(list);

  for (const b of bikes) {
    const btn = document.createElement('button');
    btn.className = 'bike-card';
    btn.dataset.id = b.id;
    btn.append(brandEl(b.brand));
    btn.insertAdjacentHTML('beforeend', `
      <span class="bike-model">${b.model}</span>
      <span class="bike-meta"><span>${b.type}</span><span class="mono">車架組 ${fmtNT(b.basePrice)}</span></span>`);
    btn.addEventListener('click', () => onPick(b.id));
    list.append(btn);
  }

  const sync = (s) => {
    list.querySelectorAll('.bike-card').forEach((el) => el.classList.toggle('active', el.dataset.id === s.bikeId));
    const b = bikes.find((x) => x.id === s.bikeId);
    sec.querySelector('.acc-current').textContent = b ? `${b.brand} ${b.model}` : '';
  };
  subscribe(sync);
  sync(getState());
}

/** 3D 畫面左上：車名＋塗裝/配色（配色正式 UI 於階段 7 完善） */
export function initViewerMeta(root, data) {
  const render = (s) => {
    const bike = data.bikes.find((b) => b.id === s.bikeId);
    if (!bike) return;
    const finish = data.finishes.find((f) => f.id === s.finishId);
    root.innerHTML = '';
    root.append(brandEl(bike.brand));
    root.insertAdjacentHTML('beforeend', `<h1 class="viewer-title">${bike.model}</h1>
      <div class="finish-row">${data.finishes.map((f) => `<button class="chip ${f.id === s.finishId ? 'active' : ''}" data-finish="${f.id}">${f.name}</button>`).join('')}</div>
      <div class="swatch-row ${finish?.usesColor ? '' : 'disabled'}">${bike.colors.map((c, i) => `<button class="swatch ${i === s.colorIndex ? 'active' : ''}" data-color="${i}" title="${c.name}" style="--c1:${c.primary};--c2:${c.secondary}"></button>`).join('')}</div>`);
  };
  root.addEventListener('click', (e) => {
    const f = e.target.closest('[data-finish]'), c = e.target.closest('[data-color]');
    if (f) setState({ finishId: f.dataset.finish });
    if (c) setState({ colorIndex: +c.dataset.color, finishId: 'paint' });
  });
  subscribe(render);
  render(getState());
}
