import { test, expect } from '@playwright/test';

// 軟體算圖（SwiftShader）在無 GPU 環境會印效能提示，那不是錯誤
const ignorable = (t) => /GPU stall|GL Driver Message|WebGL: too many errors/i.test(t);

test('首頁載入後沒有 console error', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !ignorable(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.locator('canvas')).toBeVisible();
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  await page.waitForTimeout(1500);
  expect(errors).toEqual([]);
});

test('點選一台車後，網址 hash 與總價會更新', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#[a-z0-9-]+\//);
  const before = await page.evaluate(() => location.hash);
  const price = () => page.locator('.sum-price-num').innerText();
  await page.waitForTimeout(800);
  const priceBefore = await price();
  const id = await page.locator('.bike-card:not(.active)').first().getAttribute('data-id');
  const card = page.locator(`.bike-card[data-id="${id}"]`);
  await openBrandOf(page, id);
  const model = await card.locator('.bike-model').innerText();
  await card.click();
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(new RegExp(`^#${id}/`));
  expect(await page.evaluate(() => location.hash)).not.toBe(before);
  await expect(page.locator('.sum-model')).toHaveText(model);
  // 總價有 0.5 秒補間動畫，等數字穩定後應該和換車前不同
  await expect.poll(async () => { const a = await price(); await page.waitForTimeout(300); return a === (await price()) && a !== priceBefore; }, { timeout: 5000 }).toBe(true);
});

test('資料載入失敗時顯示錯誤與重試，重試後正常顯示', async ({ page }) => {
  let fail = true;
  await page.route('**/data/index.json', (route) => (fail ? route.abort() : route.continue()));
  await page.goto('/');
  await expect(page.locator('.load-fatal')).toBeVisible();
  await expect(page.locator('.load-fatal')).toContainText('資料載入失敗');
  fail = false;
  await page.locator('.load-fatal button').click();
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  await expect(page.locator('.load-fatal')).toHaveCount(0);
});

test('單一車款載入失敗時顯示提示，可重試', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  let fail = true;
  await page.route('**/data/bikes/dogma-f.json', (route) => (fail ? route.abort() : route.continue()));
  await openBrandOf(page, 'dogma-f');
  await page.locator('.bike-card[data-id="dogma-f"]').click();
  await expect(page.locator('.load-toast')).toContainText('無法載入車款');
  fail = false;
  await page.locator('.load-toast button', { hasText: '重試' }).click();
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#dogma-f\//);
});

test('總覽的「換上」會真的換零件', async ({ page }) => {
  await page.goto('/#tarmac-sl8/56');
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  await page.locator('.sum-overview').click();
  const before = await page.evaluate(() => location.hash);
  const btn = page.locator('.ov-rec-list [data-apply]').first();
  await expect(btn).toBeVisible();
  await btn.click();
  await expect.poll(() => page.evaluate(() => location.hash)).not.toBe(before);
});

/** 車款清單依品牌分組（預設只展開目前車款的品牌）：點卡片前先展開它所在的品牌 */
async function openBrandOf(page, id) {
  const group = page.locator(`.brand-group:has(.bike-card[data-id="${id}"])`);
  if (!(await group.evaluate((d) => d.open))) await group.locator('summary').click();
}

test('舊分享連結引用已下架的零件：自動換成替代品並提示「部分零件已更新」', async ({ page }) => {
  await page.goto('/#tarmac-sl8/56?c=integrated&bartape=tape-frame');
  await expect(page.locator('.toast')).toContainText('部分零件已更新');
  await expect(page).toHaveURL(/#tarmac-sl8\/56\?v=1/);                 // 換成新格式（含版本）
  expect(page.url()).not.toContain('integrated');
});

test('分享連結（沒有下架零件）開啟後維持連結裡的車款與零件，不被預設車款蓋掉', async ({ page }) => {
  await page.goto('/#dogma-f/550?v=1&w=c65');
  await expect(page.locator('.sum-price-num')).toContainText('NT$');
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/#dogma-f\/550\?v=1&w=c65/);
});
