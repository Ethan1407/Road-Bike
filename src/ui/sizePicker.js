import { mainStore, bikeById, sizeOf, recommendSize } from '../state.js';
import { t } from '../i18n.js';

/** 尺寸按鈕列＋適合身高＋「幫我推薦尺寸」 */
export function initSizePicker(root, store = mainStore) {
  root.innerHTML = `
    <details class="acc side-acc" open>
    <summary><span class="acc-title">${t('尺寸')}</span><span class="acc-current size-current"></span></summary>
    <div class="size-row" role="group" aria-label="${t('尺寸')}"></div>
    <p class="size-fit mono"></p>
    <p class="size-approx">${t('模型外觀為近似比例')}</p>
    <form class="rec" autocomplete="off">
      <div class="rec-title">${t('幫我推薦尺寸')}</div>
      <div class="rec-inputs">
        <label>${t('身高')} <input name="h" type="number" min="140" max="210" required placeholder="cm" inputmode="numeric"></label>
        <label>${t('跨下長')} <input name="i" type="number" min="60" max="105" placeholder="${t('選填')}" inputmode="numeric"></label>
        <button type="submit" class="rec-btn">${t('推薦')}</button>
      </div>
      <div class="rec-out" aria-live="polite"></div>
    </form>
    </details>`;
  const row = root.querySelector('.size-row');
  const fit = root.querySelector('.size-fit');
  const out = root.querySelector('.rec-out');
  let recommended = [];

  row.addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (b) store.set({ sizeLabel: b.dataset.size });
  });

  root.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const h = +f.get('h'), i = +f.get('i') || null;
    const bike = bikeById(store.get().bikeId);
    const r = recommendSize(bike, h, i);
    if (!r) { recommended = []; out.textContent = t('請輸入 100–230 cm 之間的身高'); render(store.get()); return; }
    recommended = r.sizes;
    out.innerHTML = r.outOfRange
      ? `<p>${t('你的身高超出這台車的尺寸範圍，最接近的是 <b>{a}</b>，建議到車店試騎或考慮其他車款。', { a: r.sizes[0] })}</p>`
      : r.between
      ? `<p>${t('建議 <b>{a}</b> 或 <b>{b}</b>，你剛好落在兩個尺寸之間：', { a: r.sizes[0], b: r.sizes[1] })}</p>
         <ul><li>${t('選小一號（{a}）→ 姿勢較競技、操控靈活', { a: r.sizes[0] })}</li><li>${t('選大一號（{b}）→ 姿勢較舒適、直線穩定', { b: r.sizes[1] })}</li></ul>`
      : `<p>${t('建議尺寸 <b>{a}</b>', { a: r.sizes[0] })}</p>`;
    out.innerHTML += `<p class="rec-warn">${t('僅供參考，正式購買前建議進行專業 Fitting')}</p>`;
    if (!recommended.includes(store.get().sizeLabel)) store.set({ sizeLabel: recommended[0] });
    else render(store.get());
  });

  let lastBike = null;
  const render = (s) => {
    const bike = bikeById(s.bikeId);
    if (!bike) return;
    if (bike.id !== lastBike) { recommended = []; out.innerHTML = ''; lastBike = bike.id; }
    row.innerHTML = bike.sizes.map((z) => `<button class="size-btn ${z.label === s.sizeLabel ? 'active' : ''} ${recommended.includes(z.label) ? 'rec-mark' : ''}" data-size="${z.label}" aria-pressed="${z.label === s.sizeLabel}">${z.label}</button>`).join('');
    const z = sizeOf(bike, s.sizeLabel);
    root.querySelector('.size-current').textContent = s.sizeLabel;
    fit.textContent = t('建議身高 {h1}–{h2} cm · 跨下長 {i1}–{i2} cm', { h1: z.rider.heightMin, h2: z.rider.heightMax, i1: z.rider.inseamMin, i2: z.rider.inseamMax });
  };
  store.subscribe(render);
  render(store.get());
}
