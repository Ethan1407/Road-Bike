// npm run build-models [-- <bike-id> ...]：用 Blender 生成車架模型，再壓縮並更新 manifest
// 沒指定車款時，生成 public/data/bikes/ 的全部車款（目前先試做 dogma-f、madone-gen8：npm run build-models -- dogma-f madone-gen8）
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function findBlender() {
  if (process.env.BLENDER && existsSync(process.env.BLENDER)) return process.env.BLENDER;
  const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  for (const b of bases) {
    const dir = join(b, 'Blender Foundation');
    if (!existsSync(dir)) continue;
    for (const v of readdirSync(dir).sort().reverse()) { const exe = join(dir, v, 'blender.exe'); if (existsSync(exe)) return exe; }
  }
  try { execFileSync('blender', ['--version'], { stdio: 'ignore' }); return 'blender'; } catch { return null; }
}
const blender = findBlender();
if (!blender) { console.error('找不到 Blender。請先安裝（winget install --id BlenderFoundation.Blender -e），或設定環境變數 BLENDER=<blender.exe 路徑>'); process.exit(1); }
const args = process.argv.slice(2);
const firstFlag = args.findIndex((a) => a.startsWith('--'));
const ids = firstFlag < 0 ? args : args.slice(0, firstFlag);   // 車款 id 寫在最前面
const extra = firstFlag < 0 ? [] : args.slice(firstFlag);           // 其餘（--size 54 --voxel 0.0016…）原樣傳給 Blender 腳本
const all = readdirSync(join(ROOT, 'public', 'data', 'bikes')).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));
for (const id of ids.length ? ids : all) {
  console.log(`\n=== ${id} ===`);
  execFileSync(blender, ['-b', '--factory-startup', '-P', join(ROOT, 'tools', 'blender', 'build_frame.py'), '--', id, ...extra], { stdio: 'inherit' });
}
execFileSync(process.execPath, [join(ROOT, 'tools', 'compress-models.mjs')], { stdio: 'inherit' });
