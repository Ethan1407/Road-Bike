// 描圖工具：照片當底圖 → 點兩個軸心定比例 → 自動描邊＋手動微調貝茲曲線 → 存成 src/data/profiles/<id>.json（mm）
import * as B from './bezier.js';
import { computePoints, partDefs, occluders, tubeTemplate, edgesToOutline, outlineTemplate, TIRE_R } from './geometry.js';
import { prepare, traceTube } from './cv.js';

const $ = (s) => document.querySelector(s);
const cv = $('#cv'), ctx = cv.getContext('2d');
const LABEL = { headTube: '頭管', topTube: '上管', downTube: '下管', seatTube: '座管', seatstay: '後上叉', chainstay: '後下叉', seatpost: '座桿／ISP', fork: '前叉', bb: 'BB 區', dropout: '後勾', cockpit: '一體把／豎管', storage: '儲物盒', bento: '上管補給盒' };
const COLORS = ['#4fb3ff', '#ff6b6b', '#ffd166', '#06d6a0', '#c77dff', '#ff9f1c', '#2ec4b6', '#f15bb5', '#9b5de5', '#00bbf9', '#fee440', '#e76f51', '#90be6d'];

const st = {
  bikes: [], bike: null, size: null, pts: null, defs: {},
  img: null, imgData: null, prep: null, file: null,
  axles: { rear: null, front: null }, pickAxle: null,
  parts: {}, sel: 'topTube', drag: null, hover: null,
  view: { z: 1, x: 0, y: 0 }, opacity: 0.6, skeleton: true, solo: false,
  undo: [], dirty: false, space: false,
};

// ---------------------------------------------------------------- 比例換算（照片 px ↔ 真實 mm）
let cal = null;
function calibrate() {
  cal = null;
  const { rear, front } = st.axles;
  if (!rear || !front || !st.pts) return;
  const dpx = B.sub(front, rear), Lpx = B.len(dpx);
  if (Lpx < 50) return;
  const ex = B.norm(dpx);
  let ey = B.perp(ex);
  if (ey[1] > 0) ey = B.mul(ey, -1);                          // 照片 y 向下；+y（mm）＝照片上方
  const mirrored = ex[0] < 0;                                  // 車頭朝左的照片：鏡射成車頭朝右
  const wb = st.pts.front[0] - st.pts.rear[0];                 // 依幾何推算的軸距（mm）
  const s = st.size.geometry.wheelbase / Lpx;                  // 用規格表的軸距定比例
  const r0 = st.pts.rear;
  cal = {
    mmPerPx: s, mirrored, wbCalc: wb,
    toMm: (q) => { const d = B.sub(q, rear); return [r0[0] + (d[0] * ex[0] + d[1] * ex[1]) * s, r0[1] + (d[0] * ey[0] + d[1] * ey[1]) * s]; },
    toPx: (m) => { const u = (m[0] - r0[0]) / s, v = (m[1] - r0[1]) / s; return [rear[0] + ex[0] * u + ey[0] * v, rear[1] + ex[1] * u + ey[1] * v]; },
  };
}

// ---------------------------------------------------------------- 畫面
const scr = (px) => [px[0] * st.view.z + st.view.x, px[1] * st.view.z + st.view.y];
const unscr = (s) => [(s[0] - st.view.x) / st.view.z, (s[1] - st.view.y) / st.view.z];
const mmToScr = (m) => scr(cal.toPx(m));
const scrToMm = (s) => cal.toMm(unscr(s));

function fit() {
  if (!st.img) return;
  const r = cv.getBoundingClientRect();
  st.view.z = Math.min(r.width / st.img.width, r.height / st.img.height) * 0.95;
  st.view.x = (r.width - st.img.width * st.view.z) / 2;
  st.view.y = (r.height - st.img.height * st.view.z) / 2;
}

function resize() {
  const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1;
  cv.width = r.width * d; cv.height = r.height * d;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  draw();
}

function pathOf(curve) {
  ctx.beginPath();
  const p0 = mmToScr(curve[0]);
  ctx.moveTo(p0[0], p0[1]);
  for (let i = 1; i < curve.length; i += 3) {
    const a = mmToScr(curve[i]), b = mmToScr(curve[i + 1]), c = mmToScr(curve[i + 2]);
    ctx.bezierCurveTo(a[0], a[1], b[0], b[1], c[0], c[1]);
  }
}

function draw() {
  const r = cv.getBoundingClientRect();
  ctx.clearRect(0, 0, r.width, r.height);
  ctx.fillStyle = '#0c0d10'; ctx.fillRect(0, 0, r.width, r.height);
  if (st.img) {
    ctx.globalAlpha = st.opacity;
    ctx.drawImage(st.img, st.view.x, st.view.y, st.img.width * st.view.z, st.img.height * st.view.z);
    ctx.globalAlpha = 1;
  }
  for (const k of ['rear', 'front']) if (st.axles[k]) {
    const s = scr(st.axles[k]);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(s[0], s[1], 7, 0, 7); ctx.moveTo(s[0] - 12, s[1]); ctx.lineTo(s[0] + 12, s[1]); ctx.moveTo(s[0], s[1] - 12); ctx.lineTo(s[0], s[1] + 12); ctx.stroke();
  }
  if (!cal) return;
  if (st.skeleton) drawSkeleton();
  const names = Object.keys(st.parts);
  names.forEach((name, i) => {
    if (st.solo && name !== st.sel) return;
    const part = st.parts[name], sel = name === st.sel;
    ctx.strokeStyle = COLORS[i % COLORS.length]; ctx.lineWidth = sel ? 2.2 : 1.3; ctx.globalAlpha = sel ? 1 : 0.75;
    for (const c of curvesOf(part)) { pathOf(part[c]); if (part.kind === 'outline') { ctx.fillStyle = COLORS[i % COLORS.length] + '22'; ctx.fill(); } ctx.stroke(); }
    ctx.globalAlpha = 1;
    if (sel) drawHandles(part, COLORS[i % COLORS.length]);
  });
}

function drawSkeleton() {
  const p = st.pts;
  ctx.setLineDash([5, 5]); ctx.strokeStyle = '#ffffff88'; ctx.lineWidth = 1;
  for (const c of [p.rear, p.front]) { const s = mmToScr(c), rr = (TIRE_R / cal.mmPerPx) * st.view.z; ctx.beginPath(); ctx.arc(s[0], s[1], rr, 0, 7); ctx.stroke(); }
  for (const d of Object.values(st.defs)) if (d.a) { const a = mmToScr(d.a), b = mmToScr(d.b); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); }
  ctx.setLineDash([]);
  const bb = mmToScr([0, 0]); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bb[0], bb[1], 3, 0, 7); ctx.fill();
}

function drawHandles(part, color) {
  for (const c of curvesOf(part)) {
    const pts = part[c];
    ctx.strokeStyle = '#ffffff66'; ctx.lineWidth = 1;
    for (let i = 0; i < pts.length; i++) {
      if (B.isAnchor(i)) continue;
      const a = mmToScr(pts[i]), an = mmToScr(pts[i % 3 === 1 ? i - 1 : i + 1]);
      ctx.beginPath(); ctx.moveTo(an[0], an[1]); ctx.lineTo(a[0], a[1]); ctx.stroke();
    }
    pts.forEach((q, i) => {
      if (part.kind === 'outline' && i === pts.length - 1) return;
      const s = mmToScr(q), hot = st.hover && st.hover.curve === c && st.hover.i === i;
      ctx.fillStyle = B.isAnchor(i) ? color : '#fff';
      ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
      ctx.beginPath();
      if (B.isAnchor(i)) ctx.rect(s[0] - (hot ? 6 : 4), s[1] - (hot ? 6 : 4), hot ? 12 : 8, hot ? 12 : 8);
      else ctx.arc(s[0], s[1], hot ? 5 : 3, 0, 7);
      ctx.fill(); ctx.stroke();
    });
  }
}

const curvesOf = (part) => (part.kind === 'outline' ? ['path'] : ['upper', 'lower']);

// ---------------------------------------------------------------- 零件清單
function renderParts() {
  const box = $('#parts');
  box.replaceChildren();
  Object.keys(st.defs).forEach((name, i) => {
    const b = document.createElement('button');
    b.className = name === st.sel ? 'sel' : '';
    const l = document.createElement('span'); l.textContent = LABEL[name] ?? name; l.style.borderLeft = `4px solid ${COLORS[i % COLORS.length]}`; l.style.paddingLeft = '6px';
    const s = document.createElement('small');
    const part = st.parts[name];
    s.textContent = !part ? '—' : part.auto ? `自動 ${Math.round((part.quality ?? 0) * 100)}%` : part.edited ? '已調整' : '範本';
    b.append(l, s);
    b.onclick = () => { st.sel = name; renderParts(); draw(); };
    box.append(b);
  });
}

function status(extra = '') {
  const el = $('#status');
  el.replaceChildren();
  if (cal) {
    const diff = st.size.geometry.wheelbase - cal.wbCalc;
    el.append(Object.assign(document.createElement('div'), { textContent: `比例 ${cal.mmPerPx.toFixed(3)} mm/px${cal.mirrored ? '（照片車頭朝左，已鏡射）' : ''}` }));
    if (Math.abs(diff) > 8) el.append(Object.assign(document.createElement('div'), { className: 'warn', textContent: `注意：規格軸距 ${st.size.geometry.wheelbase} 與幾何推算 ${cal.wbCalc.toFixed(0)} mm 差 ${diff.toFixed(0)}，骨架可能略偏` }));
  }
  if (extra) el.append(Object.assign(document.createElement('div'), { textContent: extra }));
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; }, 2600);
}

// ---------------------------------------------------------------- 範本與自動描邊
function templateFor(name) {
  const d = st.defs[name];
  if (d.template) return { kind: 'outline', path: outlineTemplate(name, st.bike, st.pts) };
  const t = tubeTemplate(d, d.depth ?? 30);
  return d.kind === 'outline' ? { kind: 'outline', path: edgesToOutline(t.upper, t.lower) } : { kind: 'tube', ...t };
}

function autoTrace(names) {
  if (!cal || !st.prep) return toast('請先設定兩個軸心');
  const opt = { mode: $('#mode').value, thr: +$('#thr').value, edge: +$('#thr').value / 3 };
  const occ = occluders(st.pts);
  pushUndo();
  const report = [];
  for (const name of names) {
    const d = st.defs[name];
    if (d.template) { if (!st.parts[name]) st.parts[name] = templateFor(name); continue; }
    const r = traceTube(st.prep, cal, d, occ, opt);
    if (!r) { report.push(`${LABEL[name]}：找不到邊緣`); st.parts[name] ??= templateFor(name); continue; }
    st.parts[name] = d.kind === 'outline'
      ? { kind: 'outline', path: edgesToOutline(r.upper, r.lower), auto: true, quality: r.quality }
      : { kind: 'tube', upper: r.upper, lower: r.lower, auto: true, quality: r.quality };
  }
  st.dirty = true;
  renderParts(); draw();
  status(report.length ? report.join('；') + '（已用範本代替，請手動調整）' : '自動描邊完成：請放大逐一檢查，被零件擋住的地方（BB、後勾、一體把）需要手動調');
}

// ---------------------------------------------------------------- 編輯
function pushUndo() { st.undo.push(JSON.stringify(st.parts)); if (st.undo.length > 80) st.undo.shift(); }
function hit(sx, sy) {
  const part = st.parts[st.sel];
  if (!part || !cal) return null;
  let best = null;
  for (const c of curvesOf(part)) part[c].forEach((q, i) => {
    if (part.kind === 'outline' && i === part[c].length - 1) return;
    const s = mmToScr(q), d = Math.hypot(s[0] - sx, s[1] - sy);
    if (d < 9 && (!best || d < best.d || (B.isAnchor(i) && !B.isAnchor(best.i) && d < best.d + 3))) best = { curve: c, i, d };
  });
  return best;
}

function pickPart(sx, sy) {
  const m = scrToMm([sx, sy]);
  let best = null;
  for (const [name, part] of Object.entries(st.parts)) for (const c of curvesOf(part)) {
    const n = B.nearest(part[c], m), d = (n.d / cal.mmPerPx) * st.view.z;
    if (d < 8 && (!best || d < best.d)) best = { name, d };
  }
  return best?.name;
}

const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('pointerdown', (e) => {
  const [sx, sy] = pos(e);
  cv.setPointerCapture(e.pointerId);
  if (e.button === 1 || e.button === 2 || st.space) { st.drag = { pan: true, sx, sy, vx: st.view.x, vy: st.view.y }; return; }
  if (st.pickAxle) {
    st.axles[st.pickAxle] = unscr([sx, sy]);
    st.pickAxle = st.pickAxle === 'rear' ? 'front' : null;
    $('#axles').classList.toggle('on', !!st.pickAxle);
    calibrate(); updateCalibText();
    if (cal && !Object.keys(st.parts).length) autoTrace(Object.keys(st.defs));
    st.dirty = true; draw(); return;
  }
  if (!cal) return;
  const h = hit(sx, sy);
  if (h) { pushUndo(); st.drag = { ...h, alt: e.altKey }; return; }
  const other = pickPart(sx, sy);
  if (other) { st.sel = other; renderParts(); draw(); }
});
cv.addEventListener('pointermove', (e) => {
  const [sx, sy] = pos(e);
  const d = st.drag;
  if (d?.pan) { st.view.x = d.vx + sx - d.sx; st.view.y = d.vy + sy - d.sy; draw(); return; }
  if (d && cal) {
    const part = st.parts[st.sel];
    part[d.curve] = B.movePoint(part[d.curve], d.i, scrToMm([sx, sy]), part.kind === 'outline', !d.alt);
    part.edited = true; delete part.auto;
    st.dirty = true; draw(); return;
  }
  if (cal) {
    const h = hit(sx, sy);
    if (JSON.stringify(h && [h.curve, h.i]) !== JSON.stringify(st.hover && [st.hover.curve, st.hover.i])) { st.hover = h; draw(); }
    const m = scrToMm([sx, sy]);
    $('#calib').dataset.cursor = `游標 ${m[0].toFixed(0)}, ${m[1].toFixed(0)} mm`;
    updateCalibText();
  }
});
cv.addEventListener('pointerup', () => { if (st.drag && !st.drag.pan) renderParts(); st.drag = null; });
cv.addEventListener('dblclick', (e) => {
  if (!cal) return;
  const part = st.parts[st.sel]; if (!part) return;
  const m = scrToMm(pos(e));
  let best = null;
  for (const c of curvesOf(part)) { const n = B.nearest(part[c], m); if (!best || n.d < best.n.d) best = { c, n }; }
  if (!best || (best.n.d / cal.mmPerPx) * st.view.z > 10) return;
  pushUndo();
  part[best.c] = B.split(part[best.c], best.n.seg, best.n.t).curve;
  part.edited = true; st.dirty = true; draw();
});
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [sx, sy] = pos(e), k = Math.exp(-e.deltaY * 0.0015);
  st.view.x = sx - (sx - st.view.x) * k; st.view.y = sy - (sy - st.view.y) * k; st.view.z *= k;
  draw();
}, { passive: false });

addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { st.space = true; e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { const s = st.undo.pop(); if (s) { st.parts = JSON.parse(s); renderParts(); draw(); } e.preventDefault(); }
  if (e.key === 'g') { st.skeleton = !st.skeleton; draw(); }
  if (e.key === 'a') { st.solo = !st.solo; draw(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && st.hover && B.isAnchor(st.hover.i)) {
    const part = st.parts[st.sel]; pushUndo();
    part[st.hover.curve] = B.removeAnchor(part[st.hover.curve], st.hover.i, part.kind === 'outline');
    st.hover = null; part.edited = true; st.dirty = true; draw();
  }
});
addEventListener('keyup', (e) => { if (e.code === 'Space') st.space = false; });
addEventListener('beforeunload', (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } });
addEventListener('resize', resize);

function updateCalibText() {
  const el = $('#calib');
  const base = cal ? `後輪 (${st.axles.rear.map(Math.round)}) → 前輪 (${st.axles.front.map(Math.round)}) px，軸距 ${st.size.geometry.wheelbase} mm` : st.pickAxle ? `請點${st.pickAxle === 'rear' ? '後輪' : '前輪'}軸心` : '尚未設定。按「設定軸心」後依序點後輪、前輪軸心。';
  el.textContent = el.dataset.cursor && cal ? `${base}｜${el.dataset.cursor}` : base;
  status();
}

// ---------------------------------------------------------------- 載入／儲存
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}：HTTP ${r.status}`);
  return r.json();
}

async function loadBike(id) {
  st.bike = await getJSON(`/data/bikes/${id}.json`);
  const sel = $('#size'); sel.replaceChildren();
  for (const z of st.bike.sizes) sel.append(new Option(z.label, z.label, false, z.label === st.bike.defaultSize));
  st.parts = {}; st.axles = { rear: null, front: null }; st.undo = [];
  let saved = null;
  try { saved = await getJSON(`/__trace/profile?bike=${id}`); }
  catch (e) { console.info('[trace] 這台還沒有描圖檔，從頭開始：', e.message); }
  if (saved) {
    if (saved.size) sel.value = saved.size;
    st.parts = saved.parts ?? {};
    if (saved.source?.rearAxlePx && saved.source?.frontAxlePx) st.axles = { rear: saved.source.rearAxlePx, front: saved.source.frontAxlePx };
  }
  setSize(sel.value, true);
  const refs = await getJSON('/__trace/refs');
  const ps = $('#photo'); ps.replaceChildren();
  for (const r of refs) ps.append(new Option(r.file, r.file, false, r.bike === id || r.file === saved?.source?.file));
  if (!refs.length) { st.img = null; draw(); return toast('tools/refs/ 裡沒有照片'); }
  if (!refs.some((r) => r.bike === id) && !saved?.source?.file) toast(`找不到 tools/refs/${id}-side.jpg，請選擇其他照片或先放入`);
  await loadPhoto(ps.value);
  st.dirty = false;
}

function setSize(label, keep) {
  st.size = st.bike.sizes.find((z) => z.label === label);
  st.pts = computePoints(st.size);
  st.defs = partDefs(st.bike, st.pts);
  if (!keep) st.dirty = true;
  calibrate(); renderParts(); updateCalibText(); draw();
}

async function loadPhoto(file) {
  st.file = file;
  const img = new Image();
  img.src = `/tools/refs/${encodeURIComponent(file)}`;
  try { await img.decode(); }
  catch (e) { console.warn('[trace] 照片無法載入', file, e); return toast(`照片無法載入：${file}`); }
  st.img = img;
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  st.prep = prepare(g.getImageData(0, 0, img.width, img.height));
  fit(); calibrate(); updateCalibText(); draw();
}

async function save() {
  if (!cal) return toast('請先設定軸心');
  for (const name of Object.keys(st.defs)) st.parts[name] ??= templateFor(name);
  const parts = {};
  for (const [k, v] of Object.entries(st.parts)) { parts[k] = { kind: v.kind, ...(v.auto ? { auto: true } : {}) }; for (const c of curvesOf(v)) parts[k][c] = v[c]; }
  const body = {
    size: st.size.label,
    source: { file: st.file, width: st.img.width, height: st.img.height, rearAxlePx: st.axles.rear, frontAxlePx: st.axles.front, mmPerPx: cal.mmPerPx, mirrored: cal.mirrored },
    parts,
  };
  const r = await fetch(`/__trace/profile?bike=${st.bike.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) return toast(`儲存失敗：${j.error}`);
  st.dirty = false; toast(`已儲存 ${j.file}（${j.parts} 個零件）`);
}

// 除錯用（只在開發工具頁）：主控台可用 __trace.st / __trace.cal 檢查狀態
window.__trace = { st, get cal() { return cal; }, traceTube, occluders };

// ---------------------------------------------------------------- 初始化
$('#opacity').oninput = (e) => { st.opacity = +e.target.value; draw(); };
$('#axles').onclick = () => { st.pickAxle = 'rear'; st.axles = { rear: null, front: null }; cal = null; $('#axles').classList.add('on'); updateCalibText(); draw(); };
$('#autoAll').onclick = () => autoTrace(Object.keys(st.defs));
$('#autoOne').onclick = () => autoTrace([st.sel]);
$('#reset').onclick = () => { if (!cal) return; pushUndo(); st.parts[st.sel] = templateFor(st.sel); st.dirty = true; renderParts(); draw(); };
$('#save').onclick = () => save().catch((e) => { console.warn('[trace] 儲存失敗', e); toast(`儲存失敗：${e.message}`); });
$('#size').onchange = (e) => setSize(e.target.value);
$('#photo').onchange = (e) => loadPhoto(e.target.value);
$('#bike').onchange = (e) => {
  if (st.dirty && !confirm('目前的描圖還沒儲存，確定切換車款？')) { e.target.value = st.bike.id; return; }
  history.replaceState(null, '', `?bike=${e.target.value}`);
  loadBike(e.target.value).catch((err) => toast(err.message));
};

(async () => {
  const idx = await getJSON('/data/index.json');
  st.bikes = idx.bikes;
  const want = new URLSearchParams(location.search).get('bike');
  const id = st.bikes.some((b) => b.id === want) ? want : 'tarmac-sl8';
  for (const b of st.bikes) $('#bike').append(new Option(`${b.brand} ${b.model}`, b.id, false, b.id === id));
  resize();
  await loadBike(id);
})().catch((e) => { console.warn('[trace] 初始化失敗', e); toast(`初始化失敗：${e.message}`); });
