// 組合總覽：大圖、價格重量、指標＋參考數據、「想提升哪一項」的換件建議、價格明細，以及 IG 貼文風格的分享圖卡
import { DATA, mainStore, computeSummary, partById, blockReason, widthBlockReason, encodeHash } from '../state.js';
import { priceRows } from './summary.js';

const STAT_LABELS = { aero: '空力', comfort: '舒適', climbing: '爬坡', efficiency: '效率' };
const STAT_HINT = {
  aero: '騎快時受風阻影響的程度：深框輪、空力把、窄胎會加分',
  comfort: '長時間騎乘的舒適度：寬胎、一般把手、減壓坐墊會加分',
  climbing: '上坡的輕快程度：整車越輕、齒比越輕越有利',
  efficiency: '傳動與滾動阻力造成的損耗：陶瓷培林、加大導輪、打蠟鏈條、TPU 內胎或無內胎會加分',
};
const NT = (n) => 'NT$ ' + Math.round(n).toLocaleString('en-US');
const signed = (n, unit = '') => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(Math.round(n)).toLocaleString('en-US') + unit;
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 參考數據：從零件規格算出，和指標一起看比較有感 */
function refStats(sum, s) {
  const g0 = partById(s.build.groupset)?.visual, wh = partById(s.build.wheels)?.visual;
  const gs = g0 && { ...g0, chainrings: partById(s.build.chainring)?.visual?.rings ?? g0.chainrings, cassette: partById(s.build.cassette)?.visual?.range ?? g0.cassette };
  const rows = [['整車重量', (sum.weight / 1000).toFixed(2) + ' kg']];
  if (gs) {
    rows.push(['最輕齒比（爬坡）', `${gs.chainrings.at(-1)}/${gs.cassette[1]} = ${(gs.chainrings.at(-1) / gs.cassette[1]).toFixed(2)}`]);
    rows.push(['最重齒比（極速）', `${gs.chainrings[0]}/${gs.cassette[0]} = ${(gs.chainrings[0] / gs.cassette[0]).toFixed(2)}`]);
  }
  if (wh) rows.push(['輪組框高', `${wh.rimDepth} mm${wh.rearDisc ? '（後碟輪）' : ''}`]);
  rows.push(['輪胎寬度', `${s.tireWidth}c`], ['Stack / Reach', `${sum.size.geometry.stack} / ${sum.size.geometry.reach} mm`], ['座管角', `${sum.size.geometry.seatAngle}°`]);
  return rows;
}

/** 想提升某項指標 → 列出相容、會加分的換件（含輪胎寬度），依加分多寡、再依價差排序 */
export function recommendations(s, stat) {
  const sum = computeSummary(s);
  const out = [];
  for (const c of DATA.categories) {
    const cur = partById(s.build[c.id]);
    for (const p of DATA.parts.filter((x) => x.category === c.id && x.id !== cur?.id)) {
      if (blockReason(sum.bike, s.build, c.id, p.id)) continue;
      const d = (p.effect?.[stat] ?? 0) - (cur?.effect?.[stat] ?? 0);
      if (d <= 0) continue;
      const side = Object.keys(STAT_LABELS).filter((k) => k !== stat).map((k) => [k, (p.effect?.[k] ?? 0) - (cur?.effect?.[k] ?? 0)]).filter(([, v]) => v);
      out.push({ label: `${c.name}：${p.name}`, d, dPrice: p.price - (cur?.price ?? 0), side, patch: { build: { ...s.build, [c.id]: p.id } } });
    }
  }
  const curW = DATA.tireWidths.find((w) => w.width === s.tireWidth);
  for (const w of DATA.tireWidths) {
    if (w.width === s.tireWidth || widthBlockReason(sum.bike, w.width)) continue;
    const d = (w.effect[stat] ?? 0) - (curW?.effect[stat] ?? 0);
    if (d <= 0) continue;
    const side = Object.keys(STAT_LABELS).filter((k) => k !== stat).map((k) => [k, (w.effect[k] ?? 0) - (curW?.effect[k] ?? 0)]).filter(([, v]) => v);
    out.push({ label: `輪胎寬度改成 ${w.name}`, d, dPrice: 0, side, patch: { tireWidth: w.width } });
  }
  return { atMax: sum.stats[stat] >= 10, list: out.sort((a, b) => b.d - a.d || a.dPrice - b.dPrice).slice(0, 5) };
}

/* ---------- IG 貼文圖卡（1080 × 1350，4:5） ---------- */
async function drawCard(sum, s, img) {
  await document.fonts?.ready;
  const W = 1080, H = 1350, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const col = (v, d) => css.getPropertyValue(v).trim() || d;
  const bg = col('--bg', '#ECEAE6'), text = col('--text', '#1A1A1A'), muted = col('--muted', '#6B6862'), accent = col('--accent', '#FF5A1F'), line = col('--line', '#D6D3CD');
  const head = "'Archivo', system-ui, sans-serif", mono = "'IBM Plex Mono', ui-monospace, monospace";
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  // 頂部：Logo＋標語
  g.fillStyle = text; g.font = `800 40px ${head}`; g.textBaseline = 'alphabetic';
  g.fillText('Bike', 64, 92); const bw = g.measureText('Bike').width;
  g.fillStyle = accent; g.fillText('Lab', 64 + bw, 92);
  g.fillStyle = muted; g.font = `500 22px ${mono}`; g.textAlign = 'right'; g.fillText('MY DREAM BUILD', W - 64, 90); g.textAlign = 'left';
  // 車子大圖（裁掉透明邊，等比置中）
  if (img) {
    const box = { x: 0, y: 120, w: W, h: 620 };
    const r = Math.min(box.w / img.width, box.h / img.height) * 1.08;
    const iw = img.width * r, ih = img.height * r;
    g.drawImage(img, box.x + (box.w - iw) / 2, box.y + (box.h - ih) / 2, iw, ih);
  }
  // 車名
  let y = 790;
  g.fillStyle = muted; g.font = `500 24px ${mono}`; g.fillText(sum.bike.brand.toUpperCase(), 64, y);
  g.fillStyle = text; g.font = `800 76px ${head}`; g.fillText(sum.bike.model, 64, y + 76);
  const color = sum.bike.colors[s.colorIndex] ?? sum.bike.colors[0];
  const finish = DATA.finishes.find((f) => f.id === s.finishId);
  g.fillStyle = muted; g.font = `400 26px ${head}`; g.fillText(`尺寸 ${sum.size.label} · ${finish?.usesColor ? color.name : finish?.name ?? ''}`, 64, y + 120);
  // 價格／重量
  y += 190;
  g.fillStyle = text; g.font = `600 60px ${mono}`; g.fillText(NT(sum.price), 64, y);
  g.fillStyle = muted; g.font = `500 30px ${mono}`; g.textAlign = 'right'; g.fillText((sum.weight / 1000).toFixed(2) + ' kg', W - 64, y); g.textAlign = 'left';
  // 指標
  y += 50;
  Object.entries(sum.stats).forEach(([k, v], i) => {
    const yy = y + i * 46;
    g.fillStyle = text; g.font = `600 26px ${head}`; g.fillText(STAT_LABELS[k], 64, yy + 20);
    g.fillStyle = line; roundRect(g, 150, yy + 6, 760, 16, 8); g.fill();
    g.fillStyle = accent; roundRect(g, 150, yy + 6, Math.max(16, 760 * v / 10), 16, 8); g.fill();
    g.fillStyle = text; g.font = `600 26px ${mono}`; g.textAlign = 'right'; g.fillText(String(v), W - 64, yy + 22); g.textAlign = 'left';
  });
  // 零件（兩欄）
  y += Object.keys(sum.stats).length * 46 + 26;
  g.strokeStyle = line; g.lineWidth = 2; g.beginPath(); g.moveTo(64, y - 30); g.lineTo(W - 64, y - 30); g.stroke();
  const items = sum.items.filter((x) => x.part && x.price > 0);
  items.forEach((x, i) => {
    const cx = 64 + (i % 2) * 488, cy = y + Math.floor(i / 2) * 44;
    g.fillStyle = muted; g.font = `500 20px ${head}`; g.fillText(x.category.name, cx, cy);
    g.fillStyle = text; g.font = `600 22px ${head}`; g.fillText(fit(g, x.part.name, 400), cx + 60, cy);
  });
  g.fillStyle = muted; g.font = `400 18px ${head}`; g.fillText('價格為參考值 · 用 BikeLab 組出你的車', 64, H - 40);
  return c;
}
const roundRect = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const fit = (g, t, max) => { if (g.measureText(t).width <= max) return t; while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1); return t + '…'; };
const loadImg = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });

/**
 * @param capture () => dataURL：目前車子的 3D 截圖（main.js 提供）
 */
export function createOverview({ capture, store = mainStore }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'ov-dialog';
  dlg.innerHTML = `<div class="ov-wrap">
    <header class="cmp-header"><h2>組合總覽</h2><div class="ov-actions"><button class="ov-share rec-btn">分享圖卡</button><button class="cmp-close" aria-label="關閉">×</button></div></header>
    <div class="ov-top">
      <div class="ov-shot"><img alt="目前組合的 3D 預覽"></div>
      <div class="ov-info"></div>
    </div>
    <section class="ov-rec"><h3>想提升哪一項？</h3><div class="ov-rec-tabs" role="tablist"></div><p class="ov-rec-hint muted"></p><ul class="ov-rec-list"></ul></section>
    <section class="ov-parts"><h3>價格明細</h3><ul class="price-list"></ul></section>
    <section class="ov-card" hidden>
      <h3>分享圖卡 <span class="muted">（1080 × 1350，適合 IG 貼文）</span></h3>
      <div class="ov-card-body"><img class="ov-card-img" alt="分享圖卡預覽"><div class="ov-card-btns">
        <button class="rec-btn" data-act="share">分享…</button><button class="cmp-add" data-act="download">下載圖片</button><button class="cmp-add" data-act="link">複製組合連結</button></div></div>
    </section></div>`;
  document.body.append(dlg);
  let stat = 'aero', cardBlob = null, shot = '';

  const render = () => {
    const s = store.get(), sum = computeSummary(s);
    if (!sum) return;
    const color = sum.bike.colors[s.colorIndex] ?? sum.bike.colors[0];
    const finish = DATA.finishes.find((f) => f.id === s.finishId);
    dlg.querySelector('.ov-info').innerHTML = `
      <span class="brand">${esc(sum.bike.brand)}</span><h3 class="ov-model">${esc(sum.bike.model)}</h3>
      <div class="muted">尺寸 ${esc(sum.size.label)} · ${esc(finish?.usesColor ? color.name : finish?.name ?? '')}</div>
      <div class="ov-price mono">${NT(sum.price)}</div>
      <div class="sum-stats">${Object.entries(sum.stats).map(([k, v]) => `<div class="stat"><span class="stat-label">${STAT_LABELS[k]}</span><span class="stat-bar"><i style="width:${v * 10}%"></i></span><span class="stat-val mono">${v}</span></div>`).join('')}</div>
      <dl class="ov-ref">${refStats(sum, s).map(([k, v]) => `<dt>${k}</dt><dd class="mono">${v}</dd>`).join('')}</dl>`;
    dlg.querySelector('.ov-rec-tabs').innerHTML = Object.entries(STAT_LABELS).map(([k, l]) => `<button role="tab" class="kind-tab ${k === stat ? 'active' : ''}" aria-selected="${k === stat}" data-stat="${k}">${l} <span class="mono">${sum.stats[k]}</span></button>`).join('');
    dlg.querySelector('.ov-rec-hint').textContent = STAT_HINT[stat];
    const rec = recommendations(s, stat);
    dlg.querySelector('.ov-rec-list').innerHTML = rec.atMax ? `<li class="muted">${STAT_LABELS[stat]}已經是滿分 10。</li>`
      : rec.list.length ? rec.list.map((r, i) => `<li><div class="ov-rec-main"><b>${esc(r.label)}</b>
          <span class="mono"><em class="good">${STAT_LABELS[stat]} +${r.d}</em>${r.side.map(([k, v]) => ` · <em class="${v > 0 ? 'good' : 'bad'}">${STAT_LABELS[k]} ${v > 0 ? '+' : '−'}${Math.abs(v)}</em>`).join('')} · ${signed(r.dPrice)}${r.dPrice ? '' : ''}</span></div>
          <button class="cmp-add" data-apply="${i}">換上</button></li>`).join('')
      : `<li class="muted">目前的車架與組合已經沒有能再提升${STAT_LABELS[stat]}的相容零件。</li>`;
    dlg.querySelector('.ov-rec-list').dataset.stat = stat;
    dlg.querySelector('.price-list').innerHTML = priceRows(sum, s);
  };
  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg || e.target.closest('.cmp-close')) { dlg.close(); return; }
    const t = e.target.closest('[data-stat]');
    if (t) { stat = t.dataset.stat; render(); return; }
    const a = e.target.closest('[data-apply]');
    if (a) {
      const r = recommendations(store.get(), stat).list[+a.dataset.apply];
      if (r) { store.set(r.patch); setTimeout(() => { shot = capture(); dlg.querySelector('.ov-shot img').src = shot; }, 50); }
      return;
    }
    if (e.target.closest('.ov-share')) { await makeCard(); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    const s = store.get(), name = `bikelab-${s.bikeId}.png`;
    if (act === 'download' && cardBlob) { const u = URL.createObjectURL(cardBlob); const l = Object.assign(document.createElement('a'), { href: u, download: name }); l.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
    if (act === 'share' && cardBlob) {
      const file = new File([cardBlob], name, { type: 'image/png' });
      const url = location.href.split('#')[0] + encodeHash(s);
      if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'BikeLab 組合', text: url }); } catch {} }
      else dlg.querySelector('[data-act="download"]').click(); // 不支援分享檔案的瀏覽器：直接下載
    }
    if (act === 'link') {
      const btn = e.target.closest('[data-act]'), url = location.href.split('#')[0] + encodeHash(s);
      try { await navigator.clipboard.writeText(url); btn.textContent = '已複製'; } catch { prompt('複製這個連結：', url); }
      setTimeout(() => { btn.textContent = '複製組合連結'; }, 1500);
    }
  });
  async function makeCard() {
    const s = store.get(), sum = computeSummary(s);
    const canvas = await drawCard(sum, s, await loadImg(shot || capture()));
    cardBlob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const sec = dlg.querySelector('.ov-card');
    sec.hidden = false;
    dlg.querySelector('.ov-card-img').src = canvas.toDataURL('image/png');
    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  store.subscribe(() => { if (dlg.open) render(); });
  return {
    open() {
      shot = capture();
      dlg.querySelector('.ov-shot img').src = shot;
      dlg.querySelector('.ov-card').hidden = true;
      const st = computeSummary(store.get())?.stats ?? {};
      stat = Object.keys(STAT_LABELS).sort((a, b) => st[a] - st[b])[0]; // 預設看目前最弱的那一項
      render();
      dlg.showModal();
    },
  };
}
