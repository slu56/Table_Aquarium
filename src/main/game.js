// 游戏逻辑：根据 AI 活动累计"摸鱼进度"，攒满就钓一条鱼
const { EventEmitter } = require('events');
const crypto = require('crypto');
const FishData = require('../shared/fish-data');

const MAX_TICK_SEC = 15;     // 单次 tick 最多计入的秒数（防止休眠唤醒后一次性暴涨）
const MAX_LOG = 200;

/** 多个 AI 会话同时工作时加速：每多一个会话 +50%，最高 ×3 */
function multiplierFor(sessions) {
  if (sessions <= 0) return 0;
  return Math.min(3, 1 + 0.5 * (sessions - 1));
}

class Game extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.lastTick = Date.now();
    this.status = { active: false, sessions: 0, sources: {} };
  }

  get state() { return this.store.state; }

  intervalSec() {
    return Math.max(10, Number(this.state.settings.catchMinutes || 5) * 60);
  }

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
      let guard = 0;
      while (st.progress >= this.intervalSec() && guard++ < 5) {
        st.progress -= this.intervalSec();
        this.catchFish('ai');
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
    };
  }

  pondCount() { return this.state.fish.filter((f) => f.inPond).length; }

  catchFish(reason, forceTier) {
    const st = this.state;
    let roll;
    if (forceTier) {
      // 调试用：抽到指定档位为止
      for (let i = 0; i < 100000; i++) { roll = FishData.rollFish(Math.random, null); if (roll.tier === forceTier) break; }
    } else {
      roll = FishData.rollFish(Math.random, { sinceEpic: st.stats.sinceEpic });
    }
    const fish = {
      uid: crypto.randomUUID(),
      speciesId: roll.speciesId,
      size: roll.size,
      shiny: roll.shiny,
      seed: roll.seed,
      caughtAt: Date.now(),
      inPond: false,
    };
    // 鱼塘没满就直接放进去；满了的话，如果新鱼比塘里最"垃圾"的鱼更高级，就把那条换到鱼篓里
    let replaced = null;
    if (this.pondCount() < st.settings.pondCapacity) fish.inPond = true;
    else {
      const worst = st.fish.filter((f) => f.inPond).sort(byValueAsc)[0];
      if (worst && grade(fish) > grade(worst)) {
        worst.inPond = false;
        fish.inPond = true;
        replaced = { uid: worst.uid, speciesId: worst.speciesId, size: worst.size, shiny: worst.shiny };
      }
    }
    st.fish.push(fish);

    const rank = FishData.tierRank(roll.tier);
    st.stats.totalCatches++;
    st.stats.byTier[roll.tier] = (st.stats.byTier[roll.tier] || 0) + 1;
    st.stats.sinceEpic = rank >= FishData.tierRank('epic') ? 0 : st.stats.sinceEpic + 1;

    const d = st.dex[roll.speciesId] || { count: 0, firstAt: fish.caughtAt, maxSize: 0, shinyCount: 0 };
    const isNew = d.count === 0;
    d.count++;
    d.maxSize = Math.max(d.maxSize, fish.size);
    if (fish.shiny) d.shinyCount++;
    st.dex[roll.speciesId] = d;

    st.log.unshift({ uid: fish.uid, speciesId: fish.speciesId, size: fish.size, shiny: fish.shiny, at: fish.caughtAt, pity: roll.pity, reason });
    if (st.log.length > MAX_LOG) st.log.length = MAX_LOG;

    this.store.save();
    const event = { fish, tier: roll.tier, isNew, pity: roll.pity, reason, replaced };
    this.emit('catch', event);
    return event;
  }

  setInPond(uid, inPond) {
    const f = this.state.fish.find((x) => x.uid === uid);
    if (!f) return { ok: false, msg: '找不到这条鱼' };
    if (inPond && !f.inPond && this.pondCount() >= this.state.settings.pondCapacity) {
      return { ok: false, msg: '鱼塘满啦，先收回几条或在设置里扩容' };
    }
    f.inPond = !!inPond;
    this.store.save();
    this.emit('fishChanged');
    return { ok: true };
  }

  release(uid) {
    const i = this.state.fish.findIndex((x) => x.uid === uid);
    if (i < 0) return { ok: false, msg: '找不到这条鱼' };
    this.state.fish.splice(i, 1);
    this.state.stats.released++;
    this.fillPond();
    this.store.save();
    this.emit('fishChanged');
    return { ok: true };
  }

  /** 鱼塘有空位时，从鱼篓里按稀有度优先补进去 */
  fillPond() {
    const st = this.state;
    let free = st.settings.pondCapacity - this.pondCount();
    if (free <= 0) {
      // 容量被调小：把最普通、最早的鱼收回鱼篓
      const inPond = st.fish.filter((f) => f.inPond).sort(byValueAsc);
      for (let i = 0; i < -free; i++) inPond[i].inPond = false;
      return;
    }
    const rest = st.fish.filter((f) => !f.inPond).sort(byValueAsc).reverse();
    for (const f of rest) { if (free-- <= 0) break; f.inPond = true; }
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
function byValueAsc(a, b) { return valueOf(a) - valueOf(b); }

module.exports = { Game, multiplierFor, grade };
