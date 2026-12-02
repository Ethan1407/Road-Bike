// 自訂車款：使用者輸入型號 → 依關鍵字選原型（templates.json）→ 依名稱做可重現的小幅變化 → 程式生成 3D 車架
// 無法取得真實外型或幾何，產生的是「同類型車的推估」，UI 會清楚標示。
import { DATA, addBikeResolver, bikeById, registerBike } from './logic/data.js';
import { t } from './i18n.js';

// 推估模板（public/data/templates.json）由 dataLoader 載入；尚未載入時不產生自訂車款
const T = () => DATA.templates;

const PREFIX = 'custom-';
const tan = (d) => Math.tan(d * Math.PI / 180), sin = (d) => Math.sin(d * Math.PI / 180);
const at = (v, i) => (Array.isArray(v) ? v[i] : v);

/** 名稱 → 32-bit 雜湊 → 可重現的亂數序列 */
function rng(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}

export const slugOf = (name) => name.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}.\-]/gu, '').slice(0, 40);
const nameOfSlug = (slug) => slug.split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

/** 依幾何主要數字（stack / reach / 角度）推出其他欄位與適合身高 */
function deriveSizes(geo, tri, rand) {
  const ds = Math.round((rand() - 0.5) * 12), dr = Math.round((rand() - 0.5) * 10);
  return geo.labels.map((label, i) => {
    const stack = geo.stack[i] + ds, reach = geo.reach[i] + dr, ha = at(geo.ha, i), sa = at(geo.sa, i);
    const bbDrop = tri ? 70 : 72, rake = tri ? 50 : 45, cs = tri ? 405 : 410;
    const hmid = 178 + (stack - (tri ? 520 : 555)) * 0.33 + (reach - (tri ? 425 : 395)) * 0.32;
    const hMin = Math.round(hmid - 5.5), hMax = Math.round(hmid + 5.5);
    return {
      label,
      geometry: { stack, reach, headAngle: ha, seatAngle: sa, seatTube: Math.round(stack * (tri ? 0.88 : 0.92)), topTube: Math.round(reach + stack / tan(sa)), chainstay: cs,
        wheelbase: Math.round(reach + (stack - bbDrop) / tan(ha) + rake / sin(ha) + Math.sqrt(cs * cs - bbDrop * bbDrop)), bbDrop, forkRake: rake, headTube: Math.round(Math.max(85, stack - (tri ? 425 : 400) + i * 2)) },
      rider: { heightMin: hMin, heightMax: hMax, inseamMin: Math.round(hMin * 0.465), inseamMax: Math.round(hMax * 0.475) },
    };
  });
}

/** 找最符合的原型（關鍵字最長者優先，避免 "s5" 被 "s" 之類短字搶走） */
export function archetypeFor(name) {
  const n = ` ${name.toLowerCase()} `;
  let best = null, len = 0;
  if (!T()) return null;
  for (const a of T().archetypes) for (const k of a.keywords) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'u');
    if (k.length > len && re.test(n)) { best = a; len = k.length; }
  }
  return best ?? T().archetypes.find((a) => a.id === 'allround');
}

export function generateBike(rawName) {
  const name = rawName.trim().replace(/\s+/g, ' ');
  const slug = slugOf(name);
  if (!slug || !T()) return null;
  const rand = rng(slug);
  const a = archetypeFor(name);
  const brand = T().brands.find((b) => name.toLowerCase().startsWith(b.toLowerCase() + ' ') || name.toLowerCase() === b.toLowerCase());
  const model = brand ? name.slice(brand.length).trim() || name : name;
  const jitter = (v, amt) => Math.round(v * (1 + (rand() - 0.5) * amt));
  const colors = [...T().palettes].sort(() => rand() - 0.5).slice(0, 3);
  return {
    id: PREFIX + slug,
    custom: true,
    brand: brand ?? t('自訂'),
    model,
    type: t('{type}（推估）', { type: a.label }),
    ...(a.kind ? { kind: a.kind } : {}),
    archetype: a.id,
    modelFile: null,
    basePrice: Math.round(jitter(a.basePrice, 0.3) / 1000) * 1000,
    frameWeight: jitter(a.frameWeight, 0.12),
    tireClearance: a.tireClearance,
    approx: true,
    defaultSize: a.defaultSize,
    sizes: deriveSizes(a.geo, a.kind === 'tri', rand),
    shape: {
      ...a.shape,
      downTubeWidth: jitter(a.shape.downTubeWidth, 0.14),
      topTubeWidth: jitter(a.shape.topTubeWidth, 0.12),
      seatstayDrop: Math.min(0.8, Math.max(0.3, a.shape.seatstayDrop + (rand() - 0.5) * 0.14)),
      asymmetric: rand() > 0.7,
    },
    colors,
    stats: { ...a.stats },
    defaultBuild: { ...a.defaultBuild },
    defaultTireWidth: 28,
  };
}

/** 加入（或取回已存在的）自訂車款，並記住使用者建立過的名稱 */
const KEY = 'bikelab-custom-bikes';
export function addCustomBike(name) {
  const b = generateBike(name);
  if (!b) return null;
  const existing = bikeById(b.id);
  if (existing) return existing;
  registerBike(b);
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]').filter((x) => x !== name.trim());
    localStorage.setItem(KEY, JSON.stringify([name.trim(), ...list].slice(0, 12)));
  } catch {}
  return b;
}
export function restoreCustomBikes() {
  try { JSON.parse(localStorage.getItem(KEY) || '[]').reverse().forEach((n) => { const b = generateBike(n); if (b) registerBike(b); }); } catch {}
}
// 分享網址裡的 custom-xxx：由 slug 重建（同名稱 → 同一台車）
// 白名單：只接受 custom- 後面是字母、數字、點、連字號（最長 40 字）的 id；其他（例如 <script>）一律不處理
const CUSTOM_ID = /^custom-[\p{L}\p{N}.\-]{1,40}$/u;
addBikeResolver((id) => (CUSTOM_ID.test(id) ? generateBike(nameOfSlug(id.slice(PREFIX.length))) : null));
