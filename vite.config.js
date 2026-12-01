import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 兩個頁面：單車配置（index.html）、車款比較（compare.html）
export default defineConfig({
  base: './',
  build: { rollupOptions: { input: { main: resolve(__dirname, 'index.html'), compare: resolve(__dirname, 'compare.html') } } },
});
