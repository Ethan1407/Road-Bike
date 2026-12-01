// 尺寸推薦（純邏輯）
const dist = (v, lo, hi) => (v < lo ? lo - v : v > hi ? v - hi : 0);
const NEAR = 1; // cm
const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));

/**
 * @returns { sizes: label[]（1 或 2 個）, between: boolean, outOfRange: boolean } 或 null（身高不是合理數字）
 * 身高必填（100–230 cm）、跨下長選填（不合理的值忽略）。落在兩個尺寸之間（兩者都適合、或卡在兩者的空隙）→ between
 */
export function recommendSize(bike, height, inseam) {
  const h = num(height), i0 = num(inseam);
  if (!bike?.sizes?.length || !Number.isFinite(h) || h < 100 || h > 230) return null;
  const ins = Number.isFinite(i0) && i0 >= 40 && i0 <= 120 ? i0 : null;
  const score = (s) => dist(h, s.rider.heightMin, s.rider.heightMax) + (ins ? dist(ins, s.rider.inseamMin, s.rider.inseamMax) * 1.5 : 0);
  const first = bike.sizes[0].rider, last = bike.sizes.at(-1).rider;
  const outOfRange = h < first.heightMin || h > last.heightMax;
  const fits = bike.sizes.filter((s) => score(s) === 0);
  if (fits.length >= 2) return { sizes: fits.slice(0, 2).map((s) => s.label), between: true, outOfRange: false };
  if (fits.length === 1) {
    // 尺寸範圍首尾相接：身高離相鄰尺寸 1 cm 以內，也視為「介於兩個尺寸之間」
    const i = bike.sizes.indexOf(fits[0]);
    const prev = bike.sizes[i - 1], next = bike.sizes[i + 1];
    if (next && next.rider.heightMin - h <= NEAR) return { sizes: [fits[0].label, next.label], between: true, outOfRange: false };
    if (prev && h - prev.rider.heightMax <= NEAR) return { sizes: [prev.label, fits[0].label], between: true, outOfRange: false };
    return { sizes: [fits[0].label], between: false, outOfRange: false };
  }
  if (outOfRange) return { sizes: [(h < first.heightMin ? bike.sizes[0] : bike.sizes.at(-1)).label], between: false, outOfRange: true };
  const ranked = [...bike.sizes].sort((a, b) => score(a) - score(b));
  const [a, b] = ranked;
  const ia = bike.sizes.indexOf(a), ib = bike.sizes.indexOf(b);
  if (Math.abs(ia - ib) === 1 && score(b) - score(a) < 3) {
    return { sizes: (ia < ib ? [a, b] : [b, a]).map((s) => s.label), between: true, outOfRange: false };
  }
  return { sizes: [a.label], between: false, outOfRange: false };
}
