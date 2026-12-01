// 相容性規則、預設組合、自動修正（純邏輯）
import { DATA, bikeById } from './data.js';

const reasonText = (rule, vars = {}) => rule.reason.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

/** 若在目前組合下換成 candidate 會違反規則 → 回傳原因字串；否則 null */
export function blockReason(bike, build, category, candidateId) {
  const next = { ...build, [category]: candidateId };
  const ids = Object.values(next);
  for (const r of DATA.rules) {
    if (r.type !== 'disallow') continue;
    const whenBike = r.when.bike?.includes(bike.id);
    const whenPart = r.when.part?.some((id) => ids.includes(id));
    const whenKind = r.when.kind?.includes(bike.kind ?? 'road'); // kind：road（預設）| tri
    const whenShape = r.when.shape?.some((k) => bike.shape?.[k]);  // 車架特徵，例如 isp、beam
    if (!(whenBike || whenPart || whenKind || whenShape)) continue;
    if (r.soft && r.when.part?.includes(candidateId)) continue;    // 軟規則：選觸發零件時不擋，改由 autoFix 自動換掉受影響的零件
    const involved = r.disallow.includes(candidateId) || r.when.part?.includes(candidateId);
    if (involved && r.disallow.some((id) => ids.includes(id))) return reasonText(r);
  }
  return null;
}
/** 每個分類的預設零件（parts.json 標 default: true 的，否則第一個） */
export const defaultPart = (cat) => (DATA.parts.find((x) => x.category === cat && x.default) ?? DATA.parts.find((x) => x.category === cat))?.id;
export const defaultBuild = (bike) => ({ ...Object.fromEntries(DATA.categories.map((c) => [c.id, defaultPart(c.id)])), ...bike.defaultBuild });

/** 換零件後，把因規則失效的其他零件自動換成第一個可用的選項（例如換 SRAM 套件 → 飛輪自動改成 10-33） */
export function autoFix(bike, build) {
  const next = { ...build };
  for (const c of DATA.categories) {
    if (!next[c.id] || !blockReason(bike, next, c.id, next[c.id])) continue;
    const ok = DATA.parts.find((x) => x.category === c.id && !blockReason(bike, next, c.id, x.id));
    if (ok) next[c.id] = ok.id;
  }
  return next;
}

export function widthBlockReason(bike, width) {
  const r = DATA.rules.find((x) => x.type === 'tireClearance');
  return r && width > bike.tireClearance ? reasonText(r, { max: bike.tireClearance }) : null;
}


/** 依車款預設組合＋輪胎寬度（受輪胎間隙限制）產生「選這台車」的狀態 */
export function bikePatch(id, prevWidth = 28) {
  const b = bikeById(id);
  if (!b) return null;
  let tireWidth = b.defaultTireWidth ?? prevWidth;
  while (widthBlockReason(b, tireWidth) && tireWidth > 25) tireWidth -= tireWidth === 30 ? 2 : 3;
  return { bikeId: b.id, sizeLabel: b.defaultSize, colorIndex: 0, finishId: 'paint', build: autoFix(b, defaultBuild(b)), tireWidth };
}
