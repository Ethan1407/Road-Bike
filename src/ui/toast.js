// 短暫提示（toast）：畫面下方中央，幾秒後自動消失；文字一律 textContent
let el = null, timer = 0;
export function toast(message, ms = 2200) {
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), ms);
}

/**
 * 分享連結：手機（觸控）有系統分享面板就用 Web Share API，否則複製到剪貼簿＋提示；
 * 剪貼簿被擋（非 https 或權限）時讓使用者手動複製。只在使用者按下按鈕時呼叫。
 */
export async function shareLink(url, { title, copiedText, promptText }) {
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); return 'shared'; }
    catch (err) { if (err.name === 'AbortError') return 'cancel'; console.warn('[BikeLab] 系統分享失敗，改為複製連結', err.message); }
  }
  try { await navigator.clipboard.writeText(url); toast(copiedText); return 'copied'; }
  catch (err) { console.warn('[BikeLab] 無法寫入剪貼簿，改為手動複製', err?.message); prompt(promptText, url); return 'prompt'; }
}
