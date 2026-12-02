import { defineConfig } from '@playwright/test';

// 冒煙測試：使用本機已安裝的 Chrome（channel: 'chrome'），不另外下載瀏覽器；WebGL 用 SwiftShader 軟體算圖
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:5173',
    channel: 'chrome',
    headless: true,
    locale: 'zh-TW',   // 網頁依瀏覽器語言選中／英文與預設貨幣；測試固定用繁中＋NT$
    launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: { command: 'npx vite --port 5173 --strictPort', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
});
