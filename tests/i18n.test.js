// 英文版完整性：介面每個 t('…') 與 HTML 寫死的中文都要有英文；資料 JSON 每個中文顯示欄位都要有 en 對照
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import EN from '../src/locales/en.js';

const CJK = /[一-鿿]/;
const files = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

/** 原始碼裡所有 t('字面字串')（含不帶 ${} 的模板字串） */
export function uiKeys() {
  const keys = new Set();
  for (const f of files('src').filter((x) => x.endsWith('.js') && !x.includes('locales'))) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'([^'\n]*)'/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\bt\(\s*`([^`]*)`/g)) if (!m[1].includes('${')) keys.add(m[1]);
  }
  for (const f of ['index.html', 'compare.html']) {
    const html = readFileSync(f, 'utf8').replace(/<script[\s\S]*?<\/script>|<!--[\s\S]*?-->/g, '');
    for (const m of html.matchAll(/>([^<>]*)</g)) if (CJK.test(m[1])) keys.add(m[1].trim());
    for (const m of html.matchAll(/(?:aria-label|title|placeholder)="([^"]*)"/g)) if (CJK.test(m[1])) keys.add(m[1]);
  }
  return keys;
}

describe('英文版', () => {
  it('每個介面字串都有英文翻譯', () => {
    const missing = [...uiKeys()].filter((k) => EN[k] === undefined);
    expect(missing).toEqual([]);
  });

  it('英文翻譯的 {變數} 與中文原文一致、且不含中文', () => {
    const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    const bad = Object.entries(EN).filter(([zh, en]) => vars(zh) !== vars(en) || CJK.test(en));
    expect(bad).toEqual([]);
  });

  it('資料 JSON 的中文顯示欄位都有 en 對照', () => {
    const FIELDS = ['name', 'spec', 'priceRef', 'reason', 'type', 'label'];
    const missing = [];
    const walk = (o, where) => {
      if (Array.isArray(o)) return o.forEach((x, i) => walk(x, `${where}[${i}]`));
      if (!o || typeof o !== 'object') return;
      for (const f of FIELDS) if (typeof o[f] === 'string' && CJK.test(o[f]) && !(o.en?.[f] && !CJK.test(o.en[f]))) missing.push(`${where}.${f}: ${o[f]}`);
      for (const [k, v] of Object.entries(o)) if (k !== 'en') walk(v, `${where}.${k}`);
    };
    for (const f of files('public/data').filter((x) => x.endsWith('.json'))) walk(JSON.parse(readFileSync(f, 'utf8')), f);
    expect(missing).toEqual([]);
  });
});
