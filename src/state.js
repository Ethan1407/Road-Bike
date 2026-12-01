// 全域狀態＋訂閱，以及所有「由資料算出來」的東西：相容性、價格、重量、指標、尺寸推薦。
import bikesData from './data/bikes.json';
import partsData from './data/parts.json';

/** 狀態容器：設定頁用一個（mainStore），比較頁左右各一個 */
export function createStore(init = {}) {
  const state = {
    bikeId: null,
    sizeLabel: null,
    colorIndex: 0,
    finishId: 'paint', // bikes.json finishes[].id
    build: {},         // { groupset, wheels, cockpit, tires, saddle, pedals } → part id
    tireWidth: 28,     // 輪胎寬度（c）
    saved: [],         // 組合比較（最多 2 組）
    lightsOn: false,   // 車燈開關（不存進網址）
    ...init,
  };
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      const prev = { ...state, build: { ...state.build } };
      Object.assign(state, patch);
      listeners.forEach((fn) => fn(state, prev));
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
export const mainStore = createStore();
export const getState = mainStore.get;
export const setState = mainStore.set;
export const subscribe = mainStore.subscribe;

/* ---------- 查詢 ---------- */
export const DATA = { ...bikesData, ...partsData };
const resolvers = [];
/** 讓其他模組（customBike.js）處理找不到的 id，例如分享網址裡的自訂車款 */
export const addBikeResolver = (fn) => resolvers.push(fn);
export const registerBike = (bike) => { if (!bikesData.bikes.some((b) => b.id === bike.id)) bikesData.bikes.push(bike); return bike; };
export const bikeById = (id) => {
  const hit = bikesData.bikes.find((b) => b.id === id);
  if (hit || !id) return hit;
  for (const fn of resolvers) { const b = fn(id); if (b) return registerBike(b); }
  return undefined;
};
/** 依車款預設組合＋輪胎寬度（受輪胎間隙限制）產生「選這台車」的狀態 */
export function bikePatch(id, prevWidth = 28) {
  const b = bikeById(id);
  let tireWidth = b.defaultTireWidth ?? prevWidth;
  while (widthBlockReason(b, tireWidth) && tireWidth > 25) tireWidth -= tireWidth === 30 ? 2 : 3;
  return { bikeId: id, sizeLabel: b.defaultSize, colorIndex: 0, finishId: 'paint', build: autoFix(b, defaultBuild(b)), tireWidth };
}
export const partById = (id) => partsData.parts.find((x) => x.id === id);
export const sizeOf = (bike, label) => bike.sizes.find((s) => s.label === label) ?? bike.sizes.find((s) => s.label === bike.defaultSize);

/** 零件重量（輪胎依寬度） */
export function partWeight(part, tireWidth) {
  if (!part.sizes) return part.weight;
  const hit = part.sizes.find((s) => s.width === tireWidth);
  return (hit ?? part.sizes[Math.floor(part.sizes.length / 2)]).weight;
}

/* ---------- 相容性 ---------- */
const reasonText = (rule, vars = {}) => rule.reason.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

/** 若在目前組合下換成 candidate 會違反規則 → 回傳原因字串；否則 null */
export function blockReason(bike, build, category, candidateId) {
  const next = { ...build, [category]: candidateId };
  const ids = Object.values(next);
  for (const r of partsData.rules) {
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
export const defaultPart = (cat) => (partsData.parts.find((x) => x.category === cat && x.default) ?? partsData.parts.find((x) => x.category === cat))?.id;
export const defaultBuild = (bike) => ({ ...Object.fromEntries(partsData.categories.map((c) => [c.id, defaultPart(c.id)])), ...bike.defaultBuild });

/** 換零件後，把因規則失效的其他零件自動換成第一個可用的選項（例如換 SRAM 套件 → 飛輪自動改成 10-33） */
export function autoFix(bike, build) {
  const next = { ...build };
  for (const c of partsData.categories) {
    if (!next[c.id] || !blockReason(bike, next, c.id, next[c.id])) continue;
    const ok = partsData.parts.find((x) => x.category === c.id && !blockReason(bike, next, c.id, x.id));
    if (ok) next[c.id] = ok.id;
  }
  return next;
}

export function widthBlockReason(bike, width) {
  const r = partsData.rules.find((x) => x.type === 'tireClearance');
  return r && width > bike.tireClearance ? reasonText(r, { max: bike.tireClearance }) : null;
}

/* ---------- 價格 / 重量 / 指標 ---------- */
export const SIZE_STEP_G = 40; // 每差一號約 ±40g（approx）

export function computeSummary(s = mainStore.get()) {
  const bike = bikeById(s.bikeId);
  if (!bike) return null;
  const size = sizeOf(bike, s.sizeLabel);
  const idx = bike.sizes.indexOf(size), defIdx = bike.sizes.findIndex((x) => x.label === bike.defaultSize);
  const frameWeight = bike.frameWeight + (idx - defIdx) * SIZE_STEP_G;

  const items = partsData.categories.map((c) => {
    const part = partById(s.build[c.id]);
    return { category: c, part, price: part?.price ?? 0, weight: part ? partWeight(part, s.tireWidth) : 0 };
  });
  const price = bike.basePrice + items.reduce((a, x) => a + x.price, 0);
  const weight = frameWeight + items.reduce((a, x) => a + x.weight, 0);

  const stats = { efficiency: 5, ...bike.stats }; // 效率：傳動與滾動阻力（陶瓷培林、大導輪、打蠟鏈條、內胎）
  const widthFx = partsData.tireWidths.find((w) => w.width === s.tireWidth)?.effect ?? {};
  for (const fx of [...items.map((x) => x.part?.effect ?? {}), widthFx]) {
    for (const k of Object.keys(stats)) stats[k] += fx[k] ?? 0;
  }
  for (const k of Object.keys(stats)) stats[k] = Math.max(0, Math.min(10, stats[k]));

  return { bike, size, frameWeight, items, price, weight, stats };
}

/* ---------- 尺寸推薦 ---------- */
const dist = (v, lo, hi) => (v < lo ? lo - v : v > hi ? v - hi : 0);

/**
 * @returns { sizes: label[]（1 或 2 個）, between: boolean }
 * 身高必填、跨下長選填。落在兩個尺寸之間（兩者都適合、或卡在兩者的空隙）→ between
 */
export function recommendSize(bike, height, inseam) {
  const score = (s) => dist(height, s.rider.heightMin, s.rider.heightMax) + (inseam ? dist(inseam, s.rider.inseamMin, s.rider.inseamMax) * 1.5 : 0);
  const fits = bike.sizes.filter((s) => score(s) === 0);
  if (fits.length >= 2) return { sizes: fits.slice(0, 2).map((s) => s.label), between: true };
  if (fits.length === 1) return { sizes: [fits[0].label], between: false };
  const ranked = [...bike.sizes].sort((a, b) => score(a) - score(b));
  const [a, b] = ranked;
  const ia = bike.sizes.indexOf(a), ib = bike.sizes.indexOf(b);
  if (Math.abs(ia - ib) === 1 && score(b) - score(a) < 3) {
    return { sizes: (ia < ib ? [a, b] : [b, a]).map((s) => s.label), between: true };
  }
  return { sizes: [a.label], between: false };
}

/* ---------- 網址分享：#bikeId/尺寸/套件/輪組/把手/輪胎-寬度/坐墊/卡踏/配色+塗裝/車表 ---------- */
const FINISH_CODE = { paint: 'p', 'raw-gloss': 'g', 'raw-matte': 'm' };
const ORDER = ['groupset', 'wheels', 'cockpit', 'tires', 'saddle', 'pedals'];
const EXTRA = () => partsData.categories.map((c) => c.id).filter((c) => !ORDER.includes(c) && c !== 'computer');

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
  const seg = hash.replace(/^#/, '').split('/').map(decodeURIComponent);
  const bike = bikeById(seg[0]);
  if (!bike) return null;
  const patch = { bikeId: bike.id, sizeLabel: bike.sizes.some((z) => z.label === seg[1]) ? seg[1] : bike.defaultSize, build: defaultBuild(bike), tireWidth: bike.defaultTireWidth ?? 28, colorIndex: 0, finishId: 'paint' };
  ORDER.forEach((cat, i) => {
    let id = seg[2 + i];
    if (!id) return;
    if (cat === 'tires') {
      const m = id.match(/^(.*)-(\d+)$/);
      if (m) { id = m[1]; if (partsData.tireWidths.some((w) => w.width === +m[2]) && !widthBlockReason(bike, +m[2])) patch.tireWidth = +m[2]; }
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
