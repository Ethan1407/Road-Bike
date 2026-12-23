// 資料與查詢（純邏輯：不依賴 DOM / Three.js / store / fetch）
// 資料不再打包進 JS：由 src/dataLoader.js 從 public/data/ 載入後呼叫 setCoreData / registerBike 填入。
// 所有查詢都是同步的，只查「已載入」的資料；車款完整資料要先 loadBike(id)（dataLoader）才查得到。

export const DATA = {
  index: [],      // 車款清單（index.json，只有列表需要的欄位）
  bikes: [],      // 已載入的完整車款資料（bikes/<id>.json）
  finishes: [],
  categories: [], parts: [], rules: [], tireWidths: [], groups: [],
  templates: null, // 自訂車款推估模板（templates.json）
};

/** 核心資料：車款清單＋塗裝＋零件與規則＋推估模板 */
export function setCoreData({ index, parts, templates }) {
  DATA.index = [...(index?.bikes ?? [])];
  DATA.finishes = index?.finishes ?? [];
  for (const k of ['categories', 'parts', 'rules', 'tireWidths', 'groups']) DATA[k] = parts?.[k] ?? [];
  DATA.replaced = parts?.replaced ?? {};   // 已移除的零件 id → 替代品 id（null = 依車款預設）；舊分享連結用
  DATA.templates = templates ?? null;
}

/** 列表用的精簡欄位（index.json 的格式；自訂車款註冊時也用這個產生列表項目） */
export const indexEntry = (b) => ({
  id: b.id, brand: b.brand, model: b.model, type: b.type, ...(b.kind ? { kind: b.kind } : {}), ...(b.custom ? { custom: true } : {}),
  basePrice: b.basePrice, defaultSize: b.defaultSize, sizes: b.sizes.map((z) => z.label),
  color: b.colors?.[0]?.primary, color2: b.colors?.[0]?.secondary,
  ...(b.en?.type ? { en: { type: b.en.type } } : {}),   // 英文介面用（dataLoader 的 localize 套用）
});

const resolvers = [];
/** 讓其他模組（customBike.js）處理找不到的 id，例如分享網址裡的自訂車款 */
export const addBikeResolver = (fn) => resolvers.push(fn);
/** 加入一台完整車款（已載入或程式產生）；不在清單裡的（自訂車款）同時加進清單 */
export const registerBike = (bike) => {
  if (!DATA.bikes.some((b) => b.id === bike.id)) DATA.bikes.push(bike);
  if (!DATA.index.some((b) => b.id === bike.id)) DATA.index.push(indexEntry(bike));
  return bike;
};
export const indexById = (id) => (typeof id === 'string' ? DATA.index.find((b) => b.id === id) : undefined);
/** 只接受字串 id；已載入的直接回傳，否則交給 resolver（resolver 自己負責白名單驗證） */
export const bikeById = (id) => {
  if (typeof id !== 'string' || !id) return undefined;
  const hit = DATA.bikes.find((b) => b.id === id);
  if (hit) return hit;
  for (const fn of resolvers) { const b = fn(id); if (b) return registerBike(b); }
  return undefined;
};
export const partById = (id) => (typeof id === 'string' ? DATA.parts.find((x) => x.id === id) : undefined);
export const sizeOf = (bike, label) => bike.sizes.find((s) => s.label === label) ?? bike.sizes.find((s) => s.label === bike.defaultSize);

/** 輪組框高顯示文字：波浪框「77–82」、前後不同「51／60」、一般「50」（單位 mm 由呼叫端加） */
export function rimDepthLabel(v) {
  if (!v?.rimDepth) return '';
  const f = v.wave ? `${v.rimDepth}–${v.rimDepth + v.wave.amp}` : `${v.rimDepth}`;
  return v.rimDepthRear && v.rimDepthRear !== v.rimDepth ? `${f}／${v.rimDepthRear}` : f;
}
