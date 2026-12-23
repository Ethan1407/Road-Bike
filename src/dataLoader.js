// 資料載入：public/data/ 的靜態 JSON，按需 fetch 並快取在記憶體（同一個檔案只抓一次；失敗可重試）
import { DATA, setCoreData, registerBike, indexById, bikeById } from './logic/data.js';
import { localize, t } from './i18n.js';

const BASE = `${import.meta.env.BASE_URL}data/`;

async function getJSON(path) {
  const res = await fetch(BASE + path);
  if (!res.ok) throw new Error(t('{path}：伺服器回應 {status}', { path, status: res.status }));
  try { return localize(await res.json()); }   // 英文模式：套用各物件的 en 欄位
  catch (e) { throw new Error(t('{path}：JSON 格式錯誤（{msg}）', { path, msg: e.message })); }
}

let core = null;
/** 核心資料（車款清單、塗裝、零件與規則、推估模板）；第一次呼叫才下載 */
export function loadCore() {
  core ??= Promise.all([getJSON('index.json'), getJSON('parts.json'), getJSON('templates.json')])
    .then(([index, parts, templates]) => setCoreData({ index, parts, templates }))
    .catch((e) => { core = null; throw e; }); // 失敗時清掉，讓「重試」重新下載
  return core;
}

const bikes = new Map();
/** 單一車款完整資料（bikes/<id>.json）；已載入或自訂車款直接回傳 */
export function loadBike(id) {
  const loaded = DATA.bikes.find((b) => b.id === id);
  if (loaded) return Promise.resolve(loaded);
  if (!indexById(id)) {                                  // 不在清單：可能是網址裡的自訂車款（resolver 會白名單驗證）
    const custom = bikeById(id);
    return custom ? Promise.resolve(custom) : Promise.reject(new Error(t('找不到車款「{id}」', { id: String(id).slice(0, 40) })));
  }
  if (!/^[a-z0-9-]{1,60}$/.test(id)) return Promise.reject(new Error(t('車款 id 格式不正確')));
  if (!bikes.has(id)) {
    bikes.set(id, getJSON(`bikes/${id}.json`).then(registerBike).catch((e) => { bikes.delete(id); throw e; }));
  }
  return bikes.get(id);
}
/** 滑過車款卡片時預先載入（失敗不打擾使用者，真的選到時會再試一次並顯示錯誤） */
export const prefetchBike = (id) => { loadBike(id).catch((e) => console.warn('[BikeLab] 預載車款失敗，選取時會重試', e.message)); };
let licenses = null;
/** 授權清單（tools/gen-licenses.mjs 產生）；開啟「關於與授權」才下載 */
export function loadLicenses() {
  licenses ??= getJSON('licenses.json').catch((e) => { licenses = null; throw e; });
  return licenses;
}
