// 組合總覽：大圖、價格重量、指標＋參考數據、「想提升哪一項」的換件建議、價格明細，以及 IG 貼文風格的分享圖卡
import { DATA, mainStore, computeSummary, partById, rimDepthLabel, blockReason, widthBlockReason, encodeHash, bikePatch, makeQR } from '../state.js';
import { shareLink } from './toast.js';
import { priceRows } from './summary.js';
import { t } from '../i18n.js';
import { money, moneyDelta, currency, RATE_CREDIT } from '../currency.js';

const STAT_LABELS = { aero: t('空力'), comfort: t('舒適'), climbing: t('爬坡'), efficiency: t('效率') };
const STAT_HINT = {
  aero: t('騎快時受風阻影響的程度：深框輪、空力把、窄胎會加分'),
  comfort: t('長時間騎乘的舒適度：寬胎、一般把手、減壓坐墊會加分'),
  climbing: t('上坡的輕快程度：整車越輕、齒比越輕越有利'),
  efficiency: t('傳動與滾動阻力造成的損耗：陶瓷培林、加大導輪、打蠟鏈條、TPU 內胎或無內胎會加分'),
};
const NT = money;
const signedMoney = (n) => (n ? moneyDelta(n) : '±' + money(0));
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 參考數據：從零件規格算出，和指標一起看比較有感 */
function refStats(sum, s) {
  const g0 = partById(s.build.groupset)?.visual, wh = partById(s.build.wheels)?.visual;
  const gs = g0 && { ...g0, chainrings: partById(s.build.chainring)?.visual?.rings ?? g0.chainrings, cassette: partById(s.build.cassette)?.visual?.range ?? g0.cassette };
  const rows = [[t('整車重量'), (sum.weight / 1000).toFixed(2) + ' kg']];
  if (gs) {
    rows.push([t('最輕齒比（爬坡）'), `${gs.chainrings.at(-1)}/${gs.cassette[1]} = ${(gs.chainrings.at(-1) / gs.cassette[1]).toFixed(2)}`]);
    rows.push([t('最重齒比（極速）'), `${gs.chainrings[0]}/${gs.cassette[0]} = ${(gs.chainrings[0] / gs.cassette[0]).toFixed(2)}`]);
  }
  if (wh) rows.push([t('輪組框高'), `${rimDepthLabel(wh)} mm${wh.rearDisc ? t('（後碟輪）') : ''}`]);
  rows.push([t('輪胎寬度'), `${s.tireWidth}c`], ['Stack / Reach', `${sum.size.geometry.stack} / ${sum.size.geometry.reach} mm`], [t('座管角'), `${sum.size.geometry.seatAngle}°`]);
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
      out.push({ label: t('{cat}：{part}', { cat: c.name, part: p.name }), d, dPrice: p.price - (cur?.price ?? 0), side, patch: { build: { ...s.build, [c.id]: p.id } } });
    }
  }
  const curW = DATA.tireWidths.find((w) => w.width === s.tireWidth);
  for (const w of DATA.tireWidths) {
    if (w.width === s.tireWidth || widthBlockReason(sum.bike, w.width)) continue;
    const d = (w.effect[stat] ?? 0) - (curW?.effect[stat] ?? 0);
    if (d <= 0) continue;
    const side = Object.keys(STAT_LABELS).filter((k) => k !== stat).map((k) => [k, (w.effect[k] ?? 0) - (curW?.effect[k] ?? 0)]).filter(([, v]) => v);
    out.push({ label: t('輪胎寬度改成 {w}', { w: w.name }), d, dPrice: 0, side, patch: { tireWidth: w.width } });
  }
  return { atMax: sum.stats[stat] >= 10, list: out.sort((a, b) => b.d - a.d || a.dPrice - b.dPrice).slice(0, 5) };
}

/* ---------- 分享圖卡 ----------
 * 尺寸：post（IG 貼文 1080×1350）、story（IG 限時動態 1080×1920）、landscape（橫式 1200×630）、transparent（只有車、透明背景 PNG）
 * 一律不畫卡鞋；右下角 QR code（掃描開啟同一個組合，前端自己產生）；底部小字「非官方・價格為參考值・網址」
 * 零件：最多 6 項「和原廠不同」的零件；沒有改裝就列主要 4 項；文字太長自動換行／縮小字級，不截斷 */
export const CARD_FORMATS = {
  post: { w: 1080, h: 1350, label: t('IG 貼文') },
  story: { w: 1080, h: 1920, label: t('IG 限時動態') },
  landscape: { w: 1200, h: 630, label: t('橫式') },
  transparent: { w: 0, h: 0, label: t('透明背景 PNG') },
};
const MAIN_CATS = ['groupset', 'wheels', 'tires', 'cockpit'];

/** 卡片要列的零件：和原廠不同的（最多 6 項）；沒有改裝 → 主要 4 項 */
export function cardParts(sum, s) {
  const stock = bikePatch(s.bikeId)?.build ?? {};
  const label = (x) => x.part.name + (x.category.id === 'tires' ? ` · ${s.tireWidth}c` : '');
  const changed = sum.items.filter((x) => x.part && x.part.id !== stock[x.category.id] && !x.part.generic);
  const pick = changed.length ? changed.slice(0, 6) : sum.items.filter((x) => x.part && MAIN_CATS.includes(x.category.id));
  return { changed: changed.length > 0, total: changed.length, rows: pick.map((x) => ({ cat: x.category.name, name: label(x) })) };
}

/** 透明邊裁掉（alpha ≤ 8 視為透明），回傳 canvas */
function cropAlpha(img) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const { data, width: W, height: H } = g.getImageData(0, 0, c.width, c.height);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (data[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return c;
  const pad = Math.round(W * 0.01), cx = Math.max(0, x0 - pad), cy = Math.max(0, y0 - pad), cw = Math.min(W, x1 + pad) - cx, ch = Math.min(H, y1 + pad) - cy;
  const out = document.createElement('canvas'); out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
  return out;
}

/** 文字換行（中文逐字、英文以空白斷）；超過 maxLines 就縮小字級，最小 minPx；回傳實際行數與字級 */
function wrapText(g, text, maxW, { font, px, minPx = Math.round(px * 0.72), maxLines = 2 }) {
  const lay = (size) => {
    g.font = font(size);
    const lines = [];
    let line = '';
    const tokens = text.match(/[\u2E80-\uFFFF]|[^\s\u2E80-\uFFFF]+|\s+/g) ?? [text];
    for (const tk of tokens) {
      const test = line + tk;
      if (g.measureText(test).width <= maxW || !line.trim()) { line = test; continue; }
      lines.push(line.trimEnd()); line = tk.trimStart();
    }
    if (line) lines.push(line);
    return lines;
  };
  // 先試著縮小一點（最多 15%）塞進一行，避免只剩一兩個字掉到第二行；不行再換行，最後才縮到 minPx
  for (let sz = px; sz >= Math.round(px * 0.85); sz--) { const one = lay(sz); if (one.length === 1) return { lines: one, size: sz }; }
  let size = px, lines = lay(size);
  while (lines.length > maxLines && size > minPx) { size -= 1; lines = lay(size); }
  return { lines, size };
}

function drawQR(g, url, x, y, s, { fg, bg }) {
  const q = makeQR(url, 'M');
  if (!q) return;
  const quiet = 2, n = q.size + quiet * 2, m = s / n;
  g.fillStyle = bg; roundRect(g, x, y, s, s, s * 0.06); g.fill();
  g.fillStyle = fg;
  for (let r = 0; r < q.size; r++) for (let c = 0; c < q.size; c++) if (q.modules[r][c]) g.fillRect(x + (c + quiet) * m, y + (r + quiet) * m, Math.ceil(m), Math.ceil(m));
}

async function drawCard(sum, s, car, { format = 'post', hidePrice = false, url, host }) {
  await document.fonts?.ready;
  if (format === 'transparent') return sum.bike.custom && car ? stampEstimate(car) : car;   // 只有車子（已裁邊、透明背景）；推估車款仍要標示
  if (format === 'og') return drawOgImage(car);                              // 網站預覽圖（og:image，1200×630）
  const F = CARD_FORMATS[format] ?? CARD_FORMATS.post, W = F.w, H = F.h;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const col = (v, d) => css.getPropertyValue(v).trim() || d;
  const bg = col('--bg', '#ECEAE6'), text = col('--text', '#1A1A1A'), muted = col('--muted', '#6B6862'), accent = col('--accent', '#FF5A1F'), line = col('--line', '#D6D3CD');
  const head = "'Archivo', system-ui, sans-serif", mono = "'IBM Plex Mono', ui-monospace, monospace";
  const land = format === 'landscape', story = format === 'story';
  const M = land ? 48 : 64;                                                   // 邊距
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  g.textBaseline = 'alphabetic';
  // 頂部：站名
  g.fillStyle = text; g.font = `800 ${land ? 32 : 40}px ${head}`;
  g.fillText('Bike', M, land ? 66 : 92); const bw = g.measureText('Bike').width;
  g.fillStyle = accent; g.fillText('Lab', M + bw, land ? 66 : 92);
  if (!land) { g.fillStyle = muted; g.font = `500 22px ${mono}`; g.textAlign = 'right'; g.fillText('MY DREAM BUILD', W - M, 90); g.textAlign = 'left'; }
  // 車子
  const carBox = land ? { x: 0, y: 70, w: 700, h: 470 } : story ? { x: 0, y: 140, w: W, h: 700 } : { x: 0, y: 106, w: W, h: 530 };
  if (car) {
    const r = Math.min(carBox.w * 0.94 / car.width, carBox.h * 0.94 / car.height);
    const iw = car.width * r, ih = car.height * r;
    g.drawImage(car, carBox.x + (carBox.w - iw) / 2, carBox.y + (carBox.h - ih) / 2, iw, ih);
  }
  // 文字區
  const tx = land ? 720 : M, tw = (land ? W - M : W - M) - tx;
  let y = land ? 120 : story ? 900 : 690;
  g.fillStyle = muted; g.font = `500 ${land ? 18 : 24}px ${mono}`; g.fillText(sum.bike.brand.toUpperCase(), tx, y);
  if (sum.bike.custom) {                                                     // 推估車款：品牌旁加醒目標籤
    const bx = tx + g.measureText(sum.bike.brand.toUpperCase()).width + (land ? 14 : 18);
    estPill(g, t('推估車款・非原廠資料'), bx, y, { px: land ? 15 : 20, head, accent });
  }
  const model = wrapText(g, sum.bike.model, tw, { font: (px) => `800 ${px}px ${head}`, px: land ? 50 : 76, maxLines: 1, minPx: land ? 30 : 48 });
  g.fillStyle = text; g.font = `800 ${model.size}px ${head}`; g.fillText(model.lines[0], tx, y + model.size);
  y += model.size + (land ? 30 : 44);
  const color = sum.bike.colors[s.colorIndex] ?? sum.bike.colors[0];
  const finish = DATA.finishes.find((f) => f.id === s.finishId);
  g.fillStyle = muted; g.font = `400 ${land ? 19 : 26}px ${head}`; g.fillText(t('尺寸 {s} · {c}', { s: sum.size.label, c: finish?.usesColor ? color.name : finish?.name ?? '' }), tx, y);
  // 價格／重量
  y += land ? 52 : 76;
  if (!hidePrice) { g.fillStyle = text; g.font = `600 ${land ? 40 : 60}px ${mono}`; g.fillText(NT(sum.price), tx, y); }
  g.fillStyle = muted; g.font = `500 ${land ? 22 : 30}px ${mono}`;
  if (hidePrice) { g.fillStyle = text; g.font = `600 ${land ? 32 : 46}px ${mono}`; g.fillText((sum.weight / 1000).toFixed(2) + ' kg', tx, y); }
  else { g.textAlign = 'right'; g.fillText((sum.weight / 1000).toFixed(2) + ' kg', tx + tw, y); g.textAlign = 'left'; }
  // 指標（限時動態：一欄 4 列；貼文：2×2 兩欄；橫式省略，空間給零件）
  if (!land) {
    y += story ? 50 : 40;
    const cols = story ? 1 : 2, colGap = 40, colW = (tw - colGap * (cols - 1)) / cols, rowH = story ? 42 : 40, fs = story ? 26 : 22;
    g.font = `600 ${fs}px ${head}`;
    const labW = Math.max(70, ...Object.values(STAT_LABELS).map((l) => g.measureText(l).width + 18));
    Object.entries(sum.stats).forEach(([k, v], i) => {
      const cx = tx + (i % cols) * (colW + colGap), yy = y + Math.floor(i / cols) * rowH;
      const bx = cx + labW, bw2 = colW - labW - (story ? 56 : 44);
      g.fillStyle = text; g.font = `600 ${fs}px ${head}`; g.fillText(STAT_LABELS[k], cx, yy + 20);
      g.fillStyle = line; roundRect(g, bx, yy + 6, bw2, 14, 7); g.fill();
      g.fillStyle = accent; roundRect(g, bx, yy + 6, Math.max(14, bw2 * v / 10), 14, 7); g.fill();
      g.fillStyle = text; g.font = `600 ${fs}px ${mono}`; g.textAlign = 'right'; g.fillText(String(v), cx + colW, yy + 21); g.textAlign = 'left';
    });
    y += Math.ceil(Object.keys(sum.stats).length / cols) * rowH + (story ? 34 : 30);
  } else y += 34;
  // 零件：標題＋清單（右側留給 QR code）
  const qrS = land ? 112 : story ? 210 : 176;
  const qrX = W - M - qrS, qrY = H - qrS - (land ? 44 : 62);
  const cp = cardParts(sum, s);
  g.strokeStyle = line; g.lineWidth = 2; g.beginPath(); g.moveTo(tx, y - (land ? 16 : 22)); g.lineTo(tx + tw, y - (land ? 16 : 22)); g.stroke();
  g.fillStyle = accent; g.font = `700 ${land ? 15 : 20}px ${mono}`;
  g.fillText(cp.changed ? t('和原廠不同的零件') : t('主要零件'), tx, y + (land ? 4 : 6));
  y += land ? 26 : 38;
  const listW = land ? tw : tw - qrS - 24;                                   // 貼文／限時動態：零件欄與 QR 並排
  const catPx = land ? 14 : 19, namePx = land ? 17 : 23, gap = land ? 6 : 10;
  let drawn = 0;
  for (const r of cp.rows) {
    const catW = land ? 0 : (g.font = `500 ${catPx}px ${head}`, Math.min(170, Math.max(...cp.rows.map((x) => g.measureText(x.cat).width)) + 18));
    const nameMaxW = (land ? listW : listW - catW) - (land && y + namePx * 2 > qrY ? qrS + 16 : 0);
    const wr = wrapText(g, r.name, nameMaxW, { font: (px) => `600 ${px}px ${head}`, px: namePx, maxLines: 2 });
    const rowH = wr.lines.length * (wr.size + 5) + gap;
    if (y + rowH > (land ? H - M - 24 : H - 78)) break;          // 放不下就停（不截斷文字），剩下的寫「另有 N 項」
    if (land) { g.fillStyle = muted; g.font = `500 ${catPx}px ${head}`; g.fillText(r.cat, tx, y); y += catPx + 4; }
    else { g.fillStyle = muted; g.font = `500 ${catPx}px ${head}`; g.fillText(r.cat, tx, y + 1); }
    g.fillStyle = text; g.font = `600 ${wr.size}px ${head}`;
    wr.lines.forEach((ln, i) => g.fillText(ln, tx + catW, y + 2 + i * (wr.size + 5)));
    y += rowH; drawn++;
  }
  const more = cp.changed ? cp.total - drawn : 0;
  if (more > 0) { g.fillStyle = muted; g.font = `500 ${catPx}px ${head}`; g.fillText(t('另有 {n} 項改裝', { n: more }), tx, y + 4); }
  // QR code＋短網址
  drawQR(g, url, qrX, qrY, qrS, { fg: text, bg: '#ffffff' });
  g.fillStyle = muted; g.font = `500 ${land ? 12 : 16}px ${mono}`; g.textAlign = 'right';
  g.fillText(t('掃描開啟這個組合'), W - M, qrY - 10);
  // 底部小字
  g.font = `400 ${land ? 12 : 16}px ${head}`;
  const credit = !hidePrice && currency() === 'USD' ? ` · ${RATE_CREDIT.text}` : '';   // US$ 換算：ExchangeRate-API 要求標示來源
  g.fillText((hidePrice ? t('非官方・{host}', { host }) : t('非官方・價格為參考值・{host}', { host })) + credit, W - M, H - (land ? 18 : 26));
  g.textAlign = 'left';
  return c;
}
/** 網站預覽圖（og:image）：車子＋站名＋一句說明，不放品牌名稱或 Logo */
async function drawOgImage(car) {
  const W = 1200, H = 630, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const col = (v, d) => css.getPropertyValue(v).trim() || d;
  const bg = col('--bg', '#ECEAE6'), text = col('--text', '#1A1A1A'), muted = col('--muted', '#6B6862'), accent = col('--accent', '#FF5A1F');
  const head = "'Archivo', system-ui, sans-serif", mono = "'IBM Plex Mono', ui-monospace, monospace";
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  if (car) { const r = Math.min(760 / car.width, 470 / car.height); g.drawImage(car, 420 + (760 - car.width * r) / 2, 90 + (470 - car.height * r) / 2, car.width * r, car.height * r); }
  g.textBaseline = 'alphabetic';
  g.fillStyle = text; g.font = `800 76px ${head}`; g.fillText('Bike', 56, 230); const bw = g.measureText('Bike').width;
  g.fillStyle = accent; g.fillText('Lab', 56 + bw, 230);
  g.fillStyle = text; g.font = `700 34px ${head}`; g.fillText('公路車 3D 選購模擬', 56, 296);
  g.fillStyle = muted; g.font = `400 22px ${head}`;
  ['換零件、看價格與重量', '比較幾何與尺寸、分享你的組合'].forEach((ln, i) => g.fillText(ln, 56, 350 + i * 34));
  g.font = `500 16px ${mono}`; g.fillText('非官方個人作品・價格為參考值', 56, H - 48);
  return c;
}
/** 橘色外框小標籤（文字基線 y） */
function estPill(g, label, x, y, { px, head, accent }) {
  g.font = `700 ${px}px ${head}`;
  const w = g.measureText(label).width + px * 1.1, h = px * 1.5;
  g.fillStyle = 'rgba(255,90,31,.12)'; roundRect(g, x, y - px * 1.12, w, h, h / 2); g.fill();
  g.strokeStyle = accent; g.lineWidth = Math.max(1.5, px / 10); g.stroke();
  g.fillStyle = accent; g.fillText(label, x + px * 0.55, y);
}
/** 透明背景圖：在車子下方加一條白底「推估車款」標籤（另開畫布、加高底部，不改動快取的截圖） */
function stampEstimate(car) {
  const px = Math.max(18, Math.round(car.width / 55)), pad = Math.round(px * 2.2);
  const c = document.createElement('canvas'); c.width = car.width; c.height = car.height + pad;
  const g = c.getContext('2d'); g.drawImage(car, 0, 0);
  const head = "'Archivo', system-ui, sans-serif", label = t('推估車款・非原廠資料');
  g.font = `700 ${px}px ${head}`;
  const w = g.measureText(label).width + px * 1.1, h = px * 1.5, x = c.width - w - px * 0.3, y = c.height - h - px * 0.2;
  g.fillStyle = '#ffffff'; roundRect(g, x, y, w, h, h / 2); g.fill();
  g.strokeStyle = '#FF5A1F'; g.lineWidth = Math.max(2, px / 9); g.stroke();
  g.fillStyle = '#FF5A1F'; g.textBaseline = 'middle'; g.fillText(label, x + px * 0.55, y + h / 2 + 1);
  return c;
}
const roundRect = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
const loadImg = (src) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => { console.warn('[BikeLab] 3D 截圖載入失敗，圖卡不放車子'); res(null); }; i.src = src; });

/**
 * @param capture (opts) => dataURL：目前車子的 3D 截圖（main.js 提供；離屏 2 倍解析度、不畫卡鞋）
 */
export function createOverview({ capture, store = mainStore }) {
  const dlg = document.createElement('dialog');
  dlg.className = 'ov-dialog';
  dlg.innerHTML = `<div class="ov-wrap">
    <header class="cmp-header"><h2>${t('組合總覽')}</h2><div class="ov-actions"><button class="ov-share rec-btn">${t('分享圖卡')}</button><button class="cmp-close" aria-label="${t('關閉')}">×</button></div></header>
    <div class="ov-top">
      <div class="ov-shot"><img alt="${t('目前組合的 3D 預覽')}"></div>
      <div class="ov-info"></div>
    </div>
    <section class="ov-rec"><h3>${t('想提升哪一項？')}</h3><div class="ov-rec-tabs" role="tablist"></div><p class="ov-rec-hint muted"></p><ul class="ov-rec-list"></ul></section>
    <section class="ov-parts"><h3>${t('價格明細')}</h3><ul class="price-list"></ul></section>
    <section class="ov-card" hidden>
      <h3>${t('分享圖卡')}</h3>
      <div class="ov-card-opts">
        <div class="seg ov-fmt" role="radiogroup" aria-label="${t('圖卡尺寸')}">${Object.entries(CARD_FORMATS).map(([k, f]) => `<button type="button" role="radio" data-fmt="${k}" aria-checked="${k === 'post'}">${f.label}${f.w ? `<small>${f.w}×${f.h}</small>` : ''}</button>`).join('')}</div>
        <label class="ov-hide-price"><input type="checkbox"> ${t('隱藏價格')}</label>
      </div>
      <div class="ov-card-body"><img class="ov-card-img" alt="${t('分享圖卡預覽')}"><div class="ov-card-btns">
        <button class="rec-btn" data-act="share">${t('分享…')}</button><button class="cmp-add" data-act="download">${t('下載圖片')}</button><button class="cmp-add" data-act="link">${t('複製組合連結')}</button></div></div>
    </section></div>`;
  document.body.append(dlg);
  let stat = 'aero', cardBlob = null, shot = '', fmt = 'post', hidePrice = false, carCache = {};
  const shareUrl = () => location.origin + location.pathname + encodeHash(store.get());

  const render = () => {
    const s = store.get(), sum = computeSummary(s);
    if (!sum) return;
    const color = sum.bike.colors[s.colorIndex] ?? sum.bike.colors[0];
    const finish = DATA.finishes.find((f) => f.id === s.finishId);
    dlg.querySelector('.ov-info').innerHTML = `
      <span class="brand">${esc(sum.bike.brand)}</span>${sum.bike.custom ? `<span class="custom-note">${t('推估車款・非原廠資料')}</span>` : ''}<h3 class="ov-model">${esc(sum.bike.model)}</h3>
      <div class="muted">${esc(t('尺寸 {s} · {c}', { s: sum.size.label, c: finish?.usesColor ? color.name : finish?.name ?? '' }))}</div>
      <div class="ov-price mono">${NT(sum.price)}${sum.bike.custom ? ` <span class="est-badge">${t('推估')}</span>` : ''}</div>
      <div class="sum-stats">${Object.entries(sum.stats).map(([k, v]) => `<div class="stat"><span class="stat-label">${STAT_LABELS[k]}</span><span class="stat-bar"><i style="width:${v * 10}%"></i></span><span class="stat-val mono">${v}</span></div>`).join('')}</div>
      <dl class="ov-ref">${refStats(sum, s).map(([k, v]) => `<dt>${k}</dt><dd class="mono">${v}</dd>`).join('')}</dl>`;
    dlg.querySelector('.ov-rec-tabs').innerHTML = Object.entries(STAT_LABELS).map(([k, l]) => `<button role="tab" class="kind-tab ${k === stat ? 'active' : ''}" aria-selected="${k === stat}" data-stat="${k}">${l} <span class="mono">${sum.stats[k]}</span></button>`).join('');
    dlg.querySelector('.ov-rec-hint').textContent = STAT_HINT[stat];
    const rec = recommendations(s, stat);
    dlg.querySelector('.ov-rec-list').innerHTML = rec.atMax ? `<li class="muted">${t('{stat}已經是滿分 10。', { stat: STAT_LABELS[stat] })}</li>`
      : rec.list.length ? rec.list.map((r, i) => `<li><div class="ov-rec-main"><b>${esc(r.label)}</b>
          <span class="mono"><em class="good">${STAT_LABELS[stat]} +${r.d}</em>${r.side.map(([k, v]) => ` · <em class="${v > 0 ? 'good' : 'bad'}">${STAT_LABELS[k]} ${v > 0 ? '+' : '−'}${Math.abs(v)}</em>`).join('')} · ${signedMoney(r.dPrice)}</span></div>
          <button class="cmp-add" data-apply="${i}">${t('換上')}</button></li>`).join('')
      : `<li class="muted">${t('目前的車架與組合已經沒有能再提升{stat}的相容零件。', { stat: STAT_LABELS[stat] })}</li>`;
    dlg.querySelector('.price-list').innerHTML = priceRows(sum, s, { compact: true });
  };
  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg || e.target.closest('.cmp-close')) { dlg.close(); return; }
    const tab = e.target.closest('.ov-rec-tabs [data-stat]'); // 只認分頁按鈕（避免點到清單裡的「換上」被當成切換分頁）
    if (tab) { stat = tab.dataset.stat; render(); return; }
    const tg = e.target.closest('.pl-toggle');                // 原廠配置展開／收合
    if (tg) {
      const open = tg.getAttribute('aria-expanded') !== 'true';
      tg.setAttribute('aria-expanded', String(open));
      dlg.querySelectorAll('.pl-stock').forEach((li) => { li.hidden = !open; });
      tg.textContent = open ? t('收合原廠配置') : t('其餘 {n} 項為原廠配置（展開）', { n: dlg.querySelectorAll('.pl-stock').length });
      return;
    }
    const a = e.target.closest('[data-apply]');
    if (a) {
      const r = recommendations(store.get(), stat).list[+a.dataset.apply];
      if (r) { store.set(r.patch); carCache = {}; setTimeout(() => { shot = capture({ scale: 1 }); dlg.querySelector('.ov-shot img').src = shot; }, 50); }
      return;
    }
    const f = e.target.closest('[data-fmt]');
    if (f) { fmt = f.dataset.fmt; dlg.querySelectorAll('[data-fmt]').forEach((b) => b.setAttribute('aria-checked', String(b === f))); await makeCard(); return; }
    if (e.target.closest('.ov-share')) { await makeCard(); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const s = store.get(), name = `bikelab-${s.bikeId}-${fmt}.png`;
    if (act === 'download' && cardBlob) { const u = URL.createObjectURL(cardBlob); const l = Object.assign(document.createElement('a'), { href: u, download: name }); l.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
    if (act === 'share' && cardBlob) {
      const file = new File([cardBlob], name, { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: t('BikeLab 組合'), text: shareUrl() }); }
        catch (err) { if (err.name !== 'AbortError') console.warn('[BikeLab] 分享圖片失敗', err.message); }   // 使用者取消（AbortError）不算錯誤
      } else dlg.querySelector('[data-act="download"]').click(); // 不支援分享檔案的瀏覽器：直接下載
    }
    if (act === 'link') await shareLink(shareUrl(), { title: t('BikeLab 組合'), copiedText: t('已複製組合連結'), promptText: t('複製這個連結：') });
  });
  dlg.querySelector('.ov-hide-price input').addEventListener('change', async (e) => { hidePrice = e.target.checked; await makeCard(); });
  async function carImage(transparent) {
    const key = transparent ? 't' : 's';
    if (!carCache[key]) { const img = await loadImg(capture({ scale: 2, transparent })); carCache[key] = img && cropAlpha(img); }
    return carCache[key];
  }
  async function makeCard() {
    const s = store.get(), sum = computeSummary(s);
    const car = await carImage(fmt === 'transparent');
    const canvas = await drawCard(sum, s, car, { format: fmt, hidePrice, url: shareUrl(), host: location.host });
    cardBlob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const sec = dlg.querySelector('.ov-card');
    const firstShow = sec.hidden;
    sec.hidden = false;
    dlg.querySelector('.ov-hide-price').hidden = fmt === 'transparent';
    const img = dlg.querySelector('.ov-card-img');
    img.classList.toggle('checker', fmt === 'transparent');
    img.src = canvas.toDataURL('image/png');
    if (firstShow) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  store.subscribe(() => { if (dlg.open) { carCache = {}; render(); } });
  return {
    open() {
      carCache = {};
      shot = capture({ scale: 1 });
      dlg.querySelector('.ov-shot img').src = shot;
      dlg.querySelector('.ov-card').hidden = true;
      const st = computeSummary(store.get())?.stats ?? {};
      stat = Object.keys(STAT_LABELS).sort((a, b) => st[a] - st[b])[0]; // 預設看目前最弱的那一項
      render();
      dlg.showModal();
    },
    /** 直接產生分享貼文圖卡（右上「分享組合」選單用） */
    async openCard() { this.open(); await makeCard(); },
    /** 開發用：直接產生指定格式的圖卡（產生 og-image 用） */
    async renderCard(opts) { fmt = opts.format ?? 'post'; hidePrice = !!opts.hidePrice; await makeCard(); return dlg.querySelector('.ov-card-img').src; },
  };
}
