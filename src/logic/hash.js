// 網址分享 hash 編碼 / 解析（純邏輯；hash 是使用者輸入，一律白名單驗證）
import { DATA, bikeById, partById } from './data.js';
import { blockReason, widthBlockReason, defaultBuild, defaultPart, autoFix, bikePatch } from './rules.js';

/* ---------- 網址分享：#bikeId/尺寸/套件/輪組/把手/輪胎-寬度/坐墊/卡踏/配色+塗裝/車表 ---------- */
const FINISH_CODE = { paint: 'p', 'raw-gloss': 'g', 'raw-matte': 'm' };
const ORDER = ['groupset', 'wheels', 'cockpit', 'tires', 'saddle', 'pedals'];
const EXTRA = () => DATA.categories.map((c) => c.id).filter((c) => !ORDER.includes(c) && c !== 'computer');

/** 舊格式（每個欄位都寫，27 段）：保留給相容測試與舊連結 */
export function encodeHashLegacy(s) {
  if (!s.bikeId) return '';
  const parts = ORDER.map((c) => (c === 'tires' ? `${s.build.tires}-${s.tireWidth}` : s.build[c]));
  // 車表放在最後（後來新增的分類，舊連結沒有這一段也能解析）
  // 車表與改裝分類接在最後（後來新增的，舊連結沒有這幾段也能解析）
  const extra = EXTRA().map((c) => s.build[c] ?? defaultPart(c));
  return '#' + [s.bikeId, s.sizeLabel, ...parts, `${s.colorIndex}${FINISH_CODE[s.finishId] ?? 'p'}`, s.build.computer ?? 'no-computer', ...extra].map(encodeURIComponent).join('/');
}

/** 解析失敗或不合法的欄位一律忽略（回傳 null 或只含合法欄位的 patch） */
function decodeHashLegacy(hash, mapId = (id) => id) {
  if (typeof hash !== 'string' || hash.length > 2000) return null;
  // 壞掉的 % 編碼（例如 %E0%A4%A）會讓 decodeURIComponent 丟錯 → 該段視為空白
  const seg = hash.replace(/^#/, '').split('/').map((x) => { try { return decodeURIComponent(x); } catch { return ''; } });
  const bike = bikeById(seg[0]);
  if (!bike) return null;
  const patch = { bikeId: bike.id, sizeLabel: bike.sizes.some((z) => z.label === seg[1]) ? seg[1] : bike.defaultSize, build: defaultBuild(bike), tireWidth: bike.defaultTireWidth ?? 28, colorIndex: 0, finishId: 'paint' };
  ORDER.forEach((cat, i) => {
    let id = seg[2 + i];
    if (!id) return;
    if (cat !== 'tires') { id = mapId(id); if (!id) return; }
    if (cat === 'tires') {
      const m = id.match(/^(.*)-(\d+)$/);
      if (m) { id = mapId(m[1]); if (DATA.tireWidths.some((w) => w.width === +m[2]) && !widthBlockReason(bike, +m[2])) patch.tireWidth = +m[2]; }
    }
    const part = partById(id);
    if (part?.category === cat && !blockReason(bike, patch.build, cat, id)) patch.build[cat] = id;
  });
  const comp = seg[3 + ORDER.length] && partById(mapId(seg[3 + ORDER.length]));
  if (comp?.category === 'computer') patch.build.computer = comp.id;
  EXTRA().forEach((cat, i) => { const raw = seg[4 + ORDER.length + i]; const pt = raw && partById(mapId(raw)); if (pt?.category === cat) patch.build[cat] = pt.id; });
  patch.build = autoFix(bike, patch.build);
  const look = seg[2 + ORDER.length]?.match(/^(\d+)([pgm])?$/);
  if (look) {
    if (bike.colors[+look[1]]) patch.colorIndex = +look[1];
    patch.finishId = Object.keys(FINISH_CODE).find((k) => FINISH_CODE[k] === (look[2] ?? 'p'));
  }
  return patch;
}

/* ---------- 新格式：#車款/尺寸?只寫和預設不同的欄位 ----------
 * 例：#dogma-f/540?w=c60&t=gp5000-28&k=1g
 * 短鍵：g 套件、w 輪組、c 把手、t 輪胎-寬度、s 坐墊、p 卡踏、k 配色+塗裝、pc 車表；改裝分類直接用分類 id 當鍵
 */
const SHORT = { groupset: 'g', wheels: 'w', cockpit: 'c', saddle: 's', pedals: 'p', computer: 'pc' };
/** 分享網址的資料版本：v=1 起。資料改版移除零件時，舊連結的零件依 parts.json 的 replaced 對照換成替代品 */
export const HASH_VERSION = 1;
const keyOf = (cat) => SHORT[cat] ?? cat;

export function encodeHash(s) {
  if (!s?.bikeId) return '';
  const def = bikePatch(s.bikeId);
  if (!def) return '';
  const q = [];
  for (const c of DATA.categories) {
    if (c.id === 'tires') {
      if (s.build.tires !== def.build.tires || s.tireWidth !== def.tireWidth) q.push(['t', `${s.build.tires}-${s.tireWidth}`]);
    } else if (s.build[c.id] && s.build[c.id] !== def.build[c.id]) q.push([keyOf(c.id), s.build[c.id]]);
  }
  const look = `${s.colorIndex}${FINISH_CODE[s.finishId] ?? 'p'}`;
  if (look !== '0p') q.push(['k', look]);
  const query = [['v', HASH_VERSION], ...q].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return `#${encodeURIComponent(s.bikeId)}/${encodeURIComponent(s.sizeLabel)}?${query}`;
}

/** 已移除的零件 → 替代品：回傳 { id, replaced }；id 為 undefined 代表沿用車款預設 */
function replacement(id) {
  if (partById(id) || !Object.hasOwn(DATA.replaced ?? {}, id)) return { id, replaced: false };
  return { id: DATA.replaced[id] ?? undefined, replaced: true };
}

/** 解析失敗或不合法的欄位一律忽略（回傳 null 或只含合法欄位的 patch）；新舊格式都能讀 */
export function decodeHash(hash) {
  return decodeHashWithNotes(hash)?.patch ?? null;
}

/** 同 decodeHash，另外回傳 replaced：舊連結裡已移除、被換成替代品的零件 id（給「部分零件已更新」提示用） */
export function decodeHashWithNotes(hash) {
  const replaced = [];
  const patch = decodeHashInner(hash, (id) => { const r = replacement(id); if (r.replaced) replaced.push(id); return r.id; });
  return patch ? { patch, replaced } : null;
}

function decodeHashInner(hash, mapId) {
  if (typeof hash !== 'string' || hash.length > 2000) return null;
  const raw = hash.replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  if (!query && path.split('/').length > 2) return decodeHashLegacy(hash, mapId);   // 舊格式
  const dec = (x) => { try { return decodeURIComponent(x); } catch { return ''; } };     // 壞掉的 % 編碼視為空白
  const [bikeId, sizeLabel] = path.split('/').map(dec);
  const bike = bikeById(bikeId);
  if (!bike) return null;
  const base = bikePatch(bike.id);
  const patch = { ...base, sizeLabel: bike.sizes.some((z) => z.label === sizeLabel) ? sizeLabel : bike.defaultSize, build: { ...base.build } };
  let params;
  try { params = new URLSearchParams(query); } catch { params = new URLSearchParams(); }
  for (const c of DATA.categories) {
    let id = params.get(keyOf(c.id));
    if (!id) continue;
    if (c.id !== 'tires') { id = mapId(id); if (!id) continue; }
    if (c.id === 'tires') {
      const m = id.match(/^(.*)-(\d+)$/);
      if (!m) continue;
      id = mapId(m[1]);
      const w = +m[2];
      if (DATA.tireWidths.some((x) => x.width === w) && !widthBlockReason(bike, w)) patch.tireWidth = w;
    }
    const part = id && partById(id);
    if (part?.category === c.id && !blockReason(bike, patch.build, c.id, id)) patch.build[c.id] = id;
  }
  patch.build = autoFix(bike, patch.build);
  const look = params.get('k')?.match(/^(\d{1,2})([pgm])$/);
  if (look) {
    if (bike.colors[+look[1]]) patch.colorIndex = +look[1];
    patch.finishId = Object.keys(FINISH_CODE).find((k) => FINISH_CODE[k] === look[2]);
  }
  return patch;
}

/** 從 hash 取出車款 id（給載入器先下載該車款資料用）；格式不對回傳 null */
export function hashBikeId(hash) {
  if (typeof hash !== 'string' || hash.length > 2000) return null;
  const first = hash.replace(/^#/, '').split(/[/?]/)[0];
  try { return decodeURIComponent(first) || null; } catch { return null; }
}
