import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 兩個頁面：單車配置（index.html）、車款比較（compare.html）
export default defineConfig({
  base: './',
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
