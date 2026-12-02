// 資料載入失敗時的友善提示（不要白畫面）：整頁錯誤（核心資料）或小提示（單一車款），都有「重試」
import { t } from '../i18n.js';
export function showFatalError(err, retry) {
  document.querySelector('.load-fatal')?.remove();
  const box = document.createElement('div');
  box.className = 'load-fatal';
  box.setAttribute('role', 'alert');
  const h = document.createElement('h2'); h.textContent = t('資料載入失敗');
  const p = document.createElement('p'); p.textContent = t('可能是網路不穩或伺服器暫時無法連線。請檢查網路後再試一次。');
  const d = document.createElement('p'); d.className = 'muted'; d.textContent = String(err?.message ?? err);
  const b = document.createElement('button'); b.className = 'rec-btn'; b.textContent = t('重試');
  b.addEventListener('click', () => { box.remove(); retry(); });
  box.append(h, p, d, b);
  document.body.append(box);
  console.warn('[BikeLab] 核心資料載入失敗', err);
}

export function showToastError(message, retry) {
  document.querySelector('.load-toast')?.remove();
  const toast = document.createElement('div');
  toast.className = 'load-toast';
  toast.setAttribute('role', 'alert');
  const span = document.createElement('span'); span.textContent = message;
  toast.append(span);
  if (retry) {
    const b = document.createElement('button'); b.textContent = t('重試');
    b.addEventListener('click', () => { toast.remove(); retry(); });
    toast.append(b);
  }
  const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', t('關閉'));
  x.addEventListener('click', () => toast.remove());
  toast.append(x);
  document.body.append(toast);
}
