import * as THREE from 'three';

// Canvas 程式產生的貼圖，全部快取（共用，不隨車款 dispose）
const cache = new Map();
let maxAniso = 8;
export const setMaxAnisotropy = (n) => { maxAniso = n; };

/** 碳纖維一格（tow 寬）實際尺寸與每張貼圖的格數 → 貼圖平鋪實際尺寸 */
export const CARBON_CELL_M = 0.004;
const CELLS = 8;
export const CARBON_TILE_M = CARBON_CELL_M * CELLS; // UV 以「公尺 / 此值」計

function makeTex(canvas, srgb) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return t;
}

function heightToNormal(h, size, strength) {
  const out = new Uint8ClampedArray(size * size * 4);
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      out[i] = (-dx / len * 0.5 + 0.5) * 255;
      out[i + 1] = (dy / len * 0.5 + 0.5) * 255; // canvas y 向下 → 翻轉成 OpenGL 慣例
      out[i + 2] = (1 / len * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return out;
}

function toCanvas(data, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  c.getContext('2d').putImageData(new ImageData(data, size, size), 0, 0);
  return c;
}

/** 2x2 斜紋編織：回傳 { map, normal, roughness, aniso } */
export function getCarbonTextures() {
  if (cache.has('carbon')) return cache.get('carbon');
  const size = 512, cell = size / CELLS;
  const h = new Float32Array(size * size);
  const color = new Uint8ClampedArray(size * size * 4);
  const rough = new Uint8ClampedArray(size * size * 4);
  const aniso = new Uint8ClampedArray(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      const fx = (x % cell) / cell, fy = (y % cell) / cell;
      const k = (cx + cy) & 3;
      const warp = k < 2; // 經紗（沿 v）在上
      const across = warp ? fx : fy;            // 橫跨 tow 寬度
      const along = warp ? (k + fy) / 2 : (k - 2 + fx) / 2; // 沿浮線長度 0..1
      const profile = Math.pow(Math.sin(Math.PI * across), 0.45);
      const taper = Math.pow(Math.sin(Math.PI * along), 0.25);
      const fiber = 0.035 * Math.sin((warp ? fx : fy) * Math.PI * 2 * 14 + (warp ? cx : cy) * 1.7);
      const v = profile * (0.7 + 0.3 * taper) + fiber;
      const i = y * size + x, j = i * 4;
      h[i] = v;

      const shade = (warp ? 1.0 : 0.42) + 0.1 * v; // 經緯紗明暗差 → 棋盤感
      color[j] = color[j + 1] = color[j + 2] = shade * 255; color[j + 3] = 255;

      const r = 0.45 + 0.55 * (1 - v);
      rough[j] = rough[j + 1] = rough[j + 2] = r * 255; rough[j + 3] = 255;

      // anisotropyMap：RG = 方向（tangent 空間 -1..1），B = 強度
      aniso[j] = (warp ? 0.5 : 1.0) * 255;
      aniso[j + 1] = (warp ? 1.0 : 0.5) * 255;
      aniso[j + 2] = Math.max(0, v) * 255;
      aniso[j + 3] = 255;
    }
  }

  const tex = {
    map: makeTex(toCanvas(color, size), true),
    normal: makeTex(toCanvas(heightToNormal(h, size, 5), size), false),
    roughness: makeTex(toCanvas(rough, size), false),
    aniso: makeTex(toCanvas(aniso, size), false),
  };
  cache.set('carbon', tex);
  return tex;
}

/* ---------- 輪胎：u = 圓周方向、v = 斷面（0.5 = 胎面中心）---------- */
export const TIRE_TILE_M = 0.02; // 胎紋沿圓周每張貼圖長度
export function getTireTextures(tread = 'slick', sidewall = 'black') {
  const key = `tire-${tread}-${sidewall}`;
  if (cache.has(key)) return cache.get(key);
  const W = 128, H = 512;
  const h = new Float32Array(W * H);
  const color = new Uint8ClampedArray(W * H * 4);
  const rough = new Uint8ClampedArray(W * H * 4);
  const tan = [185, 142, 90], black = [30, 30, 31], tread0 = [24, 24, 25];
  for (let y = 0; y < H; y++) {
    const d = Math.abs(y / H - 0.5); // 離胎面中心
    for (let x = 0; x < W; x++) {
      let v = 0, c = tread0, r = 0.82;
      const fileTread = tread === 'fine' ? d < 0.17 : d > 0.07 && d < 0.17;
      if (d < 0.17) {
        if (fileTread) {           // 銼刀紋（菱形細紋）
          const a = Math.sin((x / W) * Math.PI * 2 * 10 + y * 0.35), b = Math.sin((x / W) * Math.PI * 2 * 10 - y * 0.35);
          v = 0.5 * Math.max(0, Math.min(a, b));
        } else if (d < 0.004) v = -0.4; // 胎面中心細線
        r = 0.78;
      } else if (d < 0.34) {       // 胎壁：放射細紋＋兩道環線
        v = 0.25 * Math.pow(Math.abs(Math.sin((x / W) * Math.PI * 2 * 24)), 6);
        if (Math.abs(d - 0.2) < 0.006 || Math.abs(d - 0.31) < 0.004) v += 0.5;
        c = sidewall === 'tan' && d > 0.19 ? tan : black;
        r = sidewall === 'tan' ? 0.7 : 0.88;
      } else { c = black; }
      const i = y * W + x, j = i * 4;
      h[i] = v;
      color[j] = c[0]; color[j + 1] = c[1]; color[j + 2] = c[2]; color[j + 3] = 255;
      rough[j] = rough[j + 1] = rough[j + 2] = r * 255; rough[j + 3] = 255;
    }
  }
  const mk = (d) => { const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(new ImageData(d, W, H), 0, 0); return c; };
  const tex = {
    map: makeTex(mk(color), true),
    normal: makeTex(mk(heightToNormalWH(h, W, H, 3)), false),
    roughness: makeTex(mk(rough), false),
  };
  cache.set(key, tex);
  return tex;
}

function heightToNormalWH(h, W, H, strength) {
  const out = new Uint8ClampedArray(W * H * 4);
  const at = (x, y) => h[((y + H) % H) * W + ((x + W) % W)];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const len = Math.hypot(dx, dy, 1), i = (y * W + x) * 4;
    out[i] = (-dx / len * 0.5 + 0.5) * 255; out[i + 1] = (dy / len * 0.5 + 0.5) * 255; out[i + 2] = (1 / len * 0.5 + 0.5) * 255; out[i + 3] = 255;
  }
  return out;
}

/* ---------- 3D 列印坐墊：六角晶格 ---------- */
export const LATTICE_TILE_M = 0.028; // 一格約 7mm
export function getLatticeTextures() {
  if (cache.has('lattice')) return cache.get('lattice');
  const S = 256, h = new Float32Array(S * S), color = new Uint8ClampedArray(S * S * 4);
  const cell = S / 4, rowH = cell * Math.sqrt(3) / 2;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let best = 1e9;
    for (let row = -1; row <= Math.ceil(S / rowH) + 1; row++) {
      const cy = row * rowH, off = row & 1 ? cell / 2 : 0;
      for (let col = -1; col <= 5; col++) {
        const cx = col * cell + off;
        for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) best = Math.min(best, Math.hypot(x - cx - ox, y - cy - oy));
      }
    }
    const hole = best < cell * 0.36;
    const v = hole ? -0.6 : Math.min(1, (best - cell * 0.36) / (cell * 0.12));
    const i = y * S + x, j = i * 4;
    h[i] = v;
    const g = hole ? 10 : 40 + 20 * v;
    color[j] = color[j + 1] = color[j + 2] = g; color[j + 3] = 255;
  }
  const mk = (d) => toCanvas(d, S);
  const tex = { map: makeTex(mk(color), true), normal: makeTex(mk(heightToNormal(h, S, 3)), false) };
  cache.set('lattice', tex);
  return tex;
}

/* ---------- 輪框貼紙：只放框高數字與細線（不放品牌 Logo） ----------
 * 貼在輪框旋轉體上：u = 圓周（0..1）、v = 截面周長（0..1；約 0.25 為 +z 側面中央、0.75 為 -z 側面）
 * 圓周方向每像素約 1.1mm、截面方向約 0.6mm，所以文字水平壓縮一半，看起來才是正常比例 */
export function getRimDecal(label, light = true) {
  const key = `rim-${label}-${light}`;
  if (cache.has(key)) return cache.get(key);
  const W = 2048, H = 256, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const ink = light ? 'rgba(236,234,230,0.92)' : 'rgba(30,30,32,0.9)';
  g.fillStyle = ink; g.strokeStyle = ink;
  for (const vc of [0.25, 0.75]) {                       // 兩個側面
    const y = (1 - vc) * H;
    for (const u0 of [0.06, 0.56]) {                      // 每側兩組
      const x = u0 * W;
      g.save(); g.translate(x, y); g.scale(0.5, 1);
      g.font = '800 46px Archivo, system-ui, sans-serif'; g.textBaseline = 'middle';
      g.fillText(label, 0, 2);
      const tw = g.measureText(label).width;
      g.restore();
      g.lineWidth = 3;
      for (const dy of [-16, 16]) { g.beginPath(); g.moveTo(x + tw * 0.5 + 14, y + dy * 0.6); g.lineTo(x + tw * 0.5 + 300, y + dy * 0.6); g.stroke(); }
      g.lineWidth = 1.5; g.beginPath(); g.moveTo(x + tw * 0.5 + 14, y); g.lineTo(x + tw * 0.5 + 180, y); g.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  cache.set(key, tex);
  return tex;
}

/* ---------- 輪框框面紋路（凹點／導流紋）：法線貼圖＋遮罩，貼在與輪框同截面的薄層上 ----------
 *   UV：u = 繞一圈 0..1，v = 沿截面周長 0..1（0 = 胎座、0.5 = 內緣，0..0.5 為 +z 側、0.5..1 為 −z 側）
 *   kind：hexfin（Zipp 858 NSW 六角凹點）| sawtooth（Zipp 808 ABLC 鋸齒狀凹點區）| trip（DT Swiss 導流細紋）
 *   circMm／perimMm：輪框周長與截面周長（mm），讓凹點不被拉長 */
export function getRimPattern(kind, circMm, perimMm) {
  const key = `rimpat-${kind}-${Math.round(perimMm)}`;
  if (cache.has(key)) return cache.get(key);
  const W = 4096, H = 512;
  const pu = W / circMm, pv = H / perimMm;                  // 每 mm 幾個像素
  const h = new Float32Array(W * H);
  const dimple = (u0, v0, rMm, hex = false) => {             // u0, v0：0..1；rMm：凹點半徑
    const cx = u0 * W, cy = (1 - v0) * H, rx = rMm * pu, ry = rMm * pv;
    for (let y = Math.floor(cy - ry - 1); y <= cy + ry + 1; y++) {
      if (y < 0 || y >= H) continue;
      for (let x = Math.floor(cx - rx - 1); x <= cx + rx + 1; x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry;
        let d = Math.hypot(dx, dy);
        if (hex) { const a = Math.atan2(dy, dx), seg = Math.PI / 3; d *= Math.cos(((a % seg) + seg) % seg - seg / 2) / Math.cos(seg / 2); } // 六角距離
        if (d >= 1) continue;
        const xi = ((x % W) + W) % W, i = y * W + xi;
        h[i] = Math.max(h[i], Math.cos(d * Math.PI / 2) ** 1.5);  // 碗狀凹陷（高度值當作深度）
      }
    }
  };
  const sides = (fn) => { fn((v) => v); fn((v) => 1 - v); }; // 兩側鏡射
  if (kind === 'hexfin') {
    const r = 2.6, stepU = (r * 2.05) / circMm, stepV = (r * 1.8) / perimMm;
    sides((m) => { let row = 0; for (let v = 0.2; v <= 0.43; v += stepV, row++) for (let u = (row % 2) * stepU / 2; u < 1; u += stepU) dimple(u, m(v), r, true); });
  } else if (kind === 'sawtooth') {
    const r = 1.7, stepU = (r * 2.6) / circMm, stepV = (r * 2.4) / perimMm, teeth = 24;
    sides((m) => { let row = 0; for (let v = 0.16; v <= 0.43; v += stepV, row++) for (let u = (row % 2) * stepU / 2; u < 1; u += stepU) {
      const saw = (u * teeth) % 1;                           // 鋸齒：每齒由寬變窄
      if (v < 0.16 + (0.43 - 0.16) * saw * 0.85) continue;
      dimple(u, m(v), r);
    } });
  } else if (kind === 'trip') {
    sides((m) => { for (let u = 0; u < 1; u += 0.6 / circMm) for (const v of [0.17, 0.185]) dimple(u, m(v), 0.55); });  // 一圈細導流紋
  }
  // 法線（凹陷：高度越大越深 → 取負）
  const nrm = new Uint8ClampedArray(W * H * 4), alpha = new Uint8ClampedArray(W * H * 4);
  const at = (x, y) => h[Math.min(H - 1, Math.max(0, y)) * W + ((x + W) % W)];
  const s = 2.2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = -(at(x + 1, y) - at(x - 1, y)) * s, dy = -(at(x, y + 1) - at(x, y - 1)) * s;
    const len = Math.hypot(dx, dy, 1), i = (y * W + x) * 4;
    nrm[i] = (-dx / len * 0.5 + 0.5) * 255; nrm[i + 1] = (dy / len * 0.5 + 0.5) * 255; nrm[i + 2] = (1 / len * 0.5 + 0.5) * 255; nrm[i + 3] = 255;
    const a = Math.min(1, (at(x, y) + at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1)) * 3);  // 凹點周圍一點點也顯示
    alpha[i] = alpha[i + 1] = alpha[i + 2] = a * 255; alpha[i + 3] = 255;
  }
  const mk = (data, srgb) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    c.getContext('2d').putImageData(new ImageData(data, W, H), 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping; t.anisotropy = maxAniso; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };
  const out = { normal: mk(nrm, false), alpha: mk(alpha, false) };
  cache.set(key, out);
  return out;
}

/* ---------- 臂托海綿墊：霧面黑＋細格紋（壓紋） ---------- */
export const FOAM_TILE_M = 0.012; // 一格約 3mm
export function getFoamTextures() {
  if (cache.has('foam')) return cache.get('foam');
  const S = 128, h = new Float32Array(S * S), color = new Uint8ClampedArray(S * S * 4);
  const cell = S / 4;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const gx = Math.abs(((x % cell) / cell) - 0.5), gy = Math.abs(((y % cell) / cell) - 0.5);
    const v = Math.min(1, Math.min(0.5 - gx, 0.5 - gy) * 9);   // 格線處凹下
    const i = y * S + x, j = i * 4;
    h[i] = v;
    const g = 22 + 8 * v + (Math.random() - 0.5) * 6;
    color[j] = color[j + 1] = color[j + 2] = g; color[j + 3] = 255;
  }
  const mk = (d) => toCanvas(d, S);
  const tex = { map: makeTex(mk(color), true), normal: makeTex(mk(heightToNormal(h, S, 2.2)), false) };
  cache.set('foam', tex);
  return tex;
}
