import { DATA, getState, setState, subscribe, computeSummary, bikeById, sizeOf, bikePatch } from '../state.js';
import { reducedMotion } from '../scene/setupScene.js';
import { loadBike } from '../dataLoader.js';
import { showToastError } from './loadError.js';
import { t } from '../i18n.js';
import { money, moneyDelta, currency, rateNote, rateCreditEl, RATE_CREDIT } from '../currency.js';
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
import { brandEl } from './bikePicker.js';

const STAT_LABELS = { aero: t('空力'), comfort: t('舒適'), climbing: t('爬坡'), efficiency: t('效率') };
const NT = money;
const signed = (n, unit = '') => (n === 0 ? '±0' : (n > 0 ? '+' : '−') + Math.abs(Math.round(n)).toLocaleString('en-US')) + unit;
const kg = (g) => (g / 1000).toFixed(2) + ' kg';
const MAX_SAVED = 2;

/** 數字滾動：從舊值補間到新值，結束時輕微跳動 */
function tweenNumber(el, from, to, fmt) {
  if (reducedMotion || from === to) { el.textContent = fmt(to); return; }
  const start = performance.now(), dur = 500;
  const step = (now) => {
    const k = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
    else { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  };
  requestAnimationFrame(step);
}

/** Stack / Reach 示意圖（SVG） */
const GEO_DIAGRAM = `
<svg viewBox="0 0 220 120" class="geo-svg" aria-hidden="true">
  <circle cx="40" cy="92" r="26" class="g-wheel"/><circle cx="170" cy="92" r="26" class="g-wheel"/>
  <path d="M40 92 L92 96 L80 40 L150 34 M80 40 L40 92 M92 96 L155.5 58" class="g-frame"/>
  <path d="M150 34 L156 60" class="g-frame g-head"/>
  <path d="M156 60 Q159.5 80 170 92" class="g-frame"/>
  <circle cx="92" cy="96" r="3" class="g-dot"/><circle cx="150" cy="34" r="3" class="g-dot"/>
  <path d="M92 96 V34" class="g-dim"/><path d="M92 34 H150" class="g-dim"/>
  <text x="97" y="70" class="g-label">Stack</text><text x="104" y="29" class="g-label">Reach</text>
</svg>`;

export function initSummary(root, { onOverview } = {}) {
  root.innerHTML = `
    <button class="sum-top" aria-expanded="true" aria-controls="sum-body">
      <span class="sum-head"><span class="sum-brand"></span><span class="sum-model"></span></span>
      <span class="sum-price"><span class="sum-label">${t('總價')}</span><span class="sum-price-num mono">—</span><span class="est-badge" hidden title="${t('推估車款・非原廠資料')}">${t('推估')}</span></span>
      <span class="sum-chevron" aria-hidden="true"></span>
    </button>
    <button class="sum-overview">${t('查看總覽・分享圖卡')}</button>
    <div class="sum-body" id="sum-body">
    <div class="sum-grid mono">
      <div><span class="sum-label">${t('整車重量')}</span><b class="sum-weight">—</b></div>
      <div><span class="sum-label">${t('尺寸')}</span><b class="sum-size">—</b></div>
      <div><span class="sum-label">Stack / Reach <button class="info-btn" aria-expanded="false" aria-controls="geo-info" title="${t('什麼是 Stack / Reach？')}">?</button></span><b class="sum-geo">—</b></div>
    </div>
    <div class="geo-info" id="geo-info" hidden>
      ${GEO_DIAGRAM}
      <p>${t('<b>Stack</b>：五通（BB）中心到頭管頂端的<b>垂直</b>高度。越高 → 騎姿越直立、越舒適。')}</p>
      <p>${t('<b>Reach</b>：五通中心到頭管頂端的<b>水平</b>距離。越長 → 身體越前伸、越有競賽感。')}</p>
      <p class="muted">${t('不同品牌的「56」大小可能差很多，比較車架實際大小時看 Stack / Reach 最準。')}</p>
    </div>
    <div class="sum-stats">${Object.entries(STAT_LABELS).map(([k, l]) => `
      <div class="stat" data-stat="${k}"><span class="stat-label">${l}</span><span class="stat-bar"><i></i></span><span class="stat-val mono">0</span></div>`).join('')}
    </div>
    <details class="sum-spec"><summary>${t('價格明細')}</summary><ul class="price-list"></ul></details>
    <div class="cmp-bar">
      <button class="cmp-add">${t('＋ 加入比較')}</button>
      <div class="cmp-chips"></div>
      <button class="cmp-open" disabled>${t('比較')}</button>
    </div>
    <p class="sum-note">${t('價格、重量皆為參考值（approx）')} <span class="rate-note"></span></p>
    </div>`;

  // 收合狀態（每位使用者自己的偏好，存不了也沒關係）
  const top = root.querySelector('.sum-top');
  const setCollapsed = (c) => {
    root.classList.toggle('collapsed', c);
    top.setAttribute('aria-expanded', String(!c));
    try { localStorage.setItem('bikelab-summary-collapsed', c ? '1' : '0'); } catch {}
  };
  let saved = null;
  try { saved = localStorage.getItem('bikelab-summary-collapsed'); } catch {}
  setCollapsed(saved === '1');
  top.addEventListener('click', () => setCollapsed(!root.classList.contains('collapsed')));
  root.querySelector('.sum-overview').addEventListener('click', () => onOverview?.());

  const priceEl = root.querySelector('.sum-price-num');
  const weightEl = root.querySelector('.sum-weight');
  const info = root.querySelector('.geo-info');
  const infoBtn = root.querySelector('.info-btn');
  infoBtn.addEventListener('click', () => { info.hidden = !info.hidden; infoBtn.setAttribute('aria-expanded', String(!info.hidden)); });

  const dialog = createCompareDialog();
  root.querySelector('.cmp-add').addEventListener('click', () => {
    const s = getState();
    if (s.saved.length >= MAX_SAVED) return;
    setState({ saved: [...s.saved, snapshot(s)] });
  });
  root.querySelector('.cmp-chips').addEventListener('click', (e) => {
    const x = e.target.closest('[data-remove]');
    if (x) setState({ saved: getState().saved.filter((_, i) => i !== +x.dataset.remove) });
  });
  root.querySelector('.cmp-open').addEventListener('click', () => dialog.open());

  let last = null;
  const render = (s) => {
    const sum = computeSummary(s);
    if (!sum) return;
    root.querySelector('.sum-brand').replaceChildren(brandEl(sum.bike.brand));
    root.querySelector('.sum-model').textContent = sum.bike.model;
    tweenNumber(priceEl, last?.price ?? sum.price, sum.price, NT);
    tweenNumber(weightEl, last?.weight ?? sum.weight, sum.weight, kg);
    root.querySelector('.sum-size').textContent = sum.size.label;
    root.querySelector('.sum-geo').textContent = `${sum.size.geometry.stack} / ${sum.size.geometry.reach}`;
    for (const [k, v] of Object.entries(sum.stats)) {
      const row = root.querySelector(`[data-stat="${k}"]`);
      row.querySelector('i').style.width = `${v * 10}%`;
      row.querySelector('.stat-val').textContent = v;
    }
    root.querySelector('.price-list').innerHTML = priceRows(sum, s);

    const full = s.saved.length >= MAX_SAVED;
    const add = root.querySelector('.cmp-add');
    add.disabled = full;
    add.textContent = full ? t('比較清單已滿') : t('＋ 加入比較');
    const rn = root.querySelector('.rate-note');
    if (currency() === 'USD') rn.replaceChildren(`· ${rateNote()} · `, rateCreditEl());
    else rn.replaceChildren();
    root.querySelector('.est-badge').hidden = !sum.bike.custom;
    root.querySelector('.cmp-chips').innerHTML = s.saved.map((x, i) => `<span class="cmp-chip">${'AB'[i]} · ${esc(bikeById(x.bikeId).model)} ${esc(x.sizeLabel)}<button data-remove="${i}" aria-label="${t('移除')}">×</button></span>`).join('');
    root.querySelector('.cmp-open').disabled = s.saved.length === 0;
    if (dialog.isOpen()) dialog.render();
    last = sum;
  };
  subscribe(render);
  render(getState());
}

const snapshot = (s) => ({ bikeId: s.bikeId, sizeLabel: s.sizeLabel, build: { ...s.build }, tireWidth: s.tireWidth, colorIndex: s.colorIndex, finishId: s.finishId });

/**
 * 價格明細：車架組＋每項零件（名稱、重量、價格）＋合計
 *   compact：只列主要零件與「和原廠不同」的零件，其餘原廠配置收成一行可展開（組合總覽用）
 */
export function priceRows(sum, s, { compact = false } = {}) {
  const frameRef = sum.bike.priceRef ?? (sum.bike.custom ? t('程式推估價格') : '');
  const stock = compact ? (bikePatch(s.bikeId)?.build ?? {}) : {};
  const rows = [{ cat: t('車架組'), name: esc(`${sum.bike.model} · ${sum.size.label}`) + t('（車架＋前叉＋座管）'), w: sum.frameWeight, p: sum.bike.basePrice, ref: frameRef, show: true, est: !!sum.bike.custom }];
  for (const x of sum.items) {
    const changed = x.part && x.part.id !== stock[x.category.id];
    rows.push({ cat: x.category.name, name: x.part ? x.part.name + (x.category.id === 'tires' ? ` · ${s.tireWidth}c × 2` : '') : '—', w: x.weight, p: x.price, ref: x.part?.priceRef ?? '',
      show: !compact || x.category.group === 'main' || changed, changed: compact && changed });
  }
  const li = (r) => `<li class="${r.show ? '' : 'pl-stock'}${r.changed ? ' pl-changed' : ''}"${r.show ? '' : ' hidden'}>
      <div class="pl-top"><span class="pl-cat">${r.cat}${r.est ? ` <em class="est-badge">${t('推估')}</em>` : ''}${r.changed ? ` <em class="pl-badge">${t('改裝')}</em>` : ''}</span><span class="pl-price mono">${NT(r.p || 0)}</span></div>
      <div class="pl-name"><span>${r.name}</span><span class="pl-w mono">${r.w ? r.w + ' g' : '—'}</span></div>
      ${r.ref ? `<div class="price-ref" title="${esc(r.ref)}">${esc(r.ref)}</div>` : ''}</li>`;
  const hidden = rows.filter((r) => !r.show).length;
  return rows.filter((r) => r.show).map(li).join('') +
    (hidden ? `<li class="pl-more"><button type="button" class="pl-toggle" aria-expanded="false">${t('其餘 {n} 項為原廠配置（展開）', { n: hidden })}</button></li>` + rows.filter((r) => !r.show).map(li).join('') : '') +
    `<li class="pl-total"><span>${t('合計')}</span><span class="mono">${kg(sum.weight)}</span><span class="mono">${NT(sum.price)}</span></li>` +
    (currency() === 'USD' ? `<li class="pl-rate">${esc(rateNote())} · <a class="rate-credit" href="${RATE_CREDIT.url}" target="_blank" rel="noopener noreferrer">${RATE_CREDIT.text}</a></li>` : '');
}

/* =====================================================================
 * 比較視窗：組合比較（價格/重量/指標/零件）＋幾何比較（Stack/Reach 散點圖＋表格）
 * ===================================================================== */
function createCompareDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'cmp-dialog';
  dlg.innerHTML = `<div class="cmp-wrap">
    <header class="cmp-header"><h2>${t('組合比較')}</h2><button class="cmp-close" aria-label="${t('關閉')}">×</button></header>
    <div class="cmp-cols"></div>
    <section class="geo-cmp">
      <h3>${t('幾何比較')}</h3>
      <div class="geo-pick"><label>A <select data-geo="0"></select></label><label>B <select data-geo="1"></select></label></div>
      <div class="geo-body"></div>
    </section></div>`;
  document.body.append(dlg);
  let geoSel = null; // [{bikeId, sizeLabel}, {…}]

  dlg.querySelector('.cmp-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
    const apply = e.target.closest('[data-apply]');
    if (apply) {
      const x = columns()[+apply.dataset.apply];
      setState({ bikeId: x.bikeId, sizeLabel: x.sizeLabel, build: { ...x.build }, tireWidth: x.tireWidth, colorIndex: x.colorIndex, finishId: x.finishId });
      dlg.close();
    }
  });
  dlg.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-geo]');
    if (!sel) return;
    const [bikeId, sizeLabel] = sel.value.split('|');
    geoSel[+sel.dataset.geo] = { bikeId, sizeLabel };
    loadBike(bikeId).then(renderGeo, (e) => showToastError(t('無法載入車款：{msg}', { msg: e.message }))); // 其他車款的幾何要先載入
  });

  /** 有 2 組 → A vs B；只有 1 組 → 已存 vs 目前 */
  const columns = () => {
    const s = getState();
    return s.saved.length >= 2 ? s.saved.slice(0, 2) : [...s.saved, { ...snapshot(s), current: true }];
  };

  function render() {
    const cols = columns();
    const sums = cols.map((c) => computeSummary(c));
    const [a, b] = sums;
    const delta = b && a ? `<div class="cmp-delta mono">
        <div><span class="sum-label">${t('價差（B − A）')}</span><b class="${b.price > a.price ? 'up' : 'down'}">${b.price === a.price ? '±0' : moneyDelta(b.price - a.price)}</b></div>
        <div><span class="sum-label">${t('重量差')}</span><b class="${b.weight > a.weight ? 'up' : 'down'}">${signed(b.weight - a.weight, ' g')}</b></div>
        ${Object.keys(STAT_LABELS).map((k) => `<div><span class="sum-label">${STAT_LABELS[k]}</span><b>${signed(b.stats[k] - a.stats[k])}</b></div>`).join('')}
      </div>` : '';
    dlg.querySelector('.cmp-cols').innerHTML = `<div class="cmp-grid">${sums.map((sum, i) => {
      const c = cols[i];
      const color = sum.bike.colors[c.colorIndex];
      const finish = DATA.finishes.find((f) => f.id === c.finishId);
      return `<article class="cmp-col">
        <div class="cmp-tag">${c.current ? t('目前組合') : 'AB'[i]}</div>
        <div class="brand">${sum.bike.brand}</div><h4>${sum.bike.model} · ${sum.size.label}</h4>
        <div class="cmp-color"><span class="swatch-mini" style="--c1:${color.primary};--c2:${color.secondary}"></span>${finish.usesColor ? color.name : finish.name}</div>
        <div class="cmp-price mono">${NT(sum.price)}</div><div class="mono muted">${kg(sum.weight)}</div>
        <div class="sum-stats">${Object.entries(sum.stats).map(([k, v]) => `<div class="stat"><span class="stat-label">${STAT_LABELS[k]}</span><span class="stat-bar"><i style="width:${v * 10}%"></i></span><span class="stat-val mono">${v}</span></div>`).join('')}</div>
        <ul class="cmp-parts">${sum.items.map((x) => `<li><span>${x.category.name}</span>${x.part?.name ?? '—'}${x.category.id === 'tires' ? ` ${c.tireWidth}c` : ''}</li>`).join('')}</ul>
        ${c.current ? '' : `<button class="rec-btn" data-apply="${i}">${t('套用此組合')}</button>`}
      </article>`;
    }).join('')}</div>${delta}`;

    if (!geoSel) {
      geoSel = cols.map((c) => ({ bikeId: c.bikeId, sizeLabel: c.sizeLabel }));
      if (geoSel.length < 2 || (geoSel[0].bikeId === geoSel[1].bikeId && geoSel[0].sizeLabel === geoSel[1].sizeLabel)) {
        const bk = bikeById(geoSel[0].bikeId), i = bk.sizes.findIndex((z) => z.label === geoSel[0].sizeLabel);
        geoSel[1] = { bikeId: bk.id, sizeLabel: (bk.sizes[i + 1] ?? bk.sizes[i - 1]).label }; // 同一組 → B 預設相鄰尺寸
      }
    }
    const opts = DATA.index.flatMap((bk) => bk.sizes.map((z) => `<option value="${esc(bk.id)}|${esc(z)}">${esc(bk.model)} · ${esc(z)}</option>`)).join('');
    dlg.querySelectorAll('[data-geo]').forEach((sel, i) => { sel.innerHTML = opts; sel.value = `${geoSel[i].bikeId}|${geoSel[i].sizeLabel}`; });
    renderGeo();
  }

  function renderGeo() {
    const picks = geoSel.map((g) => { const bike = bikeById(g.bikeId); return { bike, size: sizeOf(bike, g.sizeLabel) }; });
    dlg.querySelector('.geo-body').innerHTML = geoChart(picks) + geoTable(picks);
  }

  return {
    open() { geoSel = null; render(); dlg.showModal(); },
    isOpen: () => dlg.open,
    render,
  };
}

/** Stack(y) / Reach(x) 散點圖：畫出涉及車款的所有尺寸，標示 A、B */
function geoChart(picks) {
  const W = 860, H = 300, pad = { l: 48, r: 20, t: 22, b: 36 };
  const bikes = [...new Map(picks.map((p) => [p.bike.id, p.bike])).values()];
  const all = bikes.flatMap((b) => b.sizes.map((s) => s.geometry));
  const rx = [Math.min(...all.map((g) => g.reach)) - 8, Math.max(...all.map((g) => g.reach)) + 8];
  const ry = [Math.min(...all.map((g) => g.stack)) - 12, Math.max(...all.map((g) => g.stack)) + 12];
  const X = (v) => pad.l + ((v - rx[0]) / (rx[1] - rx[0])) * (W - pad.l - pad.r);
  const Y = (v) => H - pad.b - ((v - ry[0]) / (ry[1] - ry[0])) * (H - pad.t - pad.b);
  const ticks = (lo, hi, step) => { const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v); return out; };
  const series = ['var(--accent)', 'var(--text)'];
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="geo-chart" role="img" aria-label="${t('Stack Reach 比較圖')}">`;
  svg += ticks(rx[0], rx[1], 10).map((v) => `<line x1="${X(v)}" x2="${X(v)}" y1="${pad.t}" y2="${H - pad.b}" class="grid"/><text x="${X(v)}" y="${H - pad.b + 14}" class="tick" text-anchor="middle">${v}</text>`).join('');
  svg += ticks(ry[0], ry[1], 20).map((v) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${pad.l - 6}" y="${Y(v) + 3}" class="tick" text-anchor="end">${v}</text>`).join('');
  svg += `<text x="${W - pad.r}" y="${H - 4}" class="axis" text-anchor="end">Reach (mm) →</text><text x="${pad.l}" y="${pad.t - 2}" class="axis">↑ Stack (mm)</text>`;
  bikes.forEach((b, i) => {
    const col = series[i];
    svg += `<polyline points="${b.sizes.map((s) => `${X(s.geometry.reach)},${Y(s.geometry.stack)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="1.5" opacity=".45"/>`;
    svg += b.sizes.map((s) => `<circle cx="${X(s.geometry.reach)}" cy="${Y(s.geometry.stack)}" r="3" fill="${col}" opacity=".45"><title>${b.model} ${s.label}：${s.geometry.stack} / ${s.geometry.reach}</title></circle>`).join('');
  });
  picks.forEach((p, i) => {
    const col = series[bikes.indexOf(p.bike)];
    const x = X(p.size.geometry.reach), y = Y(p.size.geometry.stack);
    svg += `<circle cx="${x}" cy="${y}" r="7" fill="var(--surface)" stroke="${col}" stroke-width="2.5"/><text x="${x + 10}" y="${y + (i ? 14 : -8)}" class="pt-label" fill="${col}">${'AB'[i]} · ${p.size.label}</text>`;
  });
  svg += '</svg>';
  const legend = bikes.map((b, i) => `<span><i style="background:${series[i]}"></i>${b.model}</span>`).join('');
  return `<div class="geo-legend">${legend}</div>${svg}`;
}

const GEO_ROWS = [['stack', 'Stack', 'mm'], ['reach', 'Reach', 'mm'], ['headAngle', t('頭管角'), '°'], ['seatAngle', t('座管角'), '°'], ['topTube', t('有效上管'), 'mm'], ['seatTube', t('座管長'), 'mm'], ['headTube', t('頭管長'), 'mm'], ['chainstay', t('後下叉'), 'mm'], ['wheelbase', t('軸距'), 'mm'], ['bbDrop', 'BB Drop', 'mm'], ['forkRake', t('前叉偏移'), 'mm']];
function geoTable([a, b]) {
  return `<table class="geo-table mono"><thead><tr><th></th><th>A · ${a.bike.model} ${a.size.label}</th><th>B · ${b.bike.model} ${b.size.label}</th><th>B − A</th></tr></thead><tbody>${GEO_ROWS.map(([k, label, u]) => {
    const d = +(b.size.geometry[k] - a.size.geometry[k]).toFixed(2);
    return `<tr><th>${label}</th><td>${a.size.geometry[k]}${u}</td><td>${b.size.geometry[k]}${u}</td><td class="${d ? 'hl' : 'muted'}">${d > 0 ? '+' : ''}${d}${u}</td></tr>`;
  }).join('')}</tbody></table>`;
}
