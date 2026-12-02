// 把 Blender 輸出的網格組成壓縮過的 glb，並更新 manifest.json
//   輸入：public/models/frames/<id>/<size>.mesh.bin＋.meta.json（＋.ao.jpg）（由 tools/blender/build_frame.py 產生）
//   輸出：<size>.glb（Meshopt 幾何壓縮＋量化；AO 貼圖寫成 occlusionTexture；extras.uvMeters 給網頁設定碳纖維紋路尺寸）
// （本機 Smart App Control 擋住 Blender 內建 Python 的 ctypes，Blender 的 glTF 匯出器無法使用，所以在這裡組 glb）
import { readdirSync, readFileSync, existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, meshopt, prune, dedup } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models', 'frames');
await MeshoptEncoder.ready; await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

async function assemble(dir, label) {
  const base = join(dir, label);
  const meta = JSON.parse(readFileSync(base + '.meta.json', 'utf8'));
  const bin = readFileSync(base + '.mesh.bin');
  const n = meta.triangles * 3;
  const f32 = new Float32Array(bin.buffer, bin.byteOffset, n * 8);       // 位置 3＋法線 3＋UV 2（各自連續存放）
  const position = f32.slice(0, n * 3), normal = f32.slice(n * 3, n * 6), uv = f32.slice(n * 6, n * 8);
  for (let i = 1; i < uv.length; i += 2) uv[i] = 1 - uv[i];               // Blender UV 原點在左下，glTF 在左上
  const indices = new Uint32Array(bin.buffer.slice(bin.byteOffset + n * 32, bin.byteOffset + n * 36));

  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (arr, type) => doc.createAccessor().setArray(arr).setType(type).setBuffer(buffer);
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', acc(position, 'VEC3'))
    .setAttribute('NORMAL', acc(normal, 'VEC3'))
    .setAttribute('TEXCOORD_0', acc(uv, 'VEC2'))
    .setIndices(acc(indices, 'SCALAR'));
  const mat = doc.createMaterial('frame').setRoughnessFactor(0.4).setMetallicFactor(0);
  if (existsSync(base + '.ao.jpg')) {
    const tex = doc.createTexture('frame_ao').setImage(readFileSync(base + '.ao.jpg')).setMimeType('image/jpeg');
    mat.setOcclusionTexture(tex);
  }
  prim.setMaterial(mat);
  const mesh = doc.createMesh('frame').addPrimitive(prim);
  const node = doc.createNode('frame').setMesh(mesh).setExtras({ uvMeters: meta.uvMeters });
  doc.createScene('frame').addChild(node);
  await doc.transform(weld(), dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(base + '.glb', doc);
  const kb = Math.round(statSync(base + '.glb').size / 1024);
  for (const ext of ['.mesh.bin', '.meta.json', '.ao.jpg']) if (existsSync(base + ext)) unlinkSync(base + ext);
  console.log(`${dirname(base).split(/[\\/]/).pop()}/${label}.glb：${meta.triangles} 三角形，${kb} KB${kb > 300 ? '（超過 300 KB 目標）' : ''}`);
}

if (!existsSync(root)) { console.log('沒有 public/models/frames/，略過'); process.exit(0); }
const manifest = {};
for (const id of readdirSync(root).filter((d) => statSync(join(root, d)).isDirectory())) {
  const dir = join(root, id);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.meta.json'))) await assemble(dir, f.replace('.meta.json', ''));
  const sizes = readdirSync(dir).filter((x) => x.endsWith('.glb')).map((x) => x.replace('.glb', ''));
  if (sizes.length) manifest[id] = sizes;
}
writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
console.log('manifest.json：', JSON.stringify(manifest));
