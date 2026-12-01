import { describe, it, expect } from 'vitest';
import { DATA, bikeById, partById } from '../src/logic/data.js';
import { blockReason, widthBlockReason, autoFix, bikePatch, defaultBuild } from '../src/logic/rules.js';
import { computeSummary, partWeight, SIZE_STEP_G } from '../src/logic/summary.js';
import { recommendSize } from '../src/logic/sizing.js';
import { encodeHash, encodeHashLegacy, decodeHash } from '../src/logic/hash.js';

const bike = (id) => bikeById(id);
const state = (id, patch = {}) => ({ ...bikePatch(id), ...patch });

describe('總價、總重、指標', () => {
  it('總價 = 車架組 + 每個分類的零件價', () => {
    const s = state('tarmac-sl8');
    const sum = computeSummary(s);
    const parts = DATA.categories.reduce((a, c) => a + (partById(s.build[c.id])?.price ?? 0), 0);
    expect(sum.price).toBe(bike('tarmac-sl8').basePrice + parts);
  });
  it('總重 = 車架（依尺寸 ±40g/號）+ 零件（輪胎依寬度）', () => {
    const s = state('tarmac-sl8');
    const b = bike('tarmac-sl8');
    const idx = b.sizes.findIndex((z) => z.label === s.sizeLabel), def = b.sizes.findIndex((z) => z.label === b.defaultSize);
    const parts = DATA.categories.reduce((a, c) => { const p = partById(s.build[c.id]); return a + (p ? partWeight(p, s.tireWidth) : 0); }, 0);
    expect(computeSummary(s).weight).toBe(b.frameWeight + (idx - def) * SIZE_STEP_G + parts);
    const bigger = computeSummary({ ...s, sizeLabel: b.sizes.at(-1).label });
    expect(bigger.frameWeight - computeSummary(s).frameWeight).toBe((b.sizes.length - 1 - def) * SIZE_STEP_G);
  });
  it('輪胎重量依寬度', () => {
    const gp = partById('gp5000');
    expect(partWeight(gp, 25)).toBeLessThan(partWeight(gp, 30));
  });
  it('指標加總後限制在 0～10（上限）', () => {
    // P5 空力本來 10，再加最空力的零件也不會超過 10
    const s = state('cervelo-p5', {});
    s.build = { ...s.build, cockpit: 'tt-wrap', wheels: 'disc', bottles: 'bt-2aero' };
    const st = computeSummary(s).stats;
    for (const v of Object.values(st)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(10); }
    expect(st.aero).toBe(10);
  });
  it('指標下限 0（P5 舒適、爬坡已很低，再換負面零件也不會變負數）', () => {
    const s = state('cervelo-p5');
    s.build = { ...s.build, cockpit: 'tt-wrap', wheels: 'disc', seatpost: 'sp-stock' };
    const st = computeSummary({ ...s, tireWidth: 25 }).stats;
    expect(st.comfort).toBe(0);
    expect(st.climbing).toBeGreaterThanOrEqual(0);
  });
  it('不存在的車款回傳 null', () => {
    expect(computeSummary({ bikeId: 'nope', build: {} })).toBeNull();
    expect(computeSummary(null)).toBeNull();
  });
});

describe('相容性規則', () => {
  it('ISP 車款（TCR）不能換避震／偏移座管', () => {
    const b = bike('tcr-advanced-sl'), s = state('tcr-advanced-sl');
    expect(blockReason(b, s.build, 'seatpost', 'sp-suspension')).toMatch(/ISP/);
    expect(blockReason(b, s.build, 'seatpost', 'sp-offset')).toMatch(/ISP/);
    expect(blockReason(b, s.build, 'seatpost', 'sp-stock')).toBeNull();
    // 一般車架可以換
    expect(blockReason(bike('tarmac-sl8'), state('tarmac-sl8').build, 'seatpost', 'sp-suspension')).toBeNull();
  });
  it('休息把只限三鐵車；三鐵車不能裝公路把', () => {
    const road = bike('tarmac-sl8'), tri = bike('cervelo-p5');
    for (const id of ['tt-bar', 'tt-mono', 'tt-wrap', 'tt-bar-hyd']) expect(blockReason(road, state('tarmac-sl8').build, 'cockpit', id)).toBeTruthy();
    for (const id of ['split', 'integrated', 'clip-on']) expect(blockReason(tri, state('cervelo-p5').build, 'cockpit', id)).toBeTruthy();
    expect(blockReason(road, state('tarmac-sl8').build, 'cockpit', 'clip-on')).toBeNull();
  });
  it('原廠一體把車架不能裝分離式把手', () => {
    expect(blockReason(bike('madone-gen8'), state('madone-gen8').build, 'cockpit', 'split')).toBeTruthy();
  });
  it('輪胎間隙：Dogma F 最大 28c', () => {
    expect(widthBlockReason(bike('dogma-f'), 30)).toMatch(/28/);
    expect(widthBlockReason(bike('dogma-f'), 28)).toBeNull();
  });
  it('軟規則：換 SRAM 套件時飛輪自動改成可用的選項，雙邊功率計自動避開 165mm 曲柄', () => {
    const b = bike('tarmac-sl8'), s = state('tarmac-sl8');
    expect(blockReason(b, { ...s.build, cassette: 'cs-1134' }, 'groupset', 'red-axs')).toBeNull(); // 觸發零件不被擋
    const fixed = autoFix(b, { ...s.build, cassette: 'cs-1134', groupset: 'red-axs' });
    expect(blockReason(b, fixed, 'cassette', fixed.cassette)).toBeNull();
    expect(autoFix(b, { ...s.build, crank: 'crank-165', powermeter: 'pm-dual' }).crank).not.toBe('crank-165');
  });
});

describe('尺寸推薦', () => {
  const b = bike('tarmac-sl8');
  const r = (z) => z.rider;
  it('身高落在單一尺寸中間', () => {
    const z = b.sizes[3];
    const mid = Math.round((r(z).heightMin + r(z).heightMax) / 2);
    expect(recommendSize(b, mid)).toEqual({ sizes: [z.label], between: false, outOfRange: false });
  });
  it('身高剛好落在邊界 → 介於兩個尺寸之間', () => {
    const a = b.sizes[2], c = b.sizes[3];
    const res = recommendSize(b, r(a).heightMax);
    expect(res.between).toBe(true);
    expect(res.sizes).toEqual([a.label, c.label]);
    expect(recommendSize(b, r(c).heightMin).sizes).toEqual([a.label, c.label]);
  });
  it('超出所有尺寸範圍 → 最接近的尺寸並標示 outOfRange', () => {
    expect(recommendSize(b, 140)).toEqual({ sizes: [b.sizes[0].label], between: false, outOfRange: true });
    expect(recommendSize(b, 215)).toEqual({ sizes: [b.sizes.at(-1).label], between: false, outOfRange: true });
  });
  it('空值、非數字、不合理的身高 → null', () => {
    for (const v of [undefined, null, '', 'abc', NaN, -5, 0, 500, Infinity]) expect(recommendSize(b, v)).toBeNull();
  });
  it('跨下長不合理時忽略，不影響結果', () => {
    expect(recommendSize(b, 180, 'xx')).toEqual(recommendSize(b, 180));
    expect(recommendSize(b, 180, 999)).toEqual(recommendSize(b, 180));
  });
  it('字串數字也能用', () => {
    expect(recommendSize(b, '180')).toEqual(recommendSize(b, 180));
  });
});

describe('網址 hash 解析', () => {
  it('編碼後再解析，得到相同組合', () => {
    const s = state('dogma-f', { sizeLabel: '550', colorIndex: 1, finishId: 'raw-gloss' });
    s.build = autoFix(bike('dogma-f'), { ...s.build, wheels: 'c35', crank: 'crank-165', tube: 'tube-tpu' });
    const d = decodeHash(encodeHash(s));
    expect(d.bikeId).toBe('dogma-f');
    expect(d.sizeLabel).toBe('550');
    expect(d.colorIndex).toBe(1);
    expect(d.finishId).toBe('raw-gloss');
    expect(d.build).toEqual(s.build);
  });
  it('新格式只記錄和預設不同的欄位；預設組合只有車款與尺寸', () => {
    const def = state('dogma-f');
    expect(encodeHash(def)).toBe(`#dogma-f/${def.sizeLabel}`);
    const h = encodeHash({ ...def, build: { ...def.build, wheels: 'c65' }, tireWidth: 25 });
    expect(h).toBe(`#dogma-f/${def.sizeLabel}?w=c65&t=${def.build.tires}-25`);
    expect(h.split('/').length).toBeLessThanOrEqual(2);
  });
  it('舊格式（27 段）的完整連結仍可讀取，且與新格式解析結果相同', () => {
    const s = state('dogma-f', { colorIndex: 2, finishId: 'raw-matte' });
    s.build = autoFix(bike('dogma-f'), { ...s.build, wheels: 'c35', crank: 'crank-165' });
    expect(decodeHash(encodeHashLegacy(s))).toEqual(decodeHash(encodeHash(s)));
  });
  it('新格式的參數也走白名單（不存在的零件、錯誤分類、惡意字串都忽略）', () => {
    const d = decodeHash('#tarmac-sl8/56?w=gp5000&g=<script>&t=nope-28&k=99x&crank=crank-165');
    const def = state('tarmac-sl8');
    expect(d.build.wheels).toBe(def.build.wheels);
    expect(d.build.groupset).toBe(def.build.groupset);
    expect(d.build.crank).toBe('crank-165');
    expect(d.colorIndex).toBe(0);
  });
  it('缺少欄位 → 用車款預設值補齊', () => {
    const d = decodeHash('#tarmac-sl8');
    expect(d.bikeId).toBe('tarmac-sl8');
    expect(d.sizeLabel).toBe(bike('tarmac-sl8').defaultSize);
    expect(d.build).toEqual(autoFix(bike('tarmac-sl8'), defaultBuild(bike('tarmac-sl8'))));
  });
  it('舊格式連結（沒有車表與改裝分類）仍可解析', () => {
    expect(decodeHash('#tarmac-sl8/56/duraace/c50/split/corsa-pro-28/short/pd-r9100/0p').build.groupset).toBe('duraace');
  });
  it('不存在的車款 id → null（呼叫端改用預設車款）', () => {
    expect(decodeHash('#no-such-bike/56')).toBeNull();
    expect(decodeHash('')).toBeNull();
    expect(decodeHash('#')).toBeNull();
  });
  it('不存在或分類不符的零件 id → 忽略，退回預設零件', () => {
    const d = decodeHash('#tarmac-sl8/56/not-a-part/c50/gp5000/xx-99/short');
    const def = autoFix(bike('tarmac-sl8'), defaultBuild(bike('tarmac-sl8')));
    expect(d.build.groupset).toBe(def.groupset);   // 不存在
    expect(d.build.cockpit).toBe(def.cockpit);     // gp5000 是輪胎，不能當把手
    expect(d.sizeLabel).toBe('56');
  });
  it('惡意字串（<script>、javascript:、壞掉的 % 編碼、超長字串）不會出錯，安全地退回', () => {
    expect(decodeHash('#<script>alert(1)</script>')).toBeNull();
    expect(decodeHash('#custom-<script>alert(1)</script>')).toBeNull();
    expect(decodeHash('#javascript:alert(1)')).toBeNull();
    expect(() => decodeHash('#%E0%A4%A/56')).not.toThrow();
    expect(decodeHash('#%E0%A4%A/56')).toBeNull();
    expect(decodeHash('#' + 'a'.repeat(5000))).toBeNull();
    const d = decodeHash('#tarmac-sl8/<img src=x onerror=alert(1)>/%3Cscript%3E/c50');
    expect(d.sizeLabel).toBe(bike('tarmac-sl8').defaultSize);
    expect(Object.values(d.build).every((id) => partById(id))).toBe(true);
  });
  it('超過車架間隙的胎寬 → 退回預設胎寬', () => {
    expect(decodeHash('#dogma-f/540/duraace/c50/integrated/pzero-32').tireWidth).toBeLessThanOrEqual(28);
  });
});

describe('資料完整性', () => {
  it('每台車的 defaultBuild 引用的零件都存在、分類正確，而且不違反相容性規則', () => {
    for (const b of DATA.bikes) {
      for (const [cat, id] of Object.entries(b.defaultBuild)) {
        const p = partById(id);
        expect(p, `${b.id} ${cat}:${id}`).toBeTruthy();
        expect(p.category, `${b.id} ${cat}:${id}`).toBe(cat);
        expect(blockReason(b, b.defaultBuild, cat, id), `${b.id} ${cat}:${id}`).toBeNull();
      }
      expect(b.sizes.some((z) => z.label === b.defaultSize), `${b.id} defaultSize`).toBe(true);
      expect(widthBlockReason(b, b.defaultTireWidth ?? 28), `${b.id} tire`).toBeNull();
    }
  });
  it('每個尺寸都有 rider 範圍，範圍不倒置，相鄰尺寸遞增且不重疊', () => {
    for (const b of DATA.bikes) {
      b.sizes.forEach((z, i) => {
        const r = z.rider, tag = `${b.id} ${z.label}`;
        for (const k of ['heightMin', 'heightMax', 'inseamMin', 'inseamMax']) expect(Number.isFinite(r?.[k]), `${tag} ${k}`).toBe(true);
        expect(r.heightMin, tag).toBeLessThan(r.heightMax);
        expect(r.inseamMin, tag).toBeLessThan(r.inseamMax);
        if (i) {
          const p = b.sizes[i - 1].rider;
          expect(r.heightMin, `${tag} 與前一號身高重疊`).toBeGreaterThan(p.heightMax);
          expect(r.inseamMin, `${tag} 與前一號跨下長重疊`).toBeGreaterThan(p.inseamMax);
        }
      });
    }
  });
  it('零件 id 全域唯一，每個分類都有預設零件，規則引用的零件都存在', () => {
    const ids = DATA.parts.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of DATA.categories) expect(DATA.parts.some((p) => p.category === c.id), c.id).toBe(true);
    for (const r of DATA.rules.filter((x) => x.type === 'disallow')) {
      for (const id of [...r.disallow, ...(r.when.part ?? [])]) expect(partById(id), `${r.id} → ${id}`).toBeTruthy();
      for (const id of r.when.bike ?? []) expect(DATA.bikes.some((b) => b.id === id), `${r.id} → ${id}`).toBe(true);
    }
  });
  it('價格與重量都是非負數字', () => {
    for (const p of DATA.parts) {
      expect(p.price, p.id).toBeGreaterThanOrEqual(0);
      if (!p.sizes) expect(Number.isFinite(p.weight), p.id).toBe(true);
    }
    for (const b of DATA.bikes) { expect(b.basePrice).toBeGreaterThan(0); expect(b.frameWeight).toBeGreaterThan(0); }
  });
});

describe('自訂車款（網址裡的 custom-<slug>）', async () => {
  await import('../src/customBike.js'); // 註冊 resolver
  it('合法的名稱可由網址重建，同名稱得到同一台車', () => {
    const a = decodeHash('#custom-giant-propel');
    expect(a.bikeId).toBe('custom-giant-propel');
    expect(bikeById('custom-giant-propel').brand).toBe('Giant');
  });
  it('含 HTML／腳本字元的 id 一律拒絕', () => {
    for (const h of ['#custom-<script>alert(1)</script>', '#custom-"><img src=x onerror=alert(1)>', '#custom-' + 'x'.repeat(60), '#custom-']) {
      expect(decodeHash(h), h).toBeNull();
    }
  });
});
