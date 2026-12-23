// npm run validate-data：檢查 public/data/ 的所有 JSON，並重新產生 public/data/index.json（車款清單）
// 新增或修改車款後先跑這個；npm run build 前也會自動執行（prebuild），資料有錯就不會打包。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setCoreData, registerBike, indexEntry, DATA, partById } from '../src/logic/data.js';
import { blockReason, widthBlockReason } from '../src/logic/rules.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data');
const errors = [], warns = [];
const err = (file, msg) => errors.push(`✗ ${file}：${msg}`);

function readJSON(file) {
  try { return JSON.parse(readFileSync(join(root, file), 'utf8')); }
  catch (e) { err(file, `無法讀取或 JSON 格式錯誤（${e.message}）`); return null; }
}

const finishes = readJSON('finishes.json') ?? [];
const parts = readJSON('parts.json') ?? {};
const templates = readJSON('templates.json');
const files = readdirSync(join(root, 'bikes')).filter((f) => f.endsWith('.json')).sort();
const bikes = files.map((f) => [f, readJSON(join('bikes', f))]).filter(([, b]) => b);

// ---- 零件與規則 ----
for (const k of ['categories', 'parts', 'rules', 'tireWidths']) if (!Array.isArray(parts[k])) err('parts.json', `缺少陣列 ${k}`);
const ids = new Set();
for (const p of parts.parts ?? []) {
  if (ids.has(p.id)) err('parts.json', `零件 id 重複：${p.id}`);
  ids.add(p.id);
  if (!/^[a-z0-9-]+$/.test(p.id ?? '')) err('parts.json', `零件 id 只能用小寫英數與 -：${p.id}`);
  if (!(parts.categories ?? []).some((c) => c.id === p.category)) err('parts.json', `${p.id} 的分類不存在：${p.category}`);
  if (!(p.price >= 0)) err('parts.json', `${p.id} 價格不是非負數字`);
  if (!p.sizes && !Number.isFinite(p.weight)) err('parts.json', `${p.id} 缺少重量`);
  if (!p.visual) err('parts.json', `${p.id} 缺少 visual`);
}
for (const c of parts.categories ?? []) if (!(parts.parts ?? []).some((p) => p.category === c.id)) err('parts.json', `分類 ${c.id} 沒有任何零件`);

// ---- 真實產品：除了「原廠／不裝／純規格」選項（generic: stock | none | spec），每個零件都必須是查證過的真實產品 ----
const GENERIC = new Set(['stock', 'none', 'spec']);
const isUrl = (u) => typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u);
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
for (const p of parts.parts ?? []) {
  if (p.generic !== undefined) { if (!GENERIC.has(p.generic)) err('parts.json', `${p.id} 的 generic 只能是 stock／none／spec`); continue; }
  for (const k of ['brand', 'model']) if (typeof p[k] !== 'string' || !p[k].trim()) err('parts.json', `${p.id} 缺少 ${k}（真實產品必填）`);
  if (!Number.isInteger(p.year) || p.year < 2000 || p.year > 2030) err('parts.json', `${p.id} 的 year 不合理：${p.year}`);
  if (!isUrl(p.sourceUrl)) err('parts.json', `${p.id} 缺少 sourceUrl（官方或零售商頁面，https）`);
  if (!isDate(p.verifiedAt)) err('parts.json', `${p.id} 缺少 verifiedAt（YYYY-MM-DD）`);
  const ps = p.priceSource;
  if (!ps || !isUrl(ps.url) || !isDate(ps.date) || !Number.isFinite(ps.amount) || !['TWD', 'USD', 'EUR', 'GBP'].includes(ps.currency)) err('parts.json', `${p.id} 的 priceSource 不完整（url、amount、currency、date）`);
  else if (ps.currency !== 'TWD' && !p.approx) err('parts.json', `${p.id} 的價格由外幣換算，必須標 approx: true`);
  const sig = p.visual?.signature;
  if (!Array.isArray(sig) || sig.length < 2 || sig.length > 5 || !sig.every((s) => typeof s === 'string' && s.length >= 4)) err('parts.json', `${p.id} 的 visual.signature 需要 2～5 點外型特徵`);
  if (/風格|入門款|短鼻款|一般款|style\b/i.test(p.name ?? '')) err('parts.json', `${p.id} 的名稱是泛稱：「${p.name}」`);
}

// ---- 已移除零件的替代對照（舊分享連結用）：鍵不能是現行零件，值必須存在或為 null（依車款預設）
for (const [old, rep] of Object.entries(parts.replaced ?? {})) {
  if (ids.has(old)) err('parts.json', `replaced 的 ${old} 仍是現行零件`);
  if (rep !== null && !ids.has(rep)) err('parts.json', `replaced.${old} 指向不存在的零件 ${rep}`);
}

// ---- 車款 ----
const REQUIRED = ['id', 'brand', 'model', 'type', 'basePrice', 'frameWeight', 'tireClearance', 'defaultSize', 'sizes', 'shape', 'colors', 'stats', 'defaultBuild'];
const GEO = ['stack', 'reach', 'headAngle', 'seatAngle', 'seatTube', 'topTube', 'chainstay', 'wheelbase', 'bbDrop', 'forkRake', 'headTube'];
setCoreData({ index: { finishes, bikes: [] }, parts, templates });
for (const [f, b] of bikes) {
  for (const k of REQUIRED) if (b[k] === undefined) err(f, `缺少欄位 ${k}`);
  if (b.id && `${b.id}.json` !== f) err(f, `檔名必須是 <id>.json（id 為 ${b.id}）`);
  if (b.id && !/^[a-z0-9-]+$/.test(b.id)) err(f, 'id 只能用小寫英數與 -');
  if (!Array.isArray(b.sizes) || !b.sizes.length) continue;
  if (!b.sizes.some((z) => z.label === b.defaultSize)) err(f, `defaultSize ${b.defaultSize} 不在尺寸清單中`);
  b.sizes.forEach((z, i) => {
    for (const g of GEO) if (!Number.isFinite(z.geometry?.[g])) err(f, `尺寸 ${z.label} 缺少幾何 ${g}`);
    const r = z.rider;
    if (!r || !['heightMin', 'heightMax', 'inseamMin', 'inseamMax'].every((k) => Number.isFinite(r[k]))) { err(f, `尺寸 ${z.label} 缺少適合身高／跨下長`); return; }
    if (r.heightMin >= r.heightMax) err(f, `尺寸 ${z.label} 身高範圍倒置（${r.heightMin}–${r.heightMax}）`);
    if (r.inseamMin >= r.inseamMax) err(f, `尺寸 ${z.label} 跨下長範圍倒置`);
    if (r.heightMin < 120 || r.heightMax > 215) err(f, `尺寸 ${z.label} 身高範圍不合理（${r.heightMin}–${r.heightMax}）`);
    const prev = b.sizes[i - 1]?.rider;
    if (prev && r.heightMin <= prev.heightMax) err(f, `尺寸 ${z.label} 身高與前一號重疊`);
    if (prev && r.inseamMin <= prev.inseamMax) err(f, `尺寸 ${z.label} 跨下長與前一號重疊`);
    if (prev && r.heightMin - prev.heightMax > 3) warns.push(`△ ${f}：尺寸 ${z.label} 與前一號之間有 ${r.heightMin - prev.heightMax - 1} cm 空隙`);
  });
  for (const c of b.colors ?? []) if (!/^#[0-9a-f]{6}$/i.test(c.primary ?? '') || !/^#[0-9a-f]{6}$/i.test(c.secondary ?? '')) err(f, `配色 ${c.name} 的色碼格式錯誤`);
  registerBike(b);
}
for (const [f, b] of bikes) {
  for (const [cat, id] of Object.entries(b.defaultBuild ?? {})) {
    const p = partById(id);
    if (!p) { err(f, `defaultBuild.${cat} 引用的零件不存在：${id}`); continue; }
    if (p.category !== cat) err(f, `defaultBuild.${cat} 引用的 ${id} 屬於 ${p.category}`);
    const r = blockReason(b, b.defaultBuild, cat, id);
    if (r) err(f, `defaultBuild.${cat}=${id} 違反相容性規則：${r}`);
  }
  if (widthBlockReason(b, b.defaultTireWidth ?? 28)) err(f, `預設胎寬 ${b.defaultTireWidth ?? 28}c 超過輪胎間隙`);
}
for (const r of parts.rules ?? []) {
  if (r.type !== 'disallow') continue;
  for (const id of [...(r.disallow ?? []), ...(r.when?.part ?? [])]) if (!ids.has(id)) err('parts.json', `規則 ${r.id} 引用的零件不存在：${id}`);
  for (const id of [...(r.when?.bike ?? []), ...(r.when?.notBike ?? [])]) if (!bikes.some(([, b]) => b.id === id)) err('parts.json', `規則 ${r.id} 引用的車款不存在：${id}`);
}

// ---- 英文版：中文顯示欄位都要有 en 對照（例：{ "name": "短鼻款", "en": { "name": "Short-nose" } }）----
const CJK = /[一-鿿]/, I18N_FIELDS = ['name', 'spec', 'priceRef', 'reason', 'type', 'label'];
const needEn = (file, o, where = '') => {
  if (Array.isArray(o)) return o.forEach((x, i) => needEn(file, x, `${where}[${i}]`));
  if (!o || typeof o !== 'object') return;
  for (const f of I18N_FIELDS) if (typeof o[f] === 'string' && CJK.test(o[f]) && !(o.en?.[f] && !CJK.test(o.en[f]))) err(file, `${where || '(root)'}${o.id ? `(${o.id})` : ''}.${f} 缺少英文 en.${f}`);
  for (const [k, v] of Object.entries(o)) if (k !== 'en') needEn(file, v, `${where}.${k}`);
};
needEn('parts.json', parts); needEn('finishes.json', finishes); needEn('templates.json', templates);
for (const [f, b] of bikes) needEn(f, b);

// ---- 重新產生車款清單 ----
if (!errors.length) {
  const index = { finishes, bikes: DATA.bikes.map(indexEntry) };
  writeFileSync(join(root, 'index.json'), JSON.stringify(index) + '\n');
}
warns.forEach((w) => console.log(w));
if (errors.length) { errors.forEach((e) => console.error(e)); console.error(`\n資料檢查失敗：${errors.length} 個錯誤（index.json 未更新）`); process.exit(1); }
console.log(`資料檢查通過：${bikes.length} 台車、${parts.parts.length} 個零件、${parts.rules.length} 條規則；已更新 index.json`);
