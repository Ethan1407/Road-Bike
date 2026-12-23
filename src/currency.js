// 貨幣：資料一律以新台幣（TWD）為基準，顯示時可換成美金（USD）
//   匯率：open.er-api.com（免金鑰、每日更新）；快取 24 小時在 localStorage（只存 USD→TWD 一個數字，不轉發原始資料）；抓不到時用備用匯率並標示「約」
//   預設：中文 → NT$，英文 → US$；使用者切換後記住
import { isEn, t } from './i18n.js';

const KEY = 'bikelab-currency', RATE_KEY = 'bikelab-usd-twd';
const FALLBACK = 32.9;            // 備用匯率（1 USD ≈ 32.9 TWD，2026-12 參考值）；即時匯率取得失敗才用
const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
const MAX_AGE = 24 * 3600e3;          // 免費版每日更新，24 小時快取即可

const read = (k) => { try { return localStorage.getItem(k); } catch (e) { console.warn('[BikeLab] 無法讀取 localStorage', e.message); return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { console.warn('[BikeLab] 無法寫入 localStorage', e.message); } };

let cur = read(KEY);
if (cur !== 'TWD' && cur !== 'USD') cur = isEn ? 'USD' : 'TWD';
export const rate = { usdTwd: FALLBACK, date: null, live: false };
{ // 先用快取的匯率（即使過期也比備用值準），再背景更新
  try { const c = JSON.parse(read(RATE_KEY) ?? 'null'); if (c && c.usdTwd > 10 && c.usdTwd < 100) Object.assign(rate, { usdTwd: c.usdTwd, date: c.date, live: true, at: c.at }); }
  catch (e) { console.warn('[BikeLab] 匯率快取格式錯誤，重新取得', e.message); }
}

const listeners = new Set();
export const onCurrencyChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn(cur));
export const currency = () => cur;
export function setCurrency(c) { if (c !== cur && (c === 'TWD' || c === 'USD')) { cur = c; write(KEY, c); emit(); } }

/** 背景取得即時匯率；成功且數值合理才採用（白名單：10–100 之間的數字） */
export async function loadRate() {
  if (rate.at && Date.now() - rate.at < MAX_AGE) return rate;
  try {
    const res = await fetch(RATE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const v = Number(j?.rates?.TWD);
    if (!(v > 10 && v < 100)) throw new Error('匯率數值不合理');
    Object.assign(rate, { usdTwd: v, date: j.time_last_update_utc ? new Date(j.time_last_update_utc).toISOString().slice(0, 10) : null, live: true, at: Date.now() });
    write(RATE_KEY, JSON.stringify({ usdTwd: rate.usdTwd, date: rate.date, at: rate.at }));
    if (cur === 'USD') emit();
  } catch (e) {
    console.warn(`[BikeLab] 無法取得即時匯率，${rate.live ? '沿用上次的匯率' : `改用備用匯率 ${FALLBACK}`}：`, e.message);
  }
  return rate;
}

const fmt = (n) => Math.round(n).toLocaleString('en-US');
/** 金額（輸入為 TWD）→ 目前貨幣的數字 */
export const convert = (twd) => (cur === 'USD' ? twd / rate.usdTwd : twd);
/** 顯示用：NT$ 123,456 或 US$ 3,919 */
export const money = (twd) => (cur === 'USD' ? 'US$ ' : 'NT$ ') + fmt(convert(twd));
/** 帶正負號的差額：+NT$ 1,200 / −US$ 38 */
export const moneyDelta = (twd) => (twd < 0 ? '−' : '+') + money(Math.abs(twd));
/** 匯率說明（給 tooltip／註腳） */
export const rateNote = () => (rate.live
  ? t('1 USD = {r} TWD（{d} 匯率，僅供參考）', { r: rate.usdTwd.toFixed(2), d: rate.date ?? '' })
  : t('1 USD ≈ {r} TWD（匯率為參考值，目前無法取得即時匯率）', { r: rate.usdTwd }));
/** ExchangeRate-API Open Access 的使用條款要求顯示來源連結（只在顯示 US$ 時出現） */
export const RATE_CREDIT = { text: 'Rates By Exchange Rate API', url: 'https://www.exchangerate-api.com' };
/** 產生來源連結元素（textContent，不用 innerHTML） */
export function rateCreditEl(doc = document) {
  const a = doc.createElement('a');
  a.className = 'rate-credit'; a.href = RATE_CREDIT.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  a.textContent = RATE_CREDIT.text;
  return a;
}
