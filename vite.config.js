import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import traceServer from './tools/trace-server.mjs';

// 社群預覽（og:url／og:image）需要絕對網址：SITE_URL（自訂網域時設定）→ Vercel 建置時提供的正式網址 → 預設值
const SITE_URL = (process.env.SITE_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
  || 'https://road-bike.vercel.app').replace(/\/$/, '');
const siteUrl = () => ({ name: 'bikelab-site-url', transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', SITE_URL) });

// 兩個頁面：單車配置（index.html）、車款比較（compare.html）
// tools/trace.html（描圖工具）只在 npm run dev 時可用：不在 build 入口內，存檔端點也只在開發伺服器掛上
export default defineConfig({
  base: './',
  plugins: [traceServer(__dirname), siteUrl()],
  build: {
    emptyOutDir: true,
    rollupOptions: {
      input: { main: resolve(__dirname, 'index.html'), compare: resolve(__dirname, 'compare.html') },
      // three.js 獨立成一個 chunk：版本不變就能一直用瀏覽器快取，改網站程式不會讓使用者重新下載
      output: { manualChunks: (id) => (id.includes('node_modules/three') ? 'three' : undefined) },
    },
  },
  // 單元測試只測 src/logic/（純邏輯，node 環境）；e2e/ 由 Playwright 執行
  test: { include: ['tests/**/*.test.js'], environment: 'node', setupFiles: ['tests/setup.js'] },
});
