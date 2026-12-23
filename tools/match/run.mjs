// npm run match -- <bike-id> <side|front|frame>
//   1. 啟動 Vite 開發伺服器（match 模式只在開發模式存在）
//   2. Playwright 開 ?match=…，取得剪影與一般材質的算圖（正交相機、白底）＋軸心座標
//   3. 執行 tools/match/compare.py（OpenCV）：IoU、並排圖、疊圖、差異熱圖、各區域差異
//   結果在 tools/match/out/<bike>-<view>/（.gitignore）
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [bike = 'tarmac-sl8', view = 'side', sizeArg] = process.argv.slice(2);   // 第三個參數可覆寫尺寸（找出照片是哪個尺寸用）
if (!/^[a-z0-9-]+$/.test(bike) || !['side', 'front', 'frame'].includes(view)) { console.error('用法：npm run match -- <bike-id> <side|front|frame>'); process.exit(1); }
const cfg = JSON.parse(readFileSync(join(ROOT, 'tools/match/config.json'), 'utf8'))[bike];
if (!cfg?.views?.[view]) { console.error(`tools/match/config.json 沒有 ${bike} 的 ${view} 設定`); process.exit(1); }
const vc = cfg.views[view];
const photo = join(ROOT, 'tools/refs', bike, vc.photo);
if (!existsSync(photo)) { console.error(`缺少參考照片：tools/refs/${bike}/${vc.photo}`); process.exit(1); }
const out = join(ROOT, 'tools/match/out', `${bike}-${view}${sizeArg ? '-' + sizeArg : ''}`);
mkdirSync(out, { recursive: true });

// Python：優先用 py 啟動器（Windows），其次 python3／python
function findPython() {
  for (const [cmd, args] of [['py', ['-3']], ['python3', []], ['python', []]]) {
    const r = spawnSync(cmd, [...args, '-c', 'import cv2, numpy; print("ok")'], { encoding: 'utf8' });
    if (r.stdout?.includes('ok')) return [cmd, args];
  }
  return null;
}
const py = findPython();
if (!py) { console.error('找不到裝有 opencv-python 與 numpy 的 Python'); process.exit(1); }

const server = await createServer({ root: ROOT, logLevel: 'error', server: { port: 5288, strictPort: false } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'zh-TW' });
  page.on('pageerror', (e) => console.warn('[頁面錯誤]', e.message));
  page.on('console', (msg) => { if (/BikeLab|match/.test(msg.text()) && msg.type() !== 'log') console.log('[頁面]', msg.text()); });
  // frame 視角：只留車架（零件全部隱藏），對應只有車架的官網照片
  const parts = vc.frameOnly ? [] : cfg.parts ?? [];
  const q = new URLSearchParams({ match: bike, view: view === 'front' ? 'front' : 'side', size: sizeArg ?? cfg.size ?? '', parts: parts.join(','), ...(vc.frameOnly ? { frameOnly: '1' } : {}), ...(!vc.frameOnly && cfg.pose?.crankPhi !== undefined ? { crankPhi: String(cfg.pose.crankPhi) } : {}), ...(!vc.frameOnly && cfg.pose?.saddleMm ? { saddleMm: String(cfg.pose.saddleMm) } : {}) });
  await page.goto(`${url}?${q}`);
  await page.waitForFunction(() => window.__match?.ready, null, { timeout: 120000 });
  const m = await page.evaluate(() => window.__match);
  const save = (name, dataUrl) => writeFileSync(join(out, name), Buffer.from(dataUrl.split(',')[1], 'base64'));
  save('render-silhouette.png', m.silhouette);
  save('render.png', m.normal);
  const { silhouette, normal, ...meta } = m;
  writeFileSync(join(out, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log(`算圖 ${m.width}×${m.height}`);
} finally {
  await browser.close();
  await server.close();
}

const args = [...py[1], join(ROOT, 'tools/match/compare.py'), '--photo', photo, '--render', join(out, 'render-silhouette.png'), '--normal', join(out, 'render.png'),
  '--meta', join(out, 'meta.json'), '--out', out, '--view', view === 'front' ? 'front' : 'side'];
if (vc.axles) args.push('--axles', vc.axles.join(','));
if (vc.frameOnly) args.push('--frame');
const r = spawnSync(py[0], args, { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
process.stdout.write(r.stdout ?? '');
if (r.status !== 0) { process.stderr.write(r.stderr ?? ''); process.exit(r.status ?? 1); }
console.log(`輸出：${join('tools/match/out', `${bike}-${view}`)}（a_side_by_side.jpg、b_overlay.jpg、c_heatmap.png、result.json）`);
