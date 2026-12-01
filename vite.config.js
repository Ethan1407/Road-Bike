import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 兩個頁面：單車配置（index.html）、車款比較（compare.html）
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: { main: resolve(__dirname, 'index.html'), compare: resolve(__dirname, 'compare.html') } } },
  // 單元測試只測 src/logic/（純邏輯，node 環境）；e2e/ 由 Playwright 執行
  test: { include: ['tests/**/*.test.js'], environment: 'node' },
});
