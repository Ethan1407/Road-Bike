// 「關於與授權」視窗：聲明、資料來源、隱私、第三方授權（全文由 public/data/licenses.json 提供）
//   兩頁共用；由頁尾的 .about-link 按鈕開啟。授權文字一律 textContent 放入，不用 innerHTML
import { t } from '../i18n.js';
import { loadLicenses } from '../dataLoader.js';
import { RATE_CREDIT } from '../currency.js';

const CONTACT = 'contact@example.com';   // TODO：上線前換成實際聯絡信箱（目前為佔位）
const VERCEL_PRIVACY = 'https://vercel.com/docs/analytics/privacy-policy';
const STORAGE_KEYS = [
  ['bikelab-lang', t('介面語言')],
  ['bikelab-currency', t('顯示貨幣')],
  ['bikelab-usd-twd', t('USD→TWD 匯率快取（一個數字＋日期，24 小時內不重抓）')],
  ['bikelab-custom-bikes', t('你輸入過的自訂車款名稱（最多 12 筆）')],
  ['bikelab-collapsed', t('左右欄收合狀態')],
  ['bikelab-summary-collapsed', t('總結區收合狀態')],
];

const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;

function staticHtml() {
  return `
  <section>
    <h3>${t('關於 BikeLab')}</h3>
    <p>${t('BikeLab 是非營利的個人作品，用 3D 模擬公路車／三鐵車的零件搭配、價格與重量，方便比較與選購前參考。')}</p>
  </section>
  <section>
    <h3>${t('聲明')}</h3>
    <ul>
      <li>${t('本站與任何自行車或零件品牌無合作、贊助或授權關係；品牌名稱、型號與商標屬各權利人所有，僅用於識別產品。')}</li>
      <li>${t('網站上的 3D 車架與零件皆為本站自行建模的近似外型，並非原廠模型或原廠圖面；不使用品牌 Logo 或字標。')}</li>
      <li>${t('標示「推估車款」的車款，外型、幾何、重量與價格都是程式依車型推估，並非原廠資料。')}</li>
      <li>${t('價格、重量與規格為參考值，每項附來源與查價日期；實際以各品牌與店家公告為準。')}</li>
    </ul>
  </section>
  <section>
    <h3>${t('資料來源')}</h3>
    <ul>
      <li>${t('零件與車款資料來自各品牌官網與公開評測，來源網址見零件面板的「來源 ↗」。')}</li>
      <li>${t('美金換算：')}${link(RATE_CREDIT.url, RATE_CREDIT.text)}${t('（每日更新；只在你的瀏覽器取用 USD→TWD 一個匯率，本站不轉發、不公開原始匯率資料）。取得失敗時使用備用匯率，匯率為參考值。')}</li>
    </ul>
  </section>
  <section>
    <h3>${t('隱私')}</h3>
    <ul>
      <li>${t('身高、跨下長等尺寸資料只在你的瀏覽器內計算推薦尺寸，不會上傳或儲存。')}</li>
      <li>${t('本站使用 Vercel Web Analytics 統計瀏覽量：不使用 Cookie，以每日重置的雜湊識別訪客，只收集匿名彙總資料（頁面、來源網址、國家、裝置／瀏覽器類型）。')}${link(VERCEL_PRIVACY, t('Vercel 隱私說明'))}</li>
      <li>${t('另使用自架的流量統計（my-analytics-azure.vercel.app，Umami 相容）：不使用 Cookie，記錄頁面網址、來源網址、頁面標題、螢幕尺寸與瀏覽器語言；網頁發生程式錯誤時會回報已去除網址參數、email 與金鑰字樣的錯誤訊息，用來修正問題。資料只用於本站統計，不出售、不分享。')}</li>
      <li>${t('瀏覽器 localStorage 只存以下偏好設定，不含個人資料：')}
        <ul class="about-keys">${STORAGE_KEYS.map(([k, d]) => `<li><code>${k}</code> ${d}</li>`).join('')}</ul></li>
      <li>${t('會連線的第三方服務：Google Fonts（字型）、ExchangeRate-API（匯率，僅在顯示美金時）、Vercel（網站主機與流量統計）、my-analytics-azure.vercel.app（自架流量統計）。')}</li>
      <li>${t('分享連結只包含車款與零件 id，不含任何個人資料。')}</li>
    </ul>
  </section>
  <section>
    <h3>${t('聯絡')}</h3>
    <p>${t('資料錯誤、權利人通知或其他問題：')}<a href="mailto:${CONTACT}">${CONTACT}</a></p>
  </section>
  <section class="about-lic">
    <h3>${t('開放原始碼授權')}</h3>
    <p class="muted">${t('以下為網站實際載入的第三方元件與素材。開發與建模工具（Vite、Vitest、Playwright、Blender 腳本、glTF-Transform 等）不會打包進網站，不在此列。')}</p>
    <div class="about-lic-list"><p class="muted">${t('載入中…')}</p></div>
  </section>
  <p class="about-copy">${t('© 2026 Ethan1407（本站程式與設計）')}</p>`;
}

function renderLicenses(box, lic) {
  box.replaceChildren();
  for (const x of lic.bundled) {
    const d = document.createElement('details');
    const s = document.createElement('summary');
    s.textContent = `${x.name}${x.version ? ' ' + x.version : ''} — ${x.license}`;
    const a = document.createElement('a'); a.href = x.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = x.url;
    const pre = document.createElement('pre'); pre.textContent = x.text;
    d.append(s, a, pre); box.append(d);
  }
  const ul = document.createElement('ul');
  for (const x of lic.assets) {
    const li = document.createElement('li');
    const a = document.createElement('a'); a.href = x.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = x.name;
    const l = document.createElement('a'); l.href = x.licenseUrl; l.target = '_blank'; l.rel = 'noopener noreferrer'; l.textContent = x.license;
    li.append(a, ` — ${x.by} · `, l, x.via ? t('（經由 {via} 載入）', { via: x.via }) : '');
    ul.append(li);
  }
  box.append(ul);
}

let dlg = null;
export function openAbout() {
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'about-dialog';
    dlg.innerHTML = `<div class="about-wrap">
      <header class="cmp-header"><h2>${t('關於與授權')}</h2><button class="cmp-close" aria-label="${t('關閉')}">×</button></header>
      <div class="about-body">${staticHtml()}</div></div>`;
    document.body.append(dlg);
    dlg.querySelector('.cmp-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    const box = dlg.querySelector('.about-lic-list');
    loadLicenses().then((lic) => renderLicenses(box, lic)).catch((e) => {
      console.warn('[BikeLab] 授權清單載入失敗', e.message);
      box.replaceChildren(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('授權清單載入失敗：three.js（MIT）、meshoptimizer（MIT）、Archivo／IBM Plex Mono（OFL 1.1）、Poly Haven HDRI（CC0）') }));
    });
  }
  dlg.showModal();
}

/** 綁定頁尾按鈕（兩頁共用）；網址 ?about 直接打開（方便截圖與連結） */
export function initAbout() {
  for (const b of document.querySelectorAll('.about-link')) b.addEventListener('click', openAbout);
  if (new URLSearchParams(location.search).has('about')) openAbout();
}
