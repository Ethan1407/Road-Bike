// 測試前載入 public/data/ 的資料（和網站 dataLoader 讀的是同一批檔案），並註冊所有車款
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setCoreData, registerBike } from '../src/logic/data.js';

const root = join(process.cwd(), 'public', 'data');
const read = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'));
setCoreData({ index: { finishes: read('finishes.json'), bikes: [] }, parts: read('parts.json'), templates: read('templates.json') });
for (const f of readdirSync(join(root, 'bikes')).filter((x) => x.endsWith('.json')).sort()) registerBike(read(join('bikes', f)));
