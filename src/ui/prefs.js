// 導覽列右側：語言（中／EN）與貨幣（NT$／US$）切換
import { LANG, setLang, t } from '../i18n.js';
import { currency, setCurrency, onCurrencyChange, loadRate, rateNote } from '../currency.js';

export function initPrefs(nav, onCurrency) {
  const box = document.createElement('div');
  box.className = 'prefs';
  box.innerHTML = `
    <div class="seg" role="group" aria-label="${t('語言')}">
      <button data-lang="zh" lang="zh-Hant">中</button><button data-lang="en" lang="en">EN</button>
    </div>
    <div class="seg" role="group" aria-label="${t('貨幣')}">
      <button data-cur="TWD">NT$</button><button data-cur="USD">US$</button>
    </div>`;
  nav.prepend(box);
  const sync = () => {
    box.querySelectorAll('[data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === LANG)));
    box.querySelectorAll('[data-cur]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cur === currency())));
    const usd = box.querySelector('[data-cur="USD"]');
    usd.title = rateNote();
    box.querySelector('[data-cur="TWD"]').title = t('新台幣（資料原始幣別）');
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.lang && b.dataset.lang !== LANG) setLang(b.dataset.lang);
    if (b.dataset.cur) setCurrency(b.dataset.cur);
  });
  onCurrencyChange(() => { sync(); onCurrency?.(); });
  sync();
  loadRate().then(sync);   // 即時匯率回來後更新 tooltip（若正在顯示美金，onCurrencyChange 會重新顯示價格）
}
