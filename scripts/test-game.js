// 鱼塘容量与"高级鱼替换垃圾鱼"自测：node scripts/test-game.js
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { Store } = require('../src/main/store');
const { Game, grade } = require('../src/main/game');
const FD = require('../src/shared/fish-data');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-gametest-'));
const store = new Store(dir);
const game = new Game(store);
assert.strictEqual(store.state.settings.pondCapacity, 15, '默认容量应为 15');

// 1. 先装满 15 条普通鱼
for (let i = 0; i < 15; i++) game.catchFish('test', 'common');
assert.strictEqual(game.pondCount(), 15);

// 2. 再钓一条普通鱼：不比塘里的鱼高级 → 进鱼篓，不替换
let ev = game.catchFish('test', 'common');
if (!ev.fish.shiny) {
  assert.strictEqual(ev.fish.inPond, false, '同级的鱼不应替换');
  assert.strictEqual(ev.replaced, null);
}
assert.strictEqual(game.pondCount(), 15);
console.log('✓ 塘满时，同级新鱼进鱼篓，不替换');

// 3. 钓一条稀有鱼 → 替换掉塘里最普通、最早的那条
const oldest = store.state.fish.filter((f) => f.inPond).sort((a, b) => grade(a) - grade(b) || a.caughtAt - b.caughtAt)[0];
ev = game.catchFish('test', 'rare');
assert.strictEqual(ev.fish.inPond, true, '更高级的鱼应进鱼塘');
assert(ev.replaced, '应记录被替换的鱼');
assert.strictEqual(FD.SPECIES_MAP[ev.replaced.speciesId].tier, 'common', '被替换的应是普通鱼');
assert.strictEqual(store.state.fish.find((f) => f.uid === ev.replaced.uid).inPond, false, '被替换的鱼应在鱼篓里（不是被删掉）');
assert.strictEqual(game.pondCount(), 15, '容量保持 15');
assert(grade(oldest) <= grade(store.state.fish.find((f) => f.uid === ev.replaced.uid)), '替换的是等级最低的鱼');
console.log(`✓ 塘满时，稀有鱼替换掉普通鱼（${FD.SPECIES_MAP[ev.replaced.speciesId].name} → 鱼篓）`);

// 4. 一路钓传说鱼，塘里普通鱼会逐渐被替换，但不会替换比自己高级的
for (let i = 0; i < 20; i++) game.catchFish('test', 'legendary');
const inPond = store.state.fish.filter((f) => f.inPond);
assert.strictEqual(inPond.length, 15);
assert(inPond.every((f) => FD.tierRank(FD.SPECIES_MAP[f.speciesId].tier) >= FD.tierRank('legendary') || f.shiny), '最后塘里应全是传说鱼');
assert.strictEqual(store.state.fish.length, 15 + 1 + 1 + 20, '鱼一条都没丢');
console.log('✓ 连续钓到高级鱼后，鱼塘里只剩高级鱼，总数不丢');

// 5. 调小容量：多出来的最普通的鱼进鱼篓
game.state.settings.pondCapacity = 10;
game.fillPond();
assert.strictEqual(game.pondCount(), 10);
console.log('✓ 调小容量时，多出来的鱼进鱼篓');

store.flush();
fs.rmSync(dir, { recursive: true, force: true });
console.log('\n鱼塘容量测试全部通过 ✓');
