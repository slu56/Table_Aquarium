// 存档：JSON 文件，原子写入（先写临时文件再改名），防抖保存
const fs = require('fs');
const path = require('path');
const { DEFAULT_ID, resolveId } = require('../renderer/themes.js').PondThemes;

// 版本 2：金币玩法（AI 干活攒金币 → 花金币抽鱼）
const SAVE_VERSION = 2;
const START_COINS = 6;      // 新存档送 2 抽
const WELCOME_COINS = 9;    // 老存档升级到金币玩法，一次性送 3 抽

const DEFAULT_SETTINGS = {
  activeWindowSec: 60,      // 会话文件在多少秒内有写入，算作"正在工作"
  autoSell: 'none',         // 抽到的鱼自动卖掉：none 不卖 / common 普通 / uncommon 优良及以下（闪光不卖）
  alwaysOnTop: true,
  theme: DEFAULT_ID,        // 鱼塘风格，见 src/renderer/themes.js
  pondSize: 'medium',       // small / medium / large
  pondCapacity: 15,         // 鱼塘里同时游动的鱼数量上限；满了以后的规则见 game.js（自动卖 / 待选）
  opacity: 1,
  fps: 20,                  // 动画帧率：15 省电 / 20 标准 / 30 流畅
  gpu: process.platform === 'darwin',   // 硬件加速（重启生效）：Windows 透明窗口下软件渲染更省电，Mac 开着更省
  autoLaunch: false,
  autoUpdate: true,         // 自动更新：有新版本时在后台下载好，点一下就更新；不点的话下次打开鱼塘时自动装上
  notifyMinTier: 'epic',    // 达到该稀有度时弹系统通知；'none' 关闭
  sources: { claude: true, codex: true },
  customDirs: [],           // 额外监控目录（其他 AI 工具的会话/日志目录）
  showOnNeed: true,         // Claude 需要你时，如果鱼塘被隐藏就自动弹出来
  showAgents: true,         // 在鱼塘里显示 Claude 会话状态浮漂
  position: null,           // { x, y }
};

function defaultState() {
  return {
    version: SAVE_VERSION,
    createdAt: Date.now(),
    progress: 0,            // 距离下一枚金币已累计的"有效秒数"
    coins: START_COINS,     // 金币：AI 干活攒、卖鱼换，用来抽鱼
    fish: [],               // 个体：{ uid, speciesId, size, shiny, seed, caughtAt, inPond, pending? }（pending = 待选）
    dex: {},                // 图鉴：{ [speciesId]: { count, firstAt, maxSize, shinyCount } }
    log: [],                // 最近的钓鱼记录
    stats: {
      totalCatches: 0,
      activeSeconds: 0,     // AI 工作总时长
      bySource: {},         // { claude: 秒, codex: 秒 }
      byTier: {},
      sinceEpic: 0,         // 保底计数
      released: 0,          // 旧版"放生"的条数
      sold: 0,              // 卖掉的条数
      coinsEarned: 0,       // 卖鱼累计换到的金币
      coinsFromWork: 0,     // AI 干活攒到的金币
      coinsSpent: 0,        // 抽鱼花掉的金币
      draws: 0,             // 抽了几次
    },
    settings: { ...DEFAULT_SETTINGS },
  };
}

function migrate(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const s = { ...base, ...raw };
  s.stats = { ...base.stats, ...(raw.stats || {}) };
  s.settings = { ...DEFAULT_SETTINGS, ...(raw.settings || {}) };
  s.settings.sources = { ...DEFAULT_SETTINGS.sources, ...((raw.settings || {}).sources || {}) };
  s.settings.theme = resolveId(s.settings.theme);   // 已下线的旧风格换成最接近的新风格
  if (!Array.isArray(s.fish)) s.fish = [];
  s.coins = Number.isFinite(raw.coins) ? raw.coins : 0;
  if ((raw.version || 1) < 2) { s.coins += WELCOME_COINS; s.welcomeCoins = WELCOME_COINS; }   // 金币玩法见面礼
  delete s.settings.catchMinutes;                                                          // 每枚金币固定 5 分钟，不再可调
  if (!['none', 'common', 'uncommon'].includes(s.settings.autoSell)) s.settings.autoSell = 'none';
  if (!Array.isArray(s.log)) s.log = [];
  if (!s.dex || typeof s.dex !== 'object') s.dex = {};
  s.version = SAVE_VERSION;
  return s;
}

class Store {
  constructor(dir) {
    this.file = path.join(dir, 'save.json');
    this.timer = null;
    fs.mkdirSync(dir, { recursive: true });
    this.state = this.load();
  }

  load() {
    for (const f of [this.file, this.file + '.bak']) {
      try {
        if (fs.existsSync(f)) return migrate(JSON.parse(fs.readFileSync(f, 'utf8')));
      } catch (e) {
        console.error('[store] 读取存档失败', f, e.message);
      }
    }
    return defaultState();
  }

  save(immediate = false) {
    if (immediate) return this.flush();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 1500);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state));
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[store] 保存失败', e.message);
    }
  }
}

module.exports = { Store, DEFAULT_SETTINGS };
