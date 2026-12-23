// 描圖工具（tools/trace.html）的開發伺服器端點：只在 npm run dev 時掛上（apply: 'serve'），不會進入正式版
//   GET  /__trace/refs                 → tools/refs/ 裡的參考照片清單
//   GET  /__trace/profile?bike=<id>    → 讀 src/data/profiles/<id>.json（沒有回 404）
//   POST /__trace/profile?bike=<id>    → 驗證後寫入 src/data/profiles/<id>.json
// 安全：bike id 白名單（必須是 public/data/bikes/<id>.json 存在的車款）、內容限制大小並逐欄驗證，只寫入固定資料夾
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PARTS = new Set(['headTube', 'topTube', 'downTube', 'seatTube', 'seatstay', 'chainstay', 'seatpost', 'fork', 'bb', 'dropout', 'cockpit', 'storage', 'bento']);
const CURVES = new Set(['upper', 'lower', 'path']);
const MAX_BODY = 1 << 20;

const isPt = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 5000);

/** 只保留已知欄位；任何格式不符就丟錯（回 400） */
function sanitize(id, body) {
  if (!body || typeof body !== 'object') throw new Error('內容不是物件');
  const src = body.source ?? {};
  const out = {
    bike: id,
    size: String(body.size ?? '').slice(0, 8),
    version: 1,
    units: 'mm',
    origin: 'BB',
    axes: '+x 車頭、+y 上（與網頁座標相同）；upper = 由起點往終點看的左側（+法線）',
    source: {
      file: String(src.file ?? '').replace(/[^\w.-]/g, '').slice(0, 80),
      width: Number(src.width) | 0, height: Number(src.height) | 0,
      rearAxlePx: isPt(src.rearAxlePx) ? src.rearAxlePx : null,
      frontAxlePx: isPt(src.frontAxlePx) ? src.frontAxlePx : null,
      mmPerPx: Number.isFinite(src.mmPerPx) ? src.mmPerPx : null,
      mirrored: !!src.mirrored,
    },
    parts: {},
  };
  for (const [name, part] of Object.entries(body.parts ?? {})) {
    if (!PARTS.has(name)) throw new Error(`未知的零件 ${name}`);
    const o = { kind: part.kind === 'outline' ? 'outline' : 'tube' };
    if (part.auto) o.auto = true;
    for (const [c, pts] of Object.entries(part)) {
      if (c === 'kind' || c === 'auto') continue;
      if (!CURVES.has(c)) throw new Error(`${name} 有未知欄位 ${c}`);
      if (!Array.isArray(pts) || pts.length < 4 || (pts.length - 1) % 3 || !pts.every(isPt)) throw new Error(`${name}.${c} 不是貝茲控制點陣列（3n+1 個 [x,y]）`);
      o[c] = pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }
    out.parts[name] = o;
  }
  return out;
}

export default function traceServer(root) {
  const refs = join(root, 'tools', 'refs');
  const outDir = join(root, 'src', 'data', 'profiles');
  const bikeOk = (id) => /^[a-z0-9-]{1,60}$/.test(id ?? '') && existsSync(join(root, 'public', 'data', 'bikes', `${id}.json`));
  const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(obj)); };

  return {
    name: 'bikelab-trace',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__trace', (req, res) => {
        const u = new URL(req.url, 'http://x');
        try {
          if (u.pathname === '/refs' && req.method === 'GET') {
            const files = existsSync(refs) ? readdirSync(refs).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort() : [];
            return send(res, 200, files.map((f) => ({ file: f, bike: (f.match(/^([a-z0-9-]+)-side\.\w+$/) ?? [])[1] ?? null })));
          }
          if (u.pathname === '/profile') {
            const id = u.searchParams.get('bike');
            if (!bikeOk(id)) return send(res, 400, { error: '車款 id 不存在' });
            const file = join(outDir, `${id}.json`);
            if (req.method === 'GET') return existsSync(file) ? send(res, 200, JSON.parse(readFileSync(file, 'utf8'))) : send(res, 404, { error: '尚未描圖' });
            if (req.method === 'POST') {
              let size = 0; const chunks = [];
              req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
              req.on('end', () => {
                try {
                  const clean = sanitize(id, JSON.parse(Buffer.concat(chunks).toString('utf8')));
                  mkdirSync(outDir, { recursive: true });
                  writeFileSync(file, JSON.stringify(clean, null, 1) + '\n');
                  send(res, 200, { ok: true, file: `src/data/profiles/${id}.json`, parts: Object.keys(clean.parts).length });
                } catch (e) { send(res, 400, { error: e.message }); }
              });
              return;
            }
          }
          send(res, 404, { error: 'not found' });
        } catch (e) {
          console.warn('[trace] 處理請求失敗', e);
          send(res, 500, { error: e.message });
        }
      });
    },
  };
}
