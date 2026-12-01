// 資料與查詢（純邏輯：不依賴 DOM / Three.js / store）
import bikesData from '../data/bikes.json';
import partsData from '../data/parts.json';

export const DATA = { ...bikesData, ...partsData };
const resolvers = [];
/** 讓其他模組（customBike.js）處理找不到的 id，例如分享網址裡的自訂車款 */
export const addBikeResolver = (fn) => resolvers.push(fn);
export const registerBike = (bike) => { if (!bikesData.bikes.some((b) => b.id === bike.id)) bikesData.bikes.push(bike); return bike; };
/** 只接受字串 id；資料庫沒有的交給 resolver（resolver 自己負責白名單驗證） */
export const bikeById = (id) => {
  if (typeof id !== 'string' || !id) return undefined;
  const hit = bikesData.bikes.find((b) => b.id === id);
  if (hit) return hit;
  for (const fn of resolvers) { const b = fn(id); if (b) return registerBike(b); }
  return undefined;
};
export const partById = (id) => (typeof id === 'string' ? partsData.parts.find((x) => x.id === id) : undefined);
export const sizeOf = (bike, label) => bike.sizes.find((s) => s.label === label) ?? bike.sizes.find((s) => s.label === bike.defaultSize);
