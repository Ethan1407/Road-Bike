// 介面語言（繁中／English）
//   選擇順序：網址 ?lang=en|zh → localStorage → 瀏覽器語言（zh* → 中文，其他 → 英文）
//   切換語言會重新載入頁面（3D、清單、資料欄位都以新語言重建，最單純可靠）
//   介面文字：t(中文原文, { 變數 })；英文對照在 src/locales/en.js（tests/i18n.test.js 檢查每個 t() 都有翻譯）
//   資料文字：JSON 物件裡的 en: { name, spec, … } 由 localize() 在載入時套用
import EN from './locales/en.js';

const KEY = 'bikelab-lang';
const pick = () => {
  if (typeof window === 'undefined') return 'zh';
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'zh') return q;
  try { const s = localStorage.getItem(KEY); if (s === 'en' || s === 'zh') return s; }
  catch (e) { console.warn('[BikeLab] 無法讀取語言設定，改用瀏覽器語言', e.message); }
  return /^zh/i.test(navigator.language ?? '') ? 'zh' : 'en';
};
export const LANG = pick();
export const isEn = LANG === 'en';

const warned = new Set();
/** 介面文字：zh 原文為鍵；{name} 會換成 vars.name */
export function t(zh, vars) {
  let s = zh;
  if (isEn) {
    s = EN[zh];
    if (s === undefined) { s = zh; if (!warned.has(zh)) { warned.add(zh); console.warn('[BikeLab] 缺少英文翻譯：', zh); } }
  }
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : s;
}

/** 資料：把物件（含巢狀）的 en 欄位套用到本體（英文模式才做；原地修改並回傳） */
export function localize(o) {
  if (!isEn || !o || typeof o !== 'object') return o;
  if (Array.isArray(o)) { o.forEach(localize); return o; }
  if (o.en && typeof o.en === 'object') Object.assign(o, o.en);
  for (const [k, v] of Object.entries(o)) if (k !== 'en' && v && typeof v === 'object') localize(v);
  return o;
}

export function setLang(lang) {
  let stored = false;
  try { localStorage.setItem(KEY, lang); stored = true; }
  catch (e) { console.warn('[BikeLab] 無法儲存語言設定，改用網址參數', e.message); }
  const u = new URL(location.href);
  if (!stored || u.searchParams.has('lang')) u.searchParams.set('lang', lang);
  if (u.href === location.href) location.reload();   // 只有 hash 相同時 replace 不會重新載入
  else location.replace(u.href);                      // hash 保留，組合不會遺失
}

/** HTML 裡寫死的文字（index.html / compare.html）：文字節點與 aria-label/title/placeholder 有對照就換掉 */
export function translateDom(root = document.body) {
  document.documentElement.lang = isEn ? 'en' : 'zh-Hant';
  if (!isEn) return;
  if (EN[document.title]) document.title = EN[document.title];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const k = n.nodeValue.trim();
    if (k && EN[k] !== undefined) n.nodeValue = n.nodeValue.replace(k, EN[k]);
  }
  for (const el of root.querySelectorAll('[aria-label],[title],[placeholder]')) {
    for (const a of ['aria-label', 'title', 'placeholder']) { const v = el.getAttribute(a); if (v && EN[v] !== undefined) el.setAttribute(a, EN[v]); }
  }
}
