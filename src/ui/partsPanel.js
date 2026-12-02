import { DATA, mainStore, bikeById, partById, partWeight, blockReason, widthBlockReason, autoFix, computeSummary } from '../state.js';

const STAT_NAMES = { aero: '空力', comfort: '舒適', climbing: '爬坡', efficiency: '效率' };
/** 換上這個零件後各指標的實際變化（用換上後的總結算，含 0–10 上下限與連動自動換掉的零件） */
function statDelta(s, bike, base, patch) {
  const next = computeSummary({ ...s, ...patch, build: patch.build ? autoFix(bike, patch.build) : s.build });
  return Object.keys(STAT_NAMES).map((k) => [k, (next.stats[k] ?? 0) - (base.stats[k] ?? 0)]).filter(([, d]) => d);
}
const fxHtml = (d) => d.length ? `<span class="pr-fx">${d.map(([k, v]) => `<em class="${v > 0 ? 'good' : 'bad'}">${STAT_NAMES[k]} ${v > 0 ? '+' : '−'}${Math.abs(v)}</em>`).join('')}</span>` : '<span class="pr-fx muted">指標不變</span>';

const fmtPrice = (n) => `${n < 0 ? '−' : '+'}NT$ ${Math.abs(n).toLocaleString('en-US')}`;
const fmtGram = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n)} g`;

/** 每類零件的規格副標（齒數、框高…） */
function specLine(part) {
  const v = part.visual;
  switch (part.category) {
    case 'groupset': return `大盤 ${v.chainrings.join('/')}T · 飛輪 ${v.cassette[0]}-${v.cassette[1]}T · ${v.speeds} 速`;
    case 'wheels': return `框高 ${v.rimDepth}mm · ${v.material === 'carbon' ? '碳纖維' : '鋁合金'} · ${v.rearDisc ? '後輪全封閉碟輪' : `${v.spokes} 輻條`}${part.spec ? ` · ${part.spec}` : ''}`;
    case 'cockpit': return v.type === 'tt' ? `${part.spec ?? ''} · 墊高 ${v.riserHeight}mm` : v.clip ? part.spec : `把寬 ${v.barWidth}mm · 龍頭 ${v.stemLength}mm`;
    case 'tires': return `${v.tread === 'slick' ? '光頭' : '細紋'}胎面 · ${v.sidewall === 'tan' ? '黃皮' : '黑色'}胎側 · ${part.sizes.map((s) => s.width).join('/')}c · 價格為前後一對`;
    case 'saddle': return `長 ${v.length}mm · 寬 ${v.width}mm`;
    case 'pedals': return v.style === 'none' ? '整車售價通常不含卡踏' : `${{ shimano: 'SPD-SL 系統（黃色扣片）', look: 'Look Keo 系統（灰色扣片）', speedplay: 'Speedplay 四孔扣片' }[v.style]}${v.pod ? ' · 內建功率計' : ''}`;
    case 'computer': return v.brand === 'none' ? '整車通常不含車表' : `${v.screen} 吋螢幕 · ${{ side: '側邊按鍵', front: '正面按鍵', bottom: '下方按鍵', frontbottom: '正面＋下方按鍵' }[v.buttons] ?? ''} · 前伸式車表座`;
    default: return part.spec ?? '';
  }
}

/** @returns { focusCategory(cat) }：打開指定分類（其他收合）、捲到可見處並短暫標示 */
export function initPartsPanel(root, store = mainStore) {
  root.querySelector('.placeholder')?.remove();
  const wrap = document.createElement('div');
  wrap.className = 'parts-list';
  root.append(wrap);

  // 分組：主要零件直接列出；性能 / Fit / 煞車輪胎 / 配件 收在可展開的群組裡（預設收合，面板不會太長）
  const groupEls = {};
  for (const gr of DATA.groups ?? [{ id: 'main', open: true }]) {
    if (gr.id === 'main') { groupEls.main = wrap; continue; }
    const gd = document.createElement('details');
    gd.className = 'part-group';
    gd.dataset.group = gr.id;
    gd.innerHTML = `<summary><span>${gr.name}</span><span class="pg-count"></span></summary><div class="pg-body"></div>`;
    wrap.append(gd);
    groupEls[gr.id] = gd.querySelector('.pg-body');
  }
  const sections = DATA.categories.map((cat, i) => {
    const d = document.createElement('details');
    d.className = 'acc';
    d.dataset.cat = cat.id;
    d.open = i < 2;
    d.innerHTML = `<summary><span class="acc-title">${cat.name}</span><span class="acc-current"></span></summary>
      ${cat.id === 'tires' ? '<div class="width-row" role="group" aria-label="輪胎寬度"></div>' : ''}
      <div class="acc-body"></div>`;
    (groupEls[cat.group] ?? wrap).append(d);
    return d;
  });
  // 群組放在主要零件之後
  wrap.querySelectorAll('.part-group').forEach((gd) => wrap.append(gd));

  wrap.addEventListener('click', (e) => {
    const row = e.target.closest('.part-row');
    const w = e.target.closest('[data-width]');
    const s = store.get();
    if (row && !row.disabled) store.set({ build: autoFix(bikeById(s.bikeId), { ...s.build, [row.dataset.cat]: row.dataset.id }) });
    if (w && !w.disabled) store.set({ tireWidth: +w.dataset.width });
  });

  const render = (s) => {
    const bike = bikeById(s.bikeId);
    if (!bike) return;
    const base = computeSummary(s);
    for (const sec of sections) {
      const cat = sec.dataset.cat;
      const cur = partById(s.build[cat]);
      sec.querySelector('.acc-current').textContent = cur ? cur.name + (cat === 'tires' ? ` · ${s.tireWidth}c` : '') : '';

      if (cat === 'tires') {
        sec.querySelector('.width-row').innerHTML = DATA.tireWidths.map((tw) => {
          const reason = widthBlockReason(bike, tw.width);
          const d = tw.width === s.tireWidth || reason ? [] : statDelta(s, bike, base, { tireWidth: tw.width });
          const tip = reason || (d.length ? d.map(([k, v]) => `${STAT_NAMES[k]} ${v > 0 ? '+' : '−'}${Math.abs(v)}`).join('、') : '');
          return `<button class="chip ${tw.width === s.tireWidth ? 'active' : ''}" data-width="${tw.width}" ${reason ? 'disabled' : ''} ${tip ? `title="${tip}"` : ''}>${tw.name}${d.length ? `<span class="chip-fx">${d.map(([k, v]) => `${STAT_NAMES[k][0]}${v > 0 ? '+' : '−'}${Math.abs(v)}`).join(' ')}</span>` : ''}</button>`;
        }).join('') + (widthBlockReason(bike, 30) ? `<span class="width-note">${widthBlockReason(bike, 30)}</span>` : '');
      }

      sec.querySelector('.acc-body').innerHTML = DATA.parts.filter((p) => p.category === cat).sort((a, b) => b.price - a.price).map((part) => { // 最貴的排最上面
        const selected = part.id === s.build[cat];
        const reason = selected ? null : blockReason(bike, s.build, cat, part.id);
        const dp = part.price - (cur?.price ?? 0);
        const dw = partWeight(part, s.tireWidth) - (cur ? partWeight(cur, s.tireWidth) : 0);
        const diff = selected
          ? `<span class="pr-sel">已選 · NT$ ${part.price.toLocaleString('en-US')}</span><span>${partWeight(part, s.tireWidth)} g</span>`
          : `<span class="${dp > 0 ? 'up' : 'down'}">${dp === 0 ? '±NT$ 0' : fmtPrice(dp)}</span><span class="${dw > 0 ? 'up' : 'down'}">${dw === 0 ? '±0 g' : fmtGram(dw)}</span>`;
        return `<button class="part-row ${selected ? 'active' : ''}" data-cat="${cat}" data-id="${part.id}" ${reason ? 'disabled' : ''} aria-pressed="${selected}">
          <span class="pr-main"><span class="pr-name">${part.name}</span><span class="pr-sub">${specLine(part)}</span>${selected || reason ? '' : fxHtml(statDelta(s, bike, base, { build: { ...s.build, [cat]: part.id } }))}${part.priceRef ? `<span class="pr-ref">${part.price ? `NT$ ${part.price.toLocaleString('en-US')} · ` : ''}${part.priceRef}</span>` : ''}${reason ? `<span class="pr-reason">${reason}</span>` : ''}</span>
          <span class="pr-diff mono">${diff}</span></button>`;
      }).join('');
    }
  };
  const renderGroups = (st) => {
    wrap.querySelectorAll('.part-group').forEach((gd) => {
      const cats = DATA.categories.filter((c) => c.group === gd.dataset.group);
      const changed = cats.filter((c) => { const pt = partById(st.build[c.id]); return pt && !pt.default && pt.price > 0; }).length;
      gd.querySelector('.pg-count').textContent = changed ? `已改 ${changed} 項` : `${cats.length} 類`;
    });
  };
  store.subscribe(render);
  store.subscribe(renderGroups);
  render(store.get());
  renderGroups(store.get());

  const focusCategory = (cat) => {
    for (const sec of sections) {
      const on = sec.dataset.cat === cat;
      sec.open = on;
      sec.classList.toggle('acc-focus', on);
    }
    const target = sections.find((x) => x.dataset.cat === cat);
    const pg = target?.closest('.part-group');
    if (pg) pg.open = true;
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  return { focusCategory, render: () => render(store.get()) };
}
