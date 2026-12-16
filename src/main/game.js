/*
 * 游戏规则
 *
 *   赚金币：AI 每干活满 5 分钟 → +1 金币（固定，不能改）。
 *           多个会话同时干活按总工作量算：每多一个会话 +50%，最高 ×3。
 *   金币钓鱼：普通鱼饵钓一竿 3 金币；十连竿 30 金币，必出至少一条稀有及以上；
 *           高级鱼饵钓一竿 10 金币，只会钓到稀有及以上（史诗 22%、传说 6.5%、神话 1.5%）；
 *           连续 40 竿没出史诗及以上，第 40 竿必出（保底）。
 *   卖鱼：  按稀有度定价（普通 1 · 优良 2 · 稀有 3 · 史诗 6 · 传说 15 · 神话 40），个头越大最多 +50%，闪光 ×3。
 *   鱼塘满（默认 15 条）时，新抽到的鱼和塘里最普通的那条比：
 *           更高级 → 那条自动卖掉，新鱼进塘；更普通 → 新鱼自动卖掉；一样级别 → 放进"待选"，由你决定。
 *   自动卖：可以设置抽到普通（或优良及以下）的鱼直接卖掉，闪光的不会自动卖。
 */
const { EventEmitter } = require('events');
const crypto = require('crypto');
const FishData = require('../shared/fish-data');

const MAX_TICK_SEC = 15;     // 单次 tick 最多计入的秒数（防止休眠唤醒后一次性暴涨）
const MAX_LOG = 200;
const PENDING_MAX = 10;      // 待选最多留几条
const MAX_DRAW = 100;        // 一次最多抽几次（"全抽了"也不超过这个数）
const AUTO_SELL = { none: -1, common: 0, uncommon: 1 };

/** 多个 AI 会话同时工作时加速：每多一个会话 +50%，最高 ×3 */
function multiplierFor(sessions) {
  if (sessions <= 0) return 0;
  return Math.min(3, 1 + 0.5 * (sessions - 1));
}

class Game extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.rng = Math.random;      // 测试里可以换成可控的随机数
    this.lastTick = Date.now();
    this.status = { active: false, sessions: 0, sources: {} };
  }

  get state() { return this.store.state; }

  intervalSec() { return FishData.COIN_SECONDS; }

  // ───────────── 赚金币 ─────────────
  onMonitorStatus(status) {
    const now = Date.now();
    const dt = Math.min(MAX_TICK_SEC, Math.max(0, (now - this.lastTick) / 1000));
    this.lastTick = now;
    this.status = status;
    const st = this.state;
    if (status.active && dt > 0) {
      const mult = multiplierFor(status.sessions);
      st.progress += dt * mult;
      st.stats.activeSeconds += dt;
      for (const [id, s] of Object.entries(status.sources)) {
        if (s.enabled && s.active > 0) st.stats.bySource[id] = (st.stats.bySource[id] || 0) + dt;
      }
      let gained = 0;
      while (st.progress >= this.intervalSec() && gained < 5) {
        st.progress -= this.intervalSec();
        gained++;
      }
      if (gained) {
        st.coins = (st.coins || 0) + gained;
        st.stats.coinsFromWork = (st.stats.coinsFromWork || 0) + gained;
        this.emit('coin', { gained, coins: st.coins });
        this.emit('fishChanged');
      }
      this.store.save();
    }
    this.emit('progress', this.progressInfo());
  }

  progressInfo() {
    const interval = this.intervalSec();
    return {
      progress: this.state.progress,
      interval,
      ratio: Math.min(1, this.state.progress / interval),
      multiplier: multiplierFor(this.status.sessions),
      monitor: this.status,
      coins: this.state.coins || 0,
    };
  }

  // ───────────── 金币钓鱼 ─────────────
  /**
   * 花金币钓 count 竿（普通鱼饵每满 10 竿保底一条稀有及以上）
   * @param {number} count  竿数；-1 = 全钓了（金币能钓几竿钓几竿）
   * @param {'normal'|'premium'} bait 鱼饵
   */
  draw(count, bait) {
    const st = this.state;
    const premium = bait === 'premium';
    const each = premium ? FishData.PREMIUM_COST : FishData.DRAW_COST;
    count = Math.floor(Number(count) || 0);
    if (count === -1) count = Math.min(MAX_DRAW, Math.floor((st.coins || 0) / each));   // 全钓了
    if (count < 1) return { ok: false, msg: `金币不够，${premium ? '高级鱼饵' : ''}钓一竿要 ${each} 🪙` };
    count = Math.min(MAX_DRAW, count);
    const cost = !premium && count === 10 ? FishData.TEN_COST : count * each;
    if ((st.coins || 0) < cost) return { ok: false, msg: `金币不够：需要 ${cost} 🪙，现在有 ${st.coins || 0} 🪙` };
    st.coins -= cost;
    st.stats.coinsSpent = (st.stats.coinsSpent || 0) + cost;
    st.stats.draws = (st.stats.draws || 0) + count;

    const results = [];
    const minRank = FishData.tierRank(FishData.TEN_MIN_TIER);
    for (let i = 0; i < count; i++) {
      // 十连保底：每组 10 竿的最后一竿，如果这组还没出过稀有及以上，就保底一条（高级鱼饵本来就全是稀有及以上）
      const group = results.slice(i - (i % 10));
      const guard = !premium && i % 10 === 9 && !group.some((r) => FishData.tierRank(r.tier) >= minRank);
      const roll = premium ? FishData.rollFish(this.rng, { sinceEpic: st.stats.sinceEpic }, null, FishData.PREMIUM_PROBS)
        : this.roll(null, guard ? FishData.TEN_MIN_TIER : null);
      results.push(this.place(roll, premium ? 'premium' : 'draw', guard));
    }
    if (premium) st.stats.premiumCasts = (st.stats.premiumCasts || 0) + count;
    this.finish();
    const ev = { kind: count === 1 ? 'single' : 'multi', bait: premium ? 'premium' : 'normal', count, cost, results, autoSold: this.lastAutoSold, coins: st.coins, pendingCount: this.pendingFish().length };
    this.emit('draw', ev);
    this.emit('fishChanged');
    return { ok: true, ...ev };
  }

  /** 免费给一条（开发调试 / 演示数据用） */
  catchFish(reason, forceTier) {
    const r = this.place(this.roll(forceTier), reason || 'debug', false);
    this.finish();
    const ev = { kind: 'single', bait: 'normal', count: 1, cost: 0, results: [r], autoSold: this.lastAutoSold, coins: this.state.coins, pendingCount: this.pendingFish().length };
    this.emit('draw', ev);
    this.emit('fishChanged');
    return { ...r, autoSold: this.lastAutoSold };
  }

  roll(forceTier, minTier) {
    if (forceTier) {
      let roll;
      for (let i = 0; i < 100000; i++) { roll = FishData.rollFish(this.rng, null); if (roll.tier === forceTier) break; }
      return roll;
    }
    return FishData.rollFish(this.rng, { sinceEpic: this.state.stats.sinceEpic }, minTier);
  }

  /** 把抽到的鱼放到该去的地方：鱼塘 / 待选 / 直接卖掉，并记进图鉴、统计和记录 */
  place(roll, reason, guaranteed) {
    const st = this.state;
    const fish = { uid: crypto.randomUUID(), speciesId: roll.speciesId, size: roll.size, shiny: roll.shiny, seed: roll.seed, caughtAt: Date.now(), inPond: false };
    const rank = FishData.tierRank(roll.tier);
    let replaced = null, sold = 0, pending = false, why = '';
    const auto = AUTO_SELL[st.settings.autoSell] ?? -1;
    if (!fish.shiny && rank <= auto) { sold = coinsOf(fish); why = 'auto'; }
    else if (this.pondCount() < st.settings.pondCapacity) fish.inPond = true;
    else {
      const worst = this.pondFish().sort(byValueAsc)[0];
      const g = grade(fish), gw = worst ? grade(worst) : -1;
      if (g > gw) {
        replaced = { uid: worst.uid, speciesId: worst.speciesId, size: worst.size, shiny: worst.shiny, coins: this.sellRecord(worst) };
        fish.inPond = true;
      } else if (g < gw) { sold = coinsOf(fish); why = 'lower'; }
      else { fish.pending = true; pending = true; }
    }
    if (sold) this.addSale(sold);
    else st.fish.push(fish);

    st.stats.totalCatches++;
    st.stats.byTier[roll.tier] = (st.stats.byTier[roll.tier] || 0) + 1;
    st.stats.sinceEpic = rank >= FishData.tierRank('epic') ? 0 : st.stats.sinceEpic + 1;

    const d = st.dex[roll.speciesId] || { count: 0, firstAt: fish.caughtAt, maxSize: 0, shinyCount: 0 };
    const isNew = d.count === 0;
    d.count++;
    d.maxSize = Math.max(d.maxSize, fish.size);
    if (fish.shiny) d.shinyCount++;
    st.dex[roll.speciesId] = d;

    st.log.unshift({ uid: fish.uid, speciesId: fish.speciesId, size: fish.size, shiny: fish.shiny, at: fish.caughtAt, pity: roll.pity, reason, ...(sold ? { sold } : {}), ...(pending ? { pending: true } : {}) });
    if (st.log.length > MAX_LOG) st.log.length = MAX_LOG;
    return { fish, tier: roll.tier, isNew, pity: roll.pity, guaranteed: !!guaranteed, replaced, sold, soldWhy: why, pending };
  }

  /** 一批鱼放完以后：清理待选、存盘 */
  finish() {
    this.lastAutoSold = [...this.prunePending(), ...this.trimPending()];
    this.store.save();
  }

  // ───────────── 卖鱼 / 待选 ─────────────
  pondCount() { return this.state.fish.filter((f) => f.inPond).length; }
  pondFish() { return this.state.fish.filter((f) => f.inPond); }
  pendingFish() { return this.state.fish.filter((f) => f.pending); }

  addSale(n) {
    const st = this.state;
    st.coins = (st.coins || 0) + n;
    st.stats.coinsEarned = (st.stats.coinsEarned || 0) + n;
    st.stats.sold = (st.stats.sold || 0) + 1;
  }

  /** 把一条鱼从存档里拿掉并卖成金币（不补位，调用方自己决定要不要 fillPond） */
  sellRecord(f) {
    const i = this.state.fish.indexOf(f);
    if (i < 0) return 0;
    this.state.fish.splice(i, 1);
    const coins = coinsOf(f);
    this.addSale(coins);
    return coins;
  }

  /** 鱼塘满着、塘里的鱼整体升级以后：待选里已经比塘里最普通的鱼还低级的，自动卖掉 */
  prunePending() {
    if (this.pondCount() < this.state.settings.pondCapacity) return [];
    const floor = Math.min(...this.pondFish().map(grade));
    const out = [];
    for (const f of this.pendingFish()) {
      if (grade(f) < floor) out.push({ uid: f.uid, speciesId: f.speciesId, size: f.size, shiny: f.shiny, coins: this.sellRecord(f) });
    }
    return out;
  }

  /** 待选最多留 PENDING_MAX 条，多出来的从最不值钱的开始自动卖掉 */
  trimPending() {
    const list = this.pendingFish().sort(byValueAsc);
    const out = [];
    while (list.length > PENDING_MAX) {
      const f = list.shift();
      out.push({ uid: f.uid, speciesId: f.speciesId, size: f.size, shiny: f.shiny, coins: this.sellRecord(f) });
    }
    return out;
  }

  /** 卖掉一条（鱼塘 / 鱼篓 / 待选 / 钓上来的卡片都用这个） */
  sell(uid) {
    const f = this.state.fish.find((x) => x.uid === uid);
    if (!f) return { ok: false, msg: '找不到这条鱼' };
    const coins = this.sellRecord(f);
    if (f.inPond) this.fillPond();
    this.store.save();
    this.emit('fishChanged');
    return { ok: true, coins, total: this.state.coins };
  }

  /** 一键卖掉鱼篓和待选里某个稀有度及以下的鱼（不动鱼塘里的、不卖闪光） */
  sellBelow(tierId) {
    const max = FishData.tierRank(tierId);
    const list = this.state.fish.filter((f) => !f.inPond && !f.shiny && FishData.tierRank(FishData.SPECIES_MAP[f.speciesId].tier) <= max);
    let coins = 0;
    for (const f of list) coins += this.sellRecord(f);
    this.store.save();
    this.emit('fishChanged');
    return { ok: true, count: list.length, coins, total: this.state.coins };
  }

  /** 待选的鱼换进鱼塘：塘里被换下来的那条卖掉 */
  swapIn(uid, targetUid) {
    const st = this.state;
    const f = st.fish.find((x) => x.uid === uid);
    if (!f) return { ok: false, msg: '找不到这条鱼' };
    let coins = 0;
    if (this.pondCount() >= st.settings.pondCapacity) {
      const target = st.fish.find((x) => x.uid === targetUid && x.inPond);
      if (!target) return { ok: false, msg: '先选一条要换下来的鱼' };
      coins = this.sellRecord(target);
    }
    f.pending = false;
    f.inPond = true;
    this.store.save();
    this.emit('fishChanged');
    return { ok: true, coins, total: st.coins };
  }

  setInPond(uid, inPond) {
    const f = this.state.fish.find((x) => x.uid === uid);
    if (!f) return { ok: false, msg: '找不到这条鱼' };
    if (inPond && !f.inPond && this.pondCount() >= this.state.settings.pondCapacity) {
      return { ok: false, msg: '鱼塘满啦，先收回几条或在设置里扩容' };
    }
    f.inPond = !!inPond;
    f.pending = false;
    this.store.save();
    this.emit('fishChanged');
    return { ok: true };
  }

  /** 旧接口：放生现在也是卖成金币 */
  release(uid) { return this.sell(uid); }

  /** 鱼塘有空位时，从待选和鱼篓里按稀有度优先补进去 */
  fillPond() {
    const st = this.state;
    let free = st.settings.pondCapacity - this.pondCount();
    if (free <= 0) {
      // 容量被调小：把最普通、最早的鱼收回鱼篓
      const inPond = st.fish.filter((f) => f.inPond).sort(byValueAsc);
      for (let i = 0; i < -free; i++) inPond[i].inPond = false;
      return;
    }
    const rest = st.fish.filter((f) => !f.inPond).sort((a, b) => (b.pending ? 1 : 0) - (a.pending ? 1 : 0) || byValueAsc(b, a));
    for (const f of rest) { if (free-- <= 0) break; f.inPond = true; f.pending = false; }
  }
}

/** 稀有度等级（闪光算半档），用来判断能不能替换 */
function grade(f) {
  const sp = FishData.SPECIES_MAP[f.speciesId];
  return (sp ? FishData.tierRank(sp.tier) : 0) * 10 + (f.shiny ? 5 : 0);
}

function valueOf(f) {
  const sp = FishData.SPECIES_MAP[f.speciesId];
  return (sp ? FishData.tierRank(sp.tier) : 0) * 10 + (f.shiny ? 5 : 0) + f.caughtAt / 1e13;
}
function byValueAsc(a, b) { return valueOf(a) - valueOf(b) || a.size - b.size; }

function coinsOf(f) {
  const sp = FishData.SPECIES_MAP[f.speciesId];
  return sp ? FishData.coinValue(sp, f.size, f.shiny) : 1;
}

module.exports = { Game, multiplierFor, grade, coinsOf, PENDING_MAX, MAX_DRAW };
