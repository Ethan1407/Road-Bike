// 產生 public/data/licenses.json：網站實際打包／載入的第三方元件與授權全文
//   - package.json dependencies（執行依賴）逐一讀 node_modules/<pkg>/LICENSE；缺授權檔就失敗（prebuild 會擋下）
//   - three.js 內附、實際打包的 meshopt 解碼器：讀檔頭的授權聲明
//   - 不打包、從外部載入或只放檔案的素材（字型、HDRI）列名稱、授權與連結
//   devDependencies（vite、vitest、playwright、gltf-transform、meshoptimizer…）只在開發／建模時使用，不進網站，不列入
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const out = { generatedFrom: 'tools/gen-licenses.mjs', bundled: [], assets: [] };
const fail = (msg) => { console.error(`✗ gen-licenses：${msg}`); process.exit(1); };

for (const name of Object.keys(pkg.dependencies ?? {})) {
  const dir = join(root, 'node_modules', name);
  if (!existsSync(dir)) fail(`找不到 node_modules/${name}，請先 npm install`);
  const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
  if (!file) fail(`${name} 沒有 LICENSE 檔，無法列出授權全文`);
  out.bundled.push({ name, version: meta.version, license: meta.license, url: meta.homepage ?? `https://www.npmjs.com/package/${name}`, text: readFileSync(join(dir, file), 'utf8').trim() });
}

// three.js 附帶的 meshopt 解碼器（GLTFLoader.setMeshoptDecoder，打包進 three chunk）
const mo = join(root, 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js');
if (existsSync(mo)) {
  const head = readFileSync(mo, 'utf8').split('\n').slice(0, 2).map((l) => l.replace(/^\/\/\s?/, '').trim());
  const copyright = head.find((l) => /copyright/i.test(l))?.replace(/\s*\([^)]*@[^)]*\)/, '') ?? '';   // 不轉載作者 email
  if (!/MIT/.test(head.join(' '))) fail('meshopt_decoder 授權聲明不是 MIT，請人工確認');
  const mit = out.bundled.find((x) => x.name === 'three')?.text ?? '';
  out.bundled.push({ name: 'meshoptimizer (meshopt_decoder, bundled with three.js)', license: 'MIT', url: 'https://github.com/zeux/meshoptimizer',
    text: `${copyright}\n\n${mit.replace(/^The MIT License[\s\S]*?Copyright[^\n]*\n/, '').trim()}` });
}

out.assets.push(
  { name: 'Archivo', kind: 'font', license: 'SIL Open Font License 1.1', by: 'Omnibus-Type', url: 'https://fonts.google.com/specimen/Archivo', licenseUrl: 'https://openfontlicense.org', via: 'Google Fonts' },
  { name: 'IBM Plex Mono', kind: 'font', license: 'SIL Open Font License 1.1', by: 'IBM', url: 'https://fonts.google.com/specimen/IBM+Plex+Mono', licenseUrl: 'https://openfontlicense.org', via: 'Google Fonts' },
  { name: 'Studio Small 09 (HDRI)', kind: 'hdri', license: 'CC0 1.0', by: 'Poly Haven', url: 'https://polyhaven.com/a/studio_small_09', licenseUrl: 'https://polyhaven.com/license', file: 'public/env/studio_small_09_1k.hdr' },
);
for (const a of out.assets) if (a.file && !existsSync(join(root, a.file))) console.warn(`! gen-licenses：列出的素材 ${a.file} 不存在（若已移除請一併刪掉這筆）`);

writeFileSync(join(root, 'public/data/licenses.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`✓ licenses.json：${out.bundled.length} 個打包元件、${out.assets.length} 項素材`);
