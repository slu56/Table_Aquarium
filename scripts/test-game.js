// 鱼塘容量、自动换金币、待选自测：node scripts/test-game.js
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Store } = require('../src/main/store');
const { Game, grade, coinsOf, PENDING_MAX } = require('../src/main/game');
const FD = require('../src/shared/fish-data');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-gametest-'));
const store = new Store(dir);
const game = new Game(store);
// rollFish 每次依次取 5 个随机数：档位、鱼种、尺寸、闪光、种子；把第 4 个固定成 0.99，测试里就不会随机出闪光
let calls = 0;
game.rng = () => (calls++ % 5 === 3 ? 0.99 : Math.random());
const st = store.state;
const tierOf = (f) => FD.SPECIES_MAP[f.speciesId].tier;
const has = (uid) => st.fish.some((f) => f.uid === uid);
assert.strictEqual(st.settings.pondCapacity, 15, '默认容量应为 15');
assert.strictEqual(st.coins, 6, '新存档送 6 枚金币');

// 1. 先装满 15 条普通鱼
for (let i = 0; i < 15; i++) game.catchFish('test', 'common');
assert.strictEqual(game.pondCount(), 15);

// 2. 塘满后再钓普通鱼：和塘里最普通的鱼同级 → 放进待选
let ev = game.catchFish('test', 'common');
assert.strictEqual(ev.pending, true, '同级的鱼应进待选');
assert.strictEqual(ev.fish.inPond, false);
assert.strictEqual(ev.replaced, null);
assert(has(ev.fish.uid) && st.fish.find((f) => f.uid === ev.fish.uid).pending, '待选的鱼要留在存档里');
const pendingCommon = ev.fish.uid;
console.log('✓ 塘满时，同级新鱼进待选');

// 3. 钓到稀有鱼 → 塘里最普通的那条自动换成金币（从存档里删掉），稀有鱼进塘
let coins = st.coins;
ev = game.catchFish('test', 'rare');
assert.strictEqual(ev.fish.inPond, true, '更高级的鱼应进鱼塘');
assert(ev.replaced && ev.replaced.coins > 0, '被替换的鱼应换成金币');
assert.strictEqual(FD.SPECIES_MAP[ev.replaced.speciesId].tier, 'common');
assert(!has(ev.replaced.uid), '被替换的鱼不再留在鱼篓里');
assert.strictEqual(st.coins, coins + ev.replaced.coins);
assert.strictEqual(game.pondCount(), 15);
console.log(`✓ 稀有鱼把普通鱼换成了 ${ev.replaced.coins} 金币`);

// 4. 把塘里换成全是稀有鱼，再钓一条普通鱼 → 比塘里都普通，直接换成金币
let pruned = [];
for (let i = 0; i < 14; i++) pruned.push(...game.catchFish('test', 'rare').autoSold);
assert(game.pondFish().every((f) => tierOf(f) === 'rare'), '塘里应全是稀有鱼');
assert(!has(pendingCommon) && pruned.some((x) => x.uid === pendingCommon), '塘里全升级后，待选里落后的普通鱼自动换成金币');
console.log('✓ 塘里整体升级后，待选里落后的鱼自动换成金币');
coins = st.coins;
const before = st.fish.length;
ev = game.catchFish('test', 'common');
assert(ev.sold > 0, '更普通的新鱼应直接换成金币');
assert.strictEqual(ev.sold, coinsOf(ev.fish));
assert.strictEqual(st.fish.length, before, '换成金币的鱼不进存档');
assert.strictEqual(st.coins, coins + ev.sold);
console.log(`✓ 比塘里都普通的新鱼直接换成 ${ev.sold} 金币`);

// 5. 同级稀有鱼进待选；选一条塘里的鱼换下来（换下来的那条换成金币）
ev = game.catchFish('test', 'rare');
assert.strictEqual(ev.pending, true);
const target = game.pondFish().sort((a, b) => a.size - b.size)[0];
coins = st.coins;
let r = game.swapIn(ev.fish.uid, target.uid);
assert(r.ok && r.coins === coinsOf(target), '换下来的鱼应换成金币');
assert(!has(target.uid));
assert.strictEqual(st.fish.find((f) => f.uid === ev.fish.uid).inPond, true);
assert.strictEqual(st.fish.find((f) => f.uid === ev.fish.uid).pending, false);
assert.strictEqual(game.pondCount(), 15);
assert.strictEqual(st.coins, coins + r.coins);
ev = game.catchFish('test', 'rare');
r = game.swapIn(ev.fish.uid, null);
assert.strictEqual(r.ok, false, '塘满时不选要换下来的鱼不能换');
game.sell(ev.fish.uid);
console.log('✓ 待选的鱼可以换进鱼塘，换下来的鱼变成金币');

// 6. 待选的鱼直接换成金币
ev = game.catchFish('test', 'rare');
coins = st.coins;
r = game.sell(ev.fish.uid);
assert(r.ok && r.coins > 0 && st.coins === coins + r.coins && !has(ev.fish.uid));
console.log('✓ 待选的鱼可以直接换成金币');

// 7. 待选最多留 PENDING_MAX 条，多出来的最不值钱的自动换成金币
let trimmed = 0;
for (let i = 0; i < PENDING_MAX + 3; i++) trimmed += game.catchFish('test', 'rare').autoSold.length;
assert.strictEqual(game.pendingFish().length, PENDING_MAX, `待选不超过 ${PENDING_MAX} 条`);
assert.strictEqual(trimmed, 3, '多出来的 3 条自动换成金币');
console.log(`✓ 待选最多 ${PENDING_MAX} 条，多出来的自动换成金币`);

// 8. 卖掉塘里的一条，空位自动由待选补上
const pend = game.pendingFish().length;
r = game.sell(game.pondFish()[0].uid);
assert(r.ok);
assert.strictEqual(game.pondCount(), 15, '空位由待选补上');
assert.strictEqual(game.pendingFish().length, pend - 1);
console.log('✓ 塘里卖掉一条后，待选的鱼自动补位');

// 9. 调小容量：多出来的最普通的鱼进鱼篓（不卖）
const total = st.fish.length;
st.settings.pondCapacity = 10;
game.fillPond();
assert.strictEqual(game.pondCount(), 10);
assert.strictEqual(st.fish.length, total);
console.log('✓ 调小容量时，多出来的鱼进鱼篓');

// 10. 金币估值：越稀有、越大、闪光越值钱
const sp = (id) => FD.SPECIES_MAP[id];
const common = FD.SPECIES.find((s) => s.tier === 'common'), myth = FD.SPECIES.find((s) => s.tier === 'mythic');
assert(FD.coinValue(common, common.size[1], false) > FD.coinValue(common, common.size[0], false));
assert(FD.coinValue(common, common.size[0], true) >= FD.coinValue(common, common.size[0], false) * 2, '闪光约 ×3');
assert(FD.coinValue(myth, myth.size[0], false) > FD.coinValue(sp(common.id), common.size[1], true));
assert(st.stats.coinsEarned + 6 === st.coins && st.stats.sold > 0, '金币 = 开局 6 枚 + 卖鱼所得');
console.log(`✓ 金币估值：普通 ${FD.coinValue(common, common.size[0], false)}~${FD.coinValue(common, common.size[1], false)}，神话起步 ${FD.coinValue(myth, myth.size[0], false)}`);
void grade;
store.flush();

// ───────────── 金币玩法：干活攒金币 → 花金币抽鱼 ─────────────
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-drawtest-'));
const store2 = new Store(dir2);
const g2 = new Game(store2);
const s2 = store2.state;
assert.strictEqual(s2.coins, 6, '新存档送 6 枚金币（2 抽）');

// 11. AI 干活满 5 分钟 → +1 金币；2 个会话同时干活 ×1.5
const busy = (sessions) => ({ active: true, sessions, sources: { claude: { enabled: true, active: sessions } } });
s2.progress = FD.COIN_SECONDS - 0.5;
g2.lastTick = Date.now() - 1000;
let coinEv = null; g2.once('coin', (e) => { coinEv = e; });
g2.onMonitorStatus(busy(1));
assert(coinEv && coinEv.gained === 1 && s2.coins === 7, '满 5 分钟得 1 枚金币');
s2.progress = 0; g2.lastTick = Date.now() - 10000;
g2.onMonitorStatus(busy(2));
assert(Math.abs(s2.progress - 15) < 0.5, '2 个会话同时干活，进度 ×1.5');
g2.onMonitorStatus({ active: false, sessions: 0, sources: {} });
console.log('✓ AI 每干活 5 分钟得 1 枚金币，多会话加速');

// 12. 抽一次花 3 枚；金币不够抽不了
s2.coins = 4;
let r2 = g2.draw(1);
assert(r2.ok && r2.cost === 3 && s2.coins === 1 && r2.results.length === 1);
r2 = g2.draw(1);
assert.strictEqual(r2.ok, false, '金币不够不能抽');
assert.strictEqual(s2.coins, 1, '抽不了不扣钱');
console.log('✓ 抽一次 3 金币，金币不够抽不了');

// 13. 十连 30 枚，必出稀有及以上：让随机数一直抽到普通，第 10 抽保底稀有
s2.coins = 30;
g2.rng = () => 0.02;   // 档位总落在"普通"，也不会是闪光
r2 = g2.draw(10);
assert(r2.ok && r2.cost === 30 && s2.coins === 0 && r2.results.length === 10);
assert(r2.results.slice(0, 9).every((x) => x.tier === 'common'));
assert(r2.results[9].guaranteed && FD.tierRank(r2.results[9].tier) >= FD.tierRank('rare'), '十连保底稀有及以上');
console.log('✓ 十连 30 金币，必出稀有及以上');

// 14. 史诗保底：连续 39 抽没出史诗，第 40 抽必出
s2.stats.sinceEpic = FD.PITY_EPIC - 1; s2.coins = 3;
r2 = g2.draw(1);
assert(FD.tierRank(r2.results[0].tier) >= FD.tierRank('epic') && r2.results[0].pity, `第 ${FD.PITY_EPIC} 抽必出史诗及以上`);
assert.strictEqual(s2.stats.sinceEpic, 0);
console.log(`✓ 连续 ${FD.PITY_EPIC} 抽必出史诗及以上`);

// 15. 全抽了：按金币能抽几次抽几次；每满 10 抽有保底
s2.coins = 70;
r2 = g2.draw(-1);
const sales = r2.results.reduce((a, x) => a + (x.sold || 0) + (x.replaced ? x.replaced.coins : 0), 0) + r2.autoSold.reduce((a, x) => a + x.coins, 0);
assert(r2.ok && r2.count === 23 && r2.cost === 69 && s2.coins === 1 + sales, '70 金币全抽 = 23 次，剩 1 枚（加上塘满自动卖鱼的钱）');
assert(FD.tierRank(r2.results[9].tier) >= FD.tierRank('rare') && FD.tierRank(r2.results[19].tier) >= FD.tierRank('rare'), '每 10 抽一次保底');
console.log('✓ 全抽了：70 金币抽 23 次，每 10 抽保底');

// 16. 自动卖：抽到普通鱼直接卖掉，不进鱼塘
s2.settings.autoSell = 'common'; s2.coins = 3;
const n0 = s2.fish.length;
r2 = g2.draw(1);
assert(r2.results[0].sold > 0 && r2.results[0].soldWhy === 'auto' && s2.fish.length === n0, '普通鱼按设置自动卖掉');
assert.strictEqual(s2.coins, r2.results[0].sold);
s2.settings.autoSell = 'none';
console.log('✓ 设置了自动卖，普通鱼直接卖掉');

// 17. 一键卖：只卖鱼篓和待选里的，不动鱼塘
for (const f of s2.fish.slice(0, 3)) f.inPond = false;
const pondBefore = g2.pondCount();
r2 = g2.sellBelow('common');
assert(r2.ok && r2.count >= 1 && g2.pondCount() === pondBefore, '一键卖不动鱼塘里的鱼');
console.log(`✓ 一键卖掉鱼篓里的普通鱼 ×${r2.count}，+${r2.coins} 金币`);

// 17b. 高级鱼饵：10 金币一竿，只钓稀有及以上；概率和设定一致；性价比（每条史诗+花的金币）比普通鱼饵高
g2.rng = Math.random;
s2.coins = 12;
r2 = g2.draw(1, 'premium');
assert(r2.ok && r2.cost === 10 && r2.bait === 'premium' && FD.tierRank(r2.results[0].tier) >= FD.tierRank('rare'), '高级鱼饵只钓稀有及以上');
assert.strictEqual(g2.draw(1, 'premium').ok, false, '金币不够不能用高级鱼饵');
const cnt = {}, N = 40000;
for (let i = 0; i < N; i++) { const t = FD.rollFish(Math.random, null, null, FD.PREMIUM_PROBS).tier; cnt[t] = (cnt[t] || 0) + 1; }
assert(!cnt.common && !cnt.uncommon, '高级鱼饵钓不到普通和优良');
for (const t of ['rare', 'epic', 'legendary', 'mythic']) assert(Math.abs(cnt[t] / N - FD.PREMIUM_PROBS[t]) < 0.012, `高级鱼饵 ${t} 概率`);
const epicPlus = (probs) => ['epic', 'legendary', 'mythic'].reduce((a, t) => a + probs[t], 0);
const normalCost = FD.DRAW_COST / epicPlus(Object.fromEntries(FD.TIERS.map((t) => [t.id, t.prob])));
const premiumCost = FD.PREMIUM_COST / epicPlus(FD.PREMIUM_PROBS);
assert(premiumCost < normalCost, '想钓史诗以上，高级鱼饵更划算');
console.log(`✓ 高级鱼饵：只钓稀有+；平均 ${premiumCost.toFixed(0)} 金币一条史诗+（普通鱼饵要 ${normalCost.toFixed(0)}）`);

// 18. 老存档升级：送 9 枚金币，去掉"每条鱼的时长"设置
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-migtest-'));
fs.writeFileSync(path.join(dir3, 'save.json'), JSON.stringify({ version: 1, fish: [], settings: { catchMinutes: 5 }, stats: {} }));
const store3 = new Store(dir3);
assert.strictEqual(store3.state.coins, 9, '老存档送 9 枚金币');
assert.strictEqual(store3.state.welcomeCoins, 9);
assert(!('catchMinutes' in store3.state.settings));
console.log('✓ 老存档升级：送 9 枚金币（3 抽）');

// 19. 经济平衡：全卖的期望回本 < 100%（不能靠抽了卖无限刷）
let evSell = 0;
for (const t of FD.TIERS) {
  const list = FD.SPECIES.filter((s) => s.tier === t.id), wsum = list.reduce((a, s) => a + s.weight, 0);
  for (const s of list) for (let k = 0; k < 200; k++) {
    const size = s.size[0] + (s.size[1] - s.size[0]) * Math.pow((k + 0.5) / 200, 2.2);
    evSell += t.prob * (s.weight / wsum) / 200 * FD.coinValue(s, size, false);
  }
}
assert(evSell < FD.DRAW_COST * 0.9, `抽一次全卖的期望 ${evSell.toFixed(2)} 金币，应明显低于 ${FD.DRAW_COST}`);
// 高级鱼饵同理：钓上来全卖掉也回不了本
let evPrem = 0;
for (const [tid, p] of Object.entries(FD.PREMIUM_PROBS)) {
  const list = FD.SPECIES.filter((s) => s.tier === tid), wsum = list.reduce((a, s) => a + s.weight, 0);
  for (const s of list) for (let k = 0; k < 200; k++) {
    const size = s.size[0] + (s.size[1] - s.size[0]) * Math.pow((k + 0.5) / 200, 2.2);
    evPrem += p * (s.weight / wsum) / 200 * FD.coinValue(s, size, false);
  }
}
assert(evPrem < FD.PREMIUM_COST * 0.9, `高级鱼饵全卖的期望 ${evPrem.toFixed(2)}，应明显低于 ${FD.PREMIUM_COST}`);
console.log(`✓ 经济：高级鱼饵钓一竿卖掉平均回本 ${evPrem.toFixed(2)} / ${FD.PREMIUM_COST} 金币（${Math.round(evPrem / FD.PREMIUM_COST * 100)}%）`);
console.log(`✓ 经济：抽一次卖掉平均回本 ${evSell.toFixed(2)} / ${FD.DRAW_COST} 金币（${Math.round(evSell / FD.DRAW_COST * 100)}%）`);

store2.flush(); store3.flush();
for (const d of [dir, dir2, dir3]) fs.rmSync(d, { recursive: true, force: true });
console.log('\n鱼塘容量 / 金币 / 待选 / 抽鱼测试全部通过 ✓');
