// 抽鱼概率自测：node scripts/test-gacha.js
const assert = require('assert');
const FD = require('../src/shared/fish-data');

// 1. 数据完整性
const ids = new Set();
for (const s of FD.SPECIES) {
  assert(!ids.has(s.id), `重复的鱼种 id: ${s.id}`);
  ids.add(s.id);
  assert(FD.TIER_MAP[s.tier], `${s.id} 稀有度无效`);
  assert(s.weight > 0 && s.size[0] > 0 && s.size[1] >= s.size[0], `${s.id} 权重/体长无效`);
  assert(s.look && s.look.shape && s.look.body && s.look.tail, `${s.id} 外观缺字段`);
}
const tierSum = FD.TIERS.reduce((a, t) => a + t.prob, 0);
assert(Math.abs(tierSum - 1) < 1e-9, `档位概率之和应为 1，实际 ${tierSum}`);
const speciesSum = FD.SPECIES.reduce((a, s) => a + s.prob, 0);
assert(Math.abs(speciesSum - 1) < 1e-9, `鱼种概率之和应为 1，实际 ${speciesSum}`);
console.log(`✓ 共 ${FD.SPECIES.length} 种鱼，数据完整，概率和为 1`);

// 2. 蒙特卡洛：不带保底，实际分布应接近理论值
let seed = 12345;
const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const N = 1_000_000;
const tierCount = {}, spCount = {};
let shiny = 0;
for (let i = 0; i < N; i++) {
  const r = FD.rollFish(rng, null);
  tierCount[r.tier] = (tierCount[r.tier] || 0) + 1;
  spCount[r.speciesId] = (spCount[r.speciesId] || 0) + 1;
  if (r.shiny) shiny++;
  const sp = FD.SPECIES_MAP[r.speciesId];
  assert(r.size >= sp.size[0] && r.size <= sp.size[1], `体长越界 ${r.speciesId} ${r.size}`);
}
console.log('\n稀有度   理论       实际');
for (const t of FD.TIERS) {
  const real = (tierCount[t.id] || 0) / N;
  const sd = Math.sqrt(t.prob * (1 - t.prob) / N);
  console.log(`${t.name}   ${(t.prob * 100).toFixed(3).padStart(7)}%  ${(real * 100).toFixed(3).padStart(7)}%`);
  assert(Math.abs(real - t.prob) < 5 * sd + 1e-6, `${t.name} 偏差过大`);
}
for (const s of FD.SPECIES) {
  const real = (spCount[s.id] || 0) / N;
  const sd = Math.sqrt(s.prob * (1 - s.prob) / N);
  assert(Math.abs(real - s.prob) < 5 * sd + 1e-6, `${s.name} 概率偏差过大：理论 ${s.prob} 实际 ${real}`);
}
console.log(`✓ ${FD.SPECIES.length} 种鱼的实际概率都在 5σ 以内`);
console.log(`✓ 闪光率 ${(shiny / N * 100).toFixed(3)}%（理论 ${(FD.SHINY_RATE * 100).toFixed(3)}%）`);

// 3. 保底：sinceEpic 达到阈值时必出史诗及以上
for (let i = 0; i < 20000; i++) {
  const r = FD.rollFish(rng, { sinceEpic: FD.PITY_EPIC - 1 });
  assert(FD.tierRank(r.tier) >= FD.tierRank('epic'), '保底失效');
}
console.log(`✓ 保底：连续 ${FD.PITY_EPIC} 条未出史诗时，下一条必出史诗及以上`);

// 4. 带保底的长期模拟：平均多少条出一次传说 / 神话
let since = 0, legend = 0, myth = 0;
const M = 200_000;
for (let i = 0; i < M; i++) {
  const r = FD.rollFish(rng, { sinceEpic: since });
  since = FD.tierRank(r.tier) >= FD.tierRank('epic') ? 0 : since + 1;
  if (r.tier === 'legendary') legend++;
  if (r.tier === 'mythic') myth++;
}
console.log(`\n平均每 ${(M / legend).toFixed(0)} 条出一条传说，每 ${(M / myth).toFixed(0)} 条出一条神话`);
console.log(`按默认 5 分钟/条、每天 AI 工作 6 小时（72 条）：约 ${(M / legend / 72).toFixed(1)} 天一条传说，${(M / myth / 72).toFixed(1)} 天一条神话`);
console.log('\n全部通过 ✓');
