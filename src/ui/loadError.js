// 資料載入失敗時的友善提示（不要白畫面）：整頁錯誤（核心資料）或小提示（單一車款），都有「重試」
export function showFatalError(err, retry) {
  document.querySelector('.load-fatal')?.remove();
  const box = document.createElement('div');
  box.className = 'load-fatal';
  box.setAttribute('role', 'alert');
  const h = document.createElement('h2'); h.textContent = '資料載入失敗';
  const p = document.createElement('p'); p.textContent = '可能是網路不穩或伺服器暫時無法連線。請檢查網路後再試一次。';
  const d = document.createElement('p'); d.className = 'muted'; d.textContent = String(err?.message ?? err);
  const b = document.createElement('button'); b.className = 'rec-btn'; b.textContent = '重試';
  b.addEventListener('click', () => { box.remove(); retry(); });
  box.append(h, p, d, b);
  document.body.append(box);
  console.warn('[BikeLab] 核心資料載入失敗', err);
}

export function showToastError(message, retry) {
  document.querySelector('.load-toast')?.remove();
  const t = document.createElement('div');
  t.className = 'load-toast';
  t.setAttribute('role', 'alert');
  const span = document.createElement('span'); span.textContent = message;
  t.append(span);
  if (retry) {
    const b = document.createElement('button'); b.textContent = '重試';
    b.addEventListener('click', () => { t.remove(); retry(); });
    t.append(b);
  }
  const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', '關閉');
  x.addEventListener('click', () => t.remove());
  t.append(x);
  document.body.append(t);
}
