// 價格 / 重量 / 指標（純邏輯）
import { DATA, bikeById, partById, sizeOf } from './data.js';

/** 零件重量（輪胎依寬度） */
export function partWeight(part, tireWidth) {
  if (!part.sizes) return part.weight;
  const hit = part.sizes.find((s) => s.width === tireWidth);
  return (hit ?? part.sizes[Math.floor(part.sizes.length / 2)]).weight;
}

export const SIZE_STEP_G = 40; // 每差一號約 ±40g（approx）

export function computeSummary(s) {
  if (!s) return null;
  const bike = bikeById(s.bikeId);
  if (!bike) return null;
  const size = sizeOf(bike, s.sizeLabel);
  const idx = bike.sizes.indexOf(size), defIdx = bike.sizes.findIndex((x) => x.label === bike.defaultSize);
  const frameWeight = bike.frameWeight + (idx - defIdx) * SIZE_STEP_G;

  const items = DATA.categories.map((c) => {
    const part = partById(s.build[c.id]);
    return { category: c, part, price: part?.price ?? 0, weight: part ? partWeight(part, s.tireWidth) : 0 };
  });
  const price = bike.basePrice + items.reduce((a, x) => a + x.price, 0);
  const weight = frameWeight + items.reduce((a, x) => a + x.weight, 0);

  const stats = { efficiency: 5, ...bike.stats }; // 效率：傳動與滾動阻力（陶瓷培林、大導輪、打蠟鏈條、內胎）
  const widthFx = DATA.tireWidths.find((w) => w.width === s.tireWidth)?.effect ?? {};
  for (const fx of [...items.map((x) => x.part?.effect ?? {}), widthFx]) {
    for (const k of Object.keys(stats)) stats[k] += fx[k] ?? 0;
  }
  for (const k of Object.keys(stats)) stats[k] = Math.max(0, Math.min(10, stats[k]));

  return { bike, size, frameWeight, items, price, weight, stats };
}

