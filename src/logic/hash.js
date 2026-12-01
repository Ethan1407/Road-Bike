// 網址分享 hash 編碼 / 解析（純邏輯；hash 是使用者輸入，一律白名單驗證）
import { DATA, bikeById, partById } from './data.js';
import { blockReason, widthBlockReason, defaultBuild, defaultPart, autoFix } from './rules.js';

/* ---------- 網址分享：#bikeId/尺寸/套件/輪組/把手/輪胎-寬度/坐墊/卡踏/配色+塗裝/車表 ---------- */
const FINISH_CODE = { paint: 'p', 'raw-gloss': 'g', 'raw-matte': 'm' };
const ORDER = ['groupset', 'wheels', 'cockpit', 'tires', 'saddle', 'pedals'];
const EXTRA = () => DATA.categories.map((c) => c.id).filter((c) => !ORDER.includes(c) && c !== 'computer');

export function encodeHash(s) {
  if (!s.bikeId) return '';
  const parts = ORDER.map((c) => (c === 'tires' ? `${s.build.tires}-${s.tireWidth}` : s.build[c]));
  // 車表放在最後（後來新增的分類，舊連結沒有這一段也能解析）
  // 車表與改裝分類接在最後（後來新增的，舊連結沒有這幾段也能解析）
  const extra = EXTRA().map((c) => s.build[c] ?? defaultPart(c));
  return '#' + [s.bikeId, s.sizeLabel, ...parts, `${s.colorIndex}${FINISH_CODE[s.finishId] ?? 'p'}`, s.build.computer ?? 'no-computer', ...extra].map(encodeURIComponent).join('/');
}

/** 解析失敗或不合法的欄位一律忽略（回傳 null 或只含合法欄位的 patch） */
export function decodeHash(hash) {
  if (typeof hash !== 'string' || hash.length > 2000) return null;
  // 壞掉的 % 編碼（例如 %E0%A4%A）會讓 decodeURIComponent 丟錯 → 該段視為空白
  const seg = hash.replace(/^#/, '').split('/').map((x) => { try { return decodeURIComponent(x); } catch { return ''; } });
  const bike = bikeById(seg[0]);
  if (!bike) return null;
  const patch = { bikeId: bike.id, sizeLabel: bike.sizes.some((z) => z.label === seg[1]) ? seg[1] : bike.defaultSize, build: defaultBuild(bike), tireWidth: bike.defaultTireWidth ?? 28, colorIndex: 0, finishId: 'paint' };
  ORDER.forEach((cat, i) => {
    let id = seg[2 + i];
    if (!id) return;
    if (cat === 'tires') {
      const m = id.match(/^(.*)-(\d+)$/);
      if (m) { id = m[1]; if (DATA.tireWidths.some((w) => w.width === +m[2]) && !widthBlockReason(bike, +m[2])) patch.tireWidth = +m[2]; }
    }
    const part = partById(id);
    if (part?.category === cat && !blockReason(bike, patch.build, cat, id)) patch.build[cat] = id;
  });
  const comp = partById(seg[3 + ORDER.length]);
  if (comp?.category === 'computer') patch.build.computer = comp.id;
  EXTRA().forEach((cat, i) => { const pt = partById(seg[4 + ORDER.length + i]); if (pt?.category === cat) patch.build[cat] = pt.id; });
  patch.build = autoFix(bike, patch.build);
  const look = seg[2 + ORDER.length]?.match(/^(\d+)([pgm])?$/);
  if (look) {
    if (bike.colors[+look[1]]) patch.colorIndex = +look[1];
    patch.finishId = Object.keys(FINISH_CODE).find((k) => FINISH_CODE[k] === (look[2] ?? 'p'));
  }
  return patch;
}
