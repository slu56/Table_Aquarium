// 桌面鱼塘 - Electron 主进程
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, powerMonitor, Notification, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store } = require('./store');
const { Updater, canReplaceApp, compareVersions } = require('./updater');
const { ActivityMonitor } = require('./monitor');
const { Game } = require('./game');
const ClaudeStatus = require('./claude-status');
const { SessionNames } = require('./session-names');
const FishData = require('../shared/fish-data');
const { THEMES: ALL_THEMES, DEFAULT_ID: DEFAULT_THEME } = require('../renderer/themes.js').PondThemes;
const THEME_LIST = ALL_THEMES.map((t) => ({ id: t.id, name: t.name }));

const argv = process.argv.slice(1);
const flag = (name) => argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const flagValue = (name) => { const f = flag(name); return f && f.includes('=') ? f.slice(f.indexOf('=') + 1) : null; };
const DEV = !!flag('dev');
const DEMO = !!flag('demo');          // 使用独立的临时存档 + 预置一批鱼，方便演示/截图
const SHOT_DIR = flagValue('shot-dir'); // 自动截图到目录后退出（开发自测用）

const GALLERY = flag('gallery');      // 生成全部风格的预览图
if (DEMO) app.setPath('userData', path.join(app.getPath('temp'), 'desktop-fish-pond-demo'));
if (GALLERY) app.setPath('userData', path.join(app.getPath('temp'), 'desktop-fish-pond-gallery'));
const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
// 透明悬浮窗在 Windows 上每帧都要从 GPU 回读画面，实测关闭硬件加速（软件渲染）反而更省 CPU。
// macOS 的透明窗口走系统合成，开着硬件加速更省，所以 Mac 默认开。
// 可在设置里切换"硬件加速"（重启生效），或用 --gpu / --no-gpu 临时指定。
(() => {
  let gpu = IS_MAC;
  try { const v = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'save.json'), 'utf8')).settings.gpu; if (typeof v === 'boolean') gpu = v; } catch (_) {}
  if (flag('gpu')) gpu = true;
  if (flag('no-gpu')) gpu = false;
  if (!gpu) app.disableHardwareAcceleration();
  // 省内存（Windows 上实测）：软件渲染时把合成器放进主进程，少一个 GPU 进程（约 -5 MB）；
  // 鱼塘只在检查更新时联网，网络服务也放进主进程（约 -7 MB）。开了硬件加速就不合并 GPU，免得显卡驱动出问题时把整个程序带崩。
  // --no-merge：不合并进程（对比内存用）。截图 / 生成风格稿这些开发工具也不合并：
  // 合并 GPU 进程后 webContents.capturePage() 会报 UnknownVizError（窗口本身显示正常）
  if (IS_WIN && !flag('no-merge') && !SHOT_DIR && !GALLERY && !flag('sheet')) {
    if (!gpu) app.commandLine.appendSwitch('in-process-gpu');
    app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
  }
})();

const SIZES = { mini: [300, 215], small: [360, 260], medium: [480, 340], large: [640, 450] };
const ROOT = path.join(__dirname, '..', '..');
const ICON = path.join(ROOT, 'assets', 'icon.png');

let pondWin = null;
let panelWin = null;
let tray = null;
let store, monitor, game, agents, names;
let updater = null;
let lastNeeds = new Set();
let hookAgents = [];            // 钩子报告的 Claude 会话状态
let lastActivity = null;        // 会话文件活动（没装钩子的 Claude、Codex 也能看到）
const firstSeen = new Map();    // 仅靠文件活动发现的会话 → 第一次看到的时间
const dismissed = new Map();    // 刚被点掉的会话 → 时间（避免因为文件还"热"又冒出来）
let lastSessionsSig = '';
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showPond());
  app.whenReady().then(init);
}

function init() {
  if (IS_WIN) app.setAppUserModelId('com.desktopfishpond.app');
  if (IS_MAC) {
    // Mac 上是菜单栏小工具：不占 Dock；给一个只有"编辑"的应用菜单，设置页的输入框才能用 ⌘C / ⌘V
    if (app.dock) app.dock.hide();
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  }
  store = new Store(app.getPath('userData'));
  if (DEMO) seedDemo();
  const devTool = !!(flag('sheet') || GALLERY || SHOT_DIR);
  updater = createUpdater();
  // 上次已经下载好新版本、还没装：开着自动更新就直接装上（装完会自动重新打开鱼塘）
  if (!devTool && updater.shouldInstallOnStartup()) {
    installUpdate(true).then((quit) => { if (!quit) startPond(devTool); });
    return;
  }
  startPond(devTool);
}

function startPond(devTool) {
  game = new Game(store);
  monitor = new ActivityMonitor(() => store.state.settings);

  names = new SessionNames();
  names.on('change', () => { relabel(lastActivity); emitSessions(); });
  monitor.on('status', (s) => {
    mergeHookBusy(s);
    relabel(s);
    game.onMonitorStatus(s);
    lastActivity = s;
    emitSessions();
  });
  game.on('progress', (p) => { broadcast('progress', p); updateTray(p); });
  game.on('draw', (ev) => { broadcast('draw', ev); notifyDraw(ev); updateTrayMenu(); });
  game.on('coin', (ev) => { broadcast('coin', ev); updateTrayMenu(); });
  game.on('fishChanged', () => broadcast('state', snapshot()));

  game.fillPond();   // 启动时按当前容量整理一下鱼塘
  if (!DEMO && !GALLERY && !SHOT_DIR) syncAutoLaunch();
  agents = new ClaudeStatus.AgentStatus();
  agents.on('change', (list) => { hookAgents = list; emitSessions(); });
  agents.start();

  if (flag('sheet')) return renderSheet(flagValue('sheet'));
  if (GALLERY) return renderGallery(flagValue('gallery'));
  createPond();
  createTray();
  monitor.start();
  if (!devTool || flagValue('update-feed')) updater.start();
  if (SHOT_DIR) runScreenshots(SHOT_DIR);
}

// ─────────────────── 自动更新 ───────────────────
function createUpdater() {
  const feed = flagValue('update-feed');   // 自测用：把更新地址换成本地的
  const u = new Updater({
    currentVersion: app.getVersion(),
    platform: process.platform,
    dir: path.join(app.getPath('userData'), 'updates'),
    feed,
    fetch: (url, init) => net.fetch(url, init),
    spawn: require('child_process').spawn,
    openPath: (p) => shell.openPath(p),
    // 从源码运行的开发版（比如 npm start）不自动更新；便携版没有安装程序，也不更新
    supported: (app.isPackaged || !!feed) && !process.env.PORTABLE_EXECUTABLE_FILE,
    canInstall: app.isPackaged && canReplaceApp(process.platform, process.execPath),
    enabled: () => store.state.settings.autoUpdate !== false,
    exePath: process.execPath,
    args: process.argv.slice(1),            // 装完用同样的参数重新打开
    pid: process.pid,
    firstCheckMs: feed ? 1500 : undefined,
  });
  u.on('change', (info, statusChanged) => { broadcast('update', info); if (statusChanged) updateTrayMenu(); });
  u.on('ready', () => queueNotice(updateReadyNotice()));
  return u;
}

function updateReadyNotice() {
  const { version, canInstall, manual, enabled } = updater.info;
  const sub = canInstall ? `点这里马上更新（鱼塘会关掉再自动打开，鱼和金币都不会丢）${enabled ? '；不点的话，下次打开鱼塘时自动更新' : ''}`
    : manual ? '点这里打开安装包，把「桌面鱼塘」拖进「应用程序」替换旧版本'
      : '从源码运行的开发版不能自动安装，用 git pull 拿新代码';
  return { text: `🎁 新版本 v${version} 已经下载好了`, sub, color: '#3cc98a', ms: 15000, action: canInstall || manual ? 'installUpdate' : undefined };
}

/** 装下载好的新版本；返回 true 表示安装脚本已经接手、程序正在退出 */
async function installUpdate(auto) {
  const r = await updater.install();
  if (r.ok && r.mode === 'restart') {
    quitting = true;
    app.quit();
    return true;
  }
  if (r.ok && r.mode === 'manual') queueNotice({ text: '📦 已打开新版本的安装包', sub: '把「桌面鱼塘」拖进「应用程序」替换旧版本，再重新打开鱼塘', color: '#3d9cf0', ms: 12000 });
  else if (!r.ok && !auto && r.reason !== 'busy') queueNotice({ text: '没能自动更新', sub: r.error || '', color: '#ff8a8a', ms: 9000, action: 'settings' });
  return false;
}

// 开发用：把全部鱼塘风格渲染成预览图（npm run gallery）
async function renderGallery(outDir) {
  outDir = outDir || path.join(ROOT, 'docs', 'style-drafts');
  const previewDir = path.join(ROOT, 'assets', 'theme-previews');
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(previewDir, { recursive: true });
  const { THEMES } = require('../renderer/themes.js').PondThemes;
  // 固定的一组"样板鱼"，保证每张稿子可比
  const picks = [['kohaku', 48], ['sanke', 42], ['showa', 52], ['golden_koi', 60], ['oranda', 12], ['ryukin', 11], ['clownfish', 9], ['blue_tang', 24],
    ['betta', 6], ['puffer', 16], ['red_carp', 32], ['crucian', 16], ['neon_tetra', 3], ['tiger_barb', 6], ['butterfly_koi', 62], ['manta', 160], ['kun', 1200], ['bug_fish', 6]];
  store.state.fish = picks.map(([id, size], i) => ({ uid: 'g' + i, speciesId: id, size, shiny: i === 5, seed: 1000 + i * 7919, caughtAt: Date.now(), inPond: true }));
  store.state.settings.pondCapacity = 80;
  game = new Game(store);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shots = [];
  await Promise.all(THEMES.map(async (t, i) => {
    // 隐藏窗口截图时覆盖层画布不会被合成，所以放到屏幕外显示
    const w = new BrowserWindow({ x: -5000 - i * 500, y: -5000, width: 480, height: 340, show: false, frame: false, transparent: true, skipTaskbar: true, focusable: false, backgroundColor: '#00000000', useContentSize: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, backgroundThrottling: false } });
    w.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 3) console.log(`[${t.id}]`, e.message, e.sourceId ? `${path.basename(e.sourceId)}:${e.lineNumber}` : ''); });
    await w.loadFile(path.join(ROOT, 'src', 'renderer', 'pond.html'), { query: { theme: t.id, gallery: '1' } });
    w.showInactive();
    await w.webContents.executeJavaScript('window.__ready.then(() => window.__warmup(6))');
    w.webContents.send('debug:agents', [{ id: 'g', project: '桌面鱼塘', state: 'done', message: '', since: Date.now() }]);
    await wait(1500);
    const png = (await w.webContents.capturePage()).toPNG();
    const name = `${String(i + 1).padStart(2, '0')}-${t.id}.png`;
    fs.writeFileSync(path.join(outDir, name), png);
    fs.writeFileSync(path.join(previewDir, `${t.id}.png`), png);
    shots[i] = { name: `${i + 1}. ${t.name}`, tags: t.tags.join(' · '), desc: t.desc, url: 'data:image/png;base64,' + png.toString('base64') };
    w.destroy();
  }));
  // 拼一张总览图
  const c = new BrowserWindow({ width: 400, height: 300, show: false, webPreferences: { contextIsolation: true } });
  await c.loadFile(path.join(ROOT, 'scripts', 'gallery-compose.html'));
  const dataUrl = await c.webContents.executeJavaScript(`window.compose(${JSON.stringify(shots)})`);
  fs.writeFileSync(path.join(outDir, 'overview.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log('gallery ->', outDir);
  quitting = true;
  app.quit();
}

// 开发用：把全部鱼种渲染成一张图（npm run sheet）
async function renderSheet(out) {
  out = out || path.join(ROOT, 'docs', 'species-sheet.png');
  const shiny = !!flag('shiny');
  const w = new BrowserWindow({ width: 8 * 170, height: 6 * 118, show: false, useContentSize: true, webPreferences: { offscreen: false } });
  await w.loadFile(path.join(ROOT, 'scripts', 'sheet.html'), { search: shiny ? 'shiny' : '' });
  await new Promise((r) => setTimeout(r, 1500));
  const img = await w.webContents.capturePage();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, img.toPNG());
  console.log('species sheet ->', out);
  quitting = true;
  app.quit();
}

// ─────────────────── 窗口 ───────────────────

function pondBounds() {
  const st = store.state.settings;
  const [w, h] = SIZES[flagValue('size') || st.pondSize] || SIZES.medium;
  const wa = screen.getPrimaryDisplay().workArea;
  let x = wa.x + wa.width - w - 24;
  let y = wa.y + wa.height - h - 24;
  if (st.position) {
    const p = st.position;
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return p.x + w * 0.3 > a.x && p.x < a.x + a.width - w * 0.3 && p.y > a.y - 10 && p.y < a.y + a.height - 40;
    });
    if (visible) ({ x, y } = p);
  }
  return { x: Math.round(x), y: Math.round(y), width: w, height: h };
}

function createPond() {
  const st = store.state.settings;
  pondWin = new BrowserWindow({
    ...pondBounds(),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: st.alwaysOnTop,
    show: false,
    title: '桌面鱼塘',
    icon: ICON,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  pondWin.setOpacity(st.opacity || 1);
  applyTopmost();
  pondWin.on('show', applyTopmost);
  pondWin.on('blur', applyTopmost);
  screen.on('display-metrics-changed', applyTopmost);
  powerMonitor.on('resume', applyTopmost);
  powerMonitor.on('unlock-screen', applyTopmost);
  if (IS_WIN) setInterval(() => { if (!trayMenuOpen && pondWin && pondWin.isVisible()) applyTopmost(); }, 10000);
  pondWin.loadFile(path.join(ROOT, 'src', 'renderer', 'pond.html'), { query: flagValue('fps') ? { fps: flagValue('fps') } : {} });
  pondWin.once('ready-to-show', () => {
    pondWin.showInactive();
    setTimeout(() => {
      pondReady = true;
      // 老存档升级到金币玩法：提示一下送的金币
      if (store.state.welcomeCoins) {
        queueNotice({ text: '🪙 新玩法：AI 每干活 5 分钟得 1 枚金币，用金币钓鱼', sub: `送你 ${store.state.welcomeCoins} 枚金币（钓 3 竿），点状态条上的 🪙 试试`, color: '#f5a524', ms: 9000 });
        delete store.state.welcomeCoins;
        store.save();
      }
      if (!SHOT_DIR && !GALLERY) startupChecks();
      pumpNotices();
    }, 2500);
  });
  pondWin.on('moved', () => {
    const [x, y] = pondWin.getPosition();
    store.state.settings.position = { x, y };
    store.save();
  });
  pondWin.on('close', (e) => { if (!quitting) { e.preventDefault(); pondWin.hide(); } });
}

function openPanel(tab) {
  if (panelWin && !panelWin.isDestroyed()) {
    if (panelWin.isMinimized()) panelWin.restore();
    panelWin.show();
    panelWin.focus();
    if (tab) panelWin.webContents.send('panel:tab', tab);
    return panelWin;
  }
  panelWin = new BrowserWindow({
    width: 900,
    height: 640,
    minWidth: 720,
    minHeight: 500,
    title: '桌面鱼塘 · 图鉴',
    icon: ICON,
    backgroundColor: '#0d1b24',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  if (!IS_MAC) panelWin.setMenu(null);
  panelWin.loadFile(path.join(ROOT, 'src', 'renderer', 'panel.html'), { query: { tab: tab || 'dex' } });
  panelWin.once('ready-to-show', () => panelWin.show());
  panelWin.on('closed', () => { panelWin = null; });
  return panelWin;
}

function showPond() {
  if (!pondWin) return;
  pondWin.showInactive();
  applyTopmost();
  updateTrayMenu();
}

// 总在最前：
// Electron 在 Windows 上对 'floating' 这类级别会把窗口塞到任务栏正下方，
// 任务栏一旦临时失去置顶（比如别的程序全屏），鱼塘也会跟着掉出置顶层，被 Orca 之类的普通窗口挡住。
// 用 'screen-saver' 级别不走这段逻辑；再在失焦、显示器变化、解锁时和每 10 秒补一次置顶（不抢焦点）。
// macOS 上 'screen-saver' 会盖住菜单栏和通知，用 'floating'（普通窗口之上），并且在所有桌面空间里都显示。
let trayMenuOpen = false;
function applyTopmost() {
  if (!pondWin || pondWin.isDestroyed()) return;
  const on = !!store.state.settings.alwaysOnTop;
  if (on) pondWin.setAlwaysOnTop(true, IS_MAC ? 'floating' : 'screen-saver');
  else pondWin.setAlwaysOnTop(false);
  if (IS_MAC) pondWin.setVisibleOnAllWorkspaces(on, { visibleOnFullScreen: on });
}

function togglePond() {
  if (!pondWin) return;
  if (pondWin.isVisible()) pondWin.hide(); else showPond();
  updateTrayMenu();
}

// ─────────────────── 托盘 ───────────────────

function trayImage() {
  // Mac 菜单栏图标高 22pt，用 18pt（Retina 下自动取 2 倍像素）
  if (fs.existsSync(ICON)) return nativeImage.createFromPath(ICON).resize(IS_MAC ? { width: 18, height: 18, quality: 'best' } : { width: 16, height: 16 });
  return nativeImage.createEmpty();
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('桌面鱼塘');
  tray.on('click', togglePond);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const st = store.state.settings;
  const coins = store.state.coins || 0;
  const upd = updater && updater.info;
  const updItems = upd && upd.status === 'ready' && (upd.canInstall || upd.manual)
    ? [{ label: upd.canInstall ? `🎁 更新到 v${upd.version}（重启一下就好）` : `🎁 安装新版本 v${upd.version}`, click: () => installUpdate(false) }, { type: 'separator' }]
    : [];
  const menu = Menu.buildFromTemplate([
    ...updItems,
    { label: pondWin && pondWin.isVisible() ? '隐藏鱼塘' : '显示鱼塘', click: togglePond },
    { type: 'separator' },
    { label: `🪙 金币 ${coins}`, enabled: false },
    { label: `🎣 钓一竿（${FishData.DRAW_COST} 金币）`, enabled: coins >= FishData.DRAW_COST, click: () => trayDraw(1) },
    { label: `🎣 十连竿（${FishData.TEN_COST} 金币，必出稀有+）`, enabled: coins >= FishData.TEN_COST, click: () => trayDraw(10) },
    { type: 'separator' },
    { label: '图鉴', click: () => openPanel('dex') },
    { label: '我的鱼', click: () => openPanel('mine') },
    { label: '设置', click: () => openPanel('settings') },
    { label: '风格', submenu: THEME_LIST.map((t) => ({ label: t.name, type: 'radio', checked: (st.theme || DEFAULT_THEME) === t.id, click: () => applySettings({ theme: t.id }) })) },
    { type: 'separator' },
    { label: '总在最前', type: 'checkbox', checked: st.alwaysOnTop, click: (mi) => applySettings({ alwaysOnTop: mi.checked }) },
    { label: '开机自启', type: 'checkbox', checked: !!st.autoLaunch, click: (mi) => applySettings({ autoLaunch: mi.checked }) },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
  // 托盘菜单开着的时候不补置顶，免得鱼塘盖住菜单
  menu.on('menu-will-show', () => { trayMenuOpen = true; });
  menu.on('menu-will-close', () => { trayMenuOpen = false; });
  tray.setContextMenu(menu);
}

/** 从托盘钓：先把鱼塘叫出来，让钓到的鱼有地方溅水花 */
function trayDraw(n) {
  showPond();
  setTimeout(() => game.draw(n), 250);
}

// ─────────────────── 开机自启 ───────────────────
function loginItemOpts() {
  return app.isPackaged ? {} : { path: process.execPath, args: [app.getAppPath()] };
}
/** 以系统里的实际设置为准（用户可能在任务管理器的"启动应用"里关掉过） */
function syncAutoLaunch() {
  try { store.state.settings.autoLaunch = !!app.getLoginItemSettings(loginItemOpts()).openAtLogin; } catch (_) {}
}

// ─────────────────── 鱼塘里的提示条 ───────────────────
// 启动时可能有好几条要说（见面礼 / 没检测到 AI / 建议装钩子 / 要不要开机自启），排队一条条显示
const noticeQueue = [];
let noticeBusy = false;
function queueNotice(n) { noticeQueue.push(n); pumpNotices(); }
function pumpNotices() {
  if (noticeBusy || !noticeQueue.length || !pondWin || pondWin.isDestroyed() || !pondReady) return;
  const n = noticeQueue.shift();
  noticeBusy = true;
  pondWin.webContents.send('notice', n);
  setTimeout(() => { noticeBusy = false; pumpNotices(); }, (n.ms || 6000) + 600);
}
let pondReady = false;

/** 启动后看一眼：没找到任何 AI 的会话记录 → 告诉用户；找到了 Claude 但没装钩子 → 建议装一下 */
function startupChecks() {
  const st = store.state.settings;
  const src = (monitor.status && monitor.status.sources) || {};
  const found = ['claude', 'codex'].some((id) => src[id] && src[id].enabled && src[id].found) || (st.customDirs || []).some((d) => d && d.trim());
  if (!found) {
    queueNotice({ text: '🔍 没检测到 Claude Code 或 Codex', sub: '装好并用过一次后会自动识别；用其他 AI 工具的话，可以在设置里添加监控目录。点这里打开设置', color: '#ff9f43', ms: 12000, action: 'settings' });
  } else if (src.claude && src.claude.found && !ClaudeStatus.hookStatus().installed && !store.state.hookHintShown) {
    store.state.hookHintShown = true;
    queueNotice({ text: '🪝 装上 Claude 状态钩子会更准', sub: '鱼头上能显示每个会话在干什么、需要你时提醒，跑长命令也照样攒金币。点这里一键安装', color: '#3d9cf0', ms: 12000, action: 'installHooks' });
  }
  if (app.isPackaged && !store.state.autoLaunchAsked && !st.autoLaunch) {
    store.state.autoLaunchAsked = true;
    queueNotice({ text: '🚀 要开机自动打开鱼塘吗？', sub: '点这里开启；以后在右键菜单、托盘菜单或设置里随时可以改', color: '#4fc8c0', ms: 12000, action: 'autoLaunchOn' });
  }
  updateStartupNotices();
  store.save();
}

/** 刚更新完 → 告诉用户；上次更新没装上 → 说一下原因；有下好还没装的新版本 → 提醒一下 */
function updateStartupNotices() {
  const cur = app.getVersion();
  const last = store.state.lastVersion;
  const result = updater.takeResult();
  if (last && compareVersions(cur, last) > 0) {
    queueNotice({ text: `🎉 已经更新到 v${cur}`, sub: '鱼和金币都还在', color: '#3cc98a', ms: 6000 });
  } else if (result && !result.ok && compareVersions(result.version, cur) > 0) {
    const why = { 1602: '取消了安装', 1618: '另一个安装程序正在运行', 1603: '安装出错' }[result.code] || `错误码 ${result.code}`;
    queueNotice({ text: `更新到 v${result.version} 没装上（${why}）`, sub: '点这里打开设置，可以再点一次"立即更新"', color: '#ff8a8a', ms: 12000, action: 'settings' });
  } else if (updater.info.status === 'ready') {
    queueNotice(updateReadyNotice());
  }
  store.state.lastVersion = cur;
}

function noticeAction(action) {
  if (action === 'settings') openPanel('settings');
  else if (action === 'installUpdate') installUpdate(false);
  else if (action === 'autoLaunchOn') { applySettings({ autoLaunch: true }); queueNotice({ text: '✅ 已开启开机自启', ms: 3000, color: '#3cc98a' }); }
  else if (action === 'installHooks') {
    try { ClaudeStatus.installHooks(path.join(ROOT, 'src', 'hooks', 'fishpond-hook.js')); broadcast('state', snapshot()); queueNotice({ text: '✅ Claude 状态钩子装好了', sub: '新开的 Claude 会话就会生效', ms: 5000, color: '#3cc98a' }); }
    catch (e) { queueNotice({ text: '钩子没装上', sub: e.message, ms: 9000, color: '#ff8a8a', action: 'settings' }); }
  }
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateTray(p) {
  if (!tray) return;
  const left = (p.interval - p.progress) / Math.max(p.multiplier, 1);
  const status = p.monitor.active ? `AI 工作中 ×${p.multiplier}` : 'AI 空闲';
  tray.setToolTip(`桌面鱼塘 · ${status} · 🪙 ${store.state.coins || 0}\n下一枚金币还需 ${fmtDuration(left)} 的 AI 工作\n鱼塘 ${game.pondCount()} 条 / 共 ${store.state.fish.length} 条`);
}

// ─────────────────── 通知 ───────────────────

/** 钓到高稀有度的鱼时，如果鱼塘藏起来了（比如从托盘菜单钓的），弹个系统通知 */
function notifyDraw(ev) {
  const min = store.state.settings.notifyMinTier;
  if (!min || min === 'none' || (pondWin && pondWin.isVisible())) return;
  const best = ev.results.slice().sort((a, b) => FishData.tierRank(b.tier) - FishData.tierRank(a.tier))[0];
  if (!best || FishData.tierRank(best.tier) < FishData.tierRank(min) || !Notification.isSupported()) return;
  const sp = FishData.SPECIES_MAP[best.fish.speciesId];
  const tier = FishData.TIER_MAP[best.tier];
  const n = new Notification({
    title: `🎣 钓到【${tier.name}】${best.fish.shiny ? '✨闪光 ' : ''}${sp.name}！`,
    body: `${best.fish.size} cm${best.isNew ? ' · 图鉴新收录' : ''}${best.pending ? ' · 鱼塘满了，放进待选等你挑' : ''}\n${sp.desc}`,
    icon: ICON,
    silent: false,
  });
  n.on('click', () => showPond());
  n.show();
}

// ─────────────────── 设置 / IPC ───────────────────

function snapshot() {
  const st = store.state;
  return {
    fish: st.fish,
    coins: st.coins || 0,
    dex: st.dex,
    stats: st.stats,
    log: st.log,
    settings: st.settings,
    progress: game.progressInfo(),
    agents: sessionList(),
    hooks: ClaudeStatus.hookStatus(),
    dev: DEV || DEMO,
    userData: app.getPath('userData'),
    version: app.getVersion(),
    update: updater ? updater.info : null,
  };
}

function applySettings(patch) {
  const st = store.state.settings;
  const prev = { ...st, sources: { ...st.sources } };
  Object.assign(st, patch);
  if (patch.sources) st.sources = { ...prev.sources, ...patch.sources };
  delete st.catchMinutes;   // 每枚金币固定 5 分钟 AI 工作，不能改
  if ('autoSell' in patch && !['none', 'common', 'uncommon'].includes(st.autoSell)) st.autoSell = 'none';
  if ('pondCapacity' in patch) st.pondCapacity = Math.min(30, Math.max(3, Math.round(Number(patch.pondCapacity) || 15)));
  if ('opacity' in patch) st.opacity = Math.min(1, Math.max(0.3, Number(patch.opacity) || 1));
  if ('theme' in patch && !THEME_LIST.some((t) => t.id === patch.theme)) st.theme = DEFAULT_THEME;
  if ('fps' in patch) st.fps = [15, 20, 30].includes(Number(patch.fps)) ? Number(patch.fps) : 20;

  if (pondWin) {
    if ('alwaysOnTop' in patch) applyTopmost();
    if ('opacity' in patch) pondWin.setOpacity(st.opacity);
    if ('pondSize' in patch && patch.pondSize !== prev.pondSize) {
      const [w, h] = SIZES[st.pondSize] || SIZES.medium;
      const b = pondWin.getBounds();
      // 以右下角为锚点缩放，避免跑出屏幕
      pondWin.setBounds({ x: b.x + b.width - w, y: b.y + b.height - h, width: w, height: h });
    }
  }
  if ('autoLaunch' in patch) {
    try {
      app.setLoginItemSettings({ openAtLogin: !!st.autoLaunch, ...loginItemOpts() });
    } catch (e) { console.warn('[autoLaunch]', e.message); }
  }
  if ('autoUpdate' in patch) { st.autoUpdate = !!st.autoUpdate; if (updater) updater.refresh(); }
  if ('pondCapacity' in patch) game.fillPond();
  if ('sources' in patch || 'customDirs' in patch) monitor.reconfigure();
  store.save();
  updateTrayMenu();
  broadcast('state', snapshot());
  broadcast('progress', game.progressInfo());
  return st;
}

ipcMain.handle('state:get', () => snapshot());
ipcMain.handle('settings:set', (_e, patch) => applySettings(patch || {}));
ipcMain.handle('fish:setInPond', (_e, uid, v) => game.setInPond(uid, v));
ipcMain.handle('fish:release', (_e, uid) => game.sell(uid));
ipcMain.handle('fish:sell', (_e, uid) => game.sell(uid));
ipcMain.handle('fish:swapIn', (_e, uid, targetUid) => game.swapIn(uid, targetUid));
ipcMain.handle('fish:sellBelow', (_e, tier) => game.sellBelow(tier));
ipcMain.handle('fish:draw', (_e, n) => game.draw(n));
ipcMain.on('notice:action', (_e, action) => noticeAction(action));
ipcMain.handle('dev:catch', (_e, tier) => (DEV || DEMO) ? game.catchFish('debug', tier || null) : null);
ipcMain.on('panel:open', (_e, tab) => openPanel(tab));
ipcMain.on('pond:hide', () => { if (pondWin) pondWin.hide(); updateTrayMenu(); });
ipcMain.on('pond:mouse', (e, ignore) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win && win === pondWin) win.setIgnoreMouseEvents(!!ignore, { forward: true });
});
ipcMain.on('app:quit', () => { quitting = true; app.quit(); });
ipcMain.handle('update:check', () => (updater ? updater.check({ manual: true }) : null));
ipcMain.on('update:install', () => { if (updater) installUpdate(false); });

ipcMain.handle('hooks:install', () => {
  try { const r = ClaudeStatus.installHooks(path.join(ROOT, 'src', 'hooks', 'fishpond-hook.js')); broadcast('state', snapshot()); return { ok: true, status: r }; }
  catch (e) { return { ok: false, msg: e.message }; }
});
ipcMain.handle('hooks:uninstall', () => {
  try { const r = ClaudeStatus.uninstallHooks(); broadcast('state', snapshot()); return { ok: true, status: r }; }
  catch (e) { return { ok: false, msg: e.message }; }
});
ipcMain.on('agent:dismiss', (_e, id) => {
  dismissed.set(id, Date.now());
  if (agents) agents.dismiss(id);
  emitSessions(true);
});

/**
 * 会话记录文件只在每一步结束时才写：Claude 跑长命令、长时间思考的时候，文件一时没动静会被误判成"休息中"。
 * 装了钩子的话，钩子知道这一轮任务还没结束（收到任务、还没做完），把这些会话也算成正在干活。
 */
function mergeHookBusy(s) {
  if (!agents || !s || !s.sources) return;
  for (const b of agents.busySessions()) {
    const src = s.sources[b.src];
    if (!src || !src.enabled) continue;
    if (src.list.some((it) => it.session === b.session)) continue;
    src.list.push({ session: b.session, label: null, file: null, viaHook: true });
    src.active++;
    src.last = Math.max(src.last || 0, Date.now());
  }
  s.sessions = Object.values(s.sources).reduce((a, x) => a + (x.enabled ? x.active : 0), 0);
  s.active = s.sessions > 0;
}

/** 文件活动里的会话换上真正的名字：会话标题 > 项目目录名 > 从文件夹名猜的 */
function relabel(s) {
  if (!s || !names) return;
  for (const [id, src] of Object.entries(s.sources || {})) for (const it of src.list || []) {
    if (!('guess' in it)) it.guess = it.label;
    it.label = names.get(id, it.session, { file: it.file, cwd: agents && agents.cwdOf(id, it.session) }) || it.guess;
    it.dir = names.dirOf(id, it.session);
  }
}

/** 合并"钩子状态"和"文件活动"，得到鱼塘里每条会话鱼的状态 */
function sessionList() {
  const now = Date.now();
  const map = new Map();
  for (const a of hookAgents) {
    const sid = a.id.slice(a.id.indexOf(':') + 1);
    const name = names && names.get(a.src, sid, { cwd: a.cwd });
    map.set(a.id, { ...a, project: name || a.project, dir: (names && names.dirOf(a.src, sid)) || '' });
  }
  if (lastActivity && store.state.settings.showAgents !== false) {
    for (const [srcId, src] of Object.entries(lastActivity.sources || {})) {
      if (!src.enabled) continue;
      for (const it of src.list || []) {
        const id = `${srcId}:${it.session}`;
        if (map.has(id)) continue;
        if (now - (dismissed.get(id) || 0) < 90e3) continue;
        if (!firstSeen.has(id)) firstSeen.set(id, now);
        map.set(id, { id, src: srcId, project: it.label || src.name, dir: it.dir || '', state: 'working', message: '', action: '', since: firstSeen.get(id), fileOnly: true });
      }
    }
  }
  for (const [id, t] of firstSeen) if (now - t > 6 * 3600e3) firstSeen.delete(id);
  return [...map.values()].slice(0, 8);
}

function emitSessions(force) {
  const list = sessionList();
  const sig = JSON.stringify(list.map((a) => [a.id, a.state, a.action, a.message, a.project, a.dir]));
  if (!force && sig === lastSessionsSig) return;
  lastSessionsSig = sig;
  onAgentsChange(list);
}

// Claude 会话状态变化：推给窗口；有会话"需要你"且鱼塘被藏起来时，自动把鱼塘叫出来
function onAgentsChange(list) {
  broadcast('agents', list);
  const needs = new Set(list.filter((a) => a.state === 'needs_you').map((a) => a.id));
  const fresh = [...needs].some((id) => !lastNeeds.has(id));
  lastNeeds = needs;
  if (fresh && store.state.settings.showOnNeed && pondWin && !pondWin.isVisible()) showPond();
  if (tray) {
    const n = list.find((a) => a.state === 'needs_you');
    const d = list.find((a) => a.state === 'done');
    if (n) tray.setToolTip(`桌面鱼塘 · ${n.project} 需要你：${n.message}`);
    else if (d) tray.setToolTip(`桌面鱼塘 · ${d.project} 做完啦`);
  }
}

function broadcast(channel, payload) {
  for (const w of [pondWin, panelWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

app.on('before-quit', () => {
  quitting = true;
  if (updater) updater.stop();
  if (monitor) monitor.stop();
  if (agents) agents.stop();
  if (store) store.flush();
});
app.on('window-all-closed', () => { /* 常驻托盘，不退出 */ });

// ─────────────────── 演示 / 自测 ───────────────────

function seedDemo() {
  const st = store.state;
  if (st.fish.length) return;
  const { Game: G } = require('./game');
  const g = new G(store);
  const tiers = ['common', 'common', 'common', 'common', 'uncommon', 'uncommon', 'uncommon', 'rare', 'rare', 'rare', 'epic', 'epic', 'legendary', 'legendary', 'mythic'];
  for (let i = 0; i < 26; i++) g.catchFish('demo', tiers[i % tiers.length]);
  // 再保证每种鱼至少一条进图鉴的一部分，方便看图鉴效果
  for (const sp of FishData.SPECIES.slice(0, 40)) {
    if (!st.dex[sp.id]) st.dex[sp.id] = { count: 1, firstAt: Date.now(), maxSize: sp.size[0], shinyCount: 0 };
  }
  st.stats.activeSeconds = 3 * 3600 + 1234;
  st.stats.bySource = { claude: 2 * 3600, codex: 3600 + 1234 };
  st.progress = FishData.COIN_SECONDS * 0.62;
  st.coins = 42;
  store.flush();
}

async function runScreenshots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const save = async (win, name) => {
    const t0 = Date.now(); const img = await win.webContents.capturePage(); console.log('[shot]', name, Date.now() - t0, 'ms');
    fs.writeFileSync(path.join(dir, name), img.toPNG());
  };
  await wait(3500);
  await save(pondWin, 'pond.png');
  const now = Date.now();
  pondWin.webContents.send('debug:agents', [
    { id: 'claude:a', src: 'claude', project: '桌面鱼塘', state: 'needs_you', message: '想运行：Run unit tests，等你批准', action: '编辑 pond.js', since: now },
    { id: 'claude:b', src: 'claude', project: 'pku_rabbit', state: 'working', message: '', action: '运行：Build Unity project', since: now },
    { id: 'codex:c', src: 'codex', project: 'Codex', state: 'working', message: '', action: '', since: now },
  ]);
  await wait(2500);
  await save(pondWin, 'pond-needs.png');
  pondWin.webContents.send('debug:agents', [
    { id: 'claude:a', src: 'claude', project: '桌面鱼塘', state: 'done', message: '', action: '做完啦', since: now },
    { id: 'claude:b', src: 'claude', project: 'pku_rabbit', state: 'working', message: '', action: '编辑 BallTracker.cs', since: now },
    { id: 'codex:c', src: 'codex', project: 'Codex', state: 'working', message: '', action: '', since: now },
  ]);
  await wait(400);
  await save(pondWin, 'pond-done.png');
  // 钓鱼：抛竿 → 等到咬钩 → 连点一半 → 点满 → 卡片
  const rodState = () => pondWin.webContents.executeJavaScript('window.__rod && window.__rod()');
  pondWin.webContents.send('debug:fishing');
  await wait(500);
  await save(pondWin, 'fish-1-wait.png');
  for (let i = 0; i < 60; i++) { const r = await rodState(); if (r && r.phase === 'bite') break; await wait(100); }
  await save(pondWin, 'fish-2-bite.png');
  let r = await rodState();
  const need = (r && r.need) || 6;
  for (let i = 0; i < Math.ceil(need / 2); i++) { pondWin.webContents.send('debug:fishclick'); await wait(90); }
  await save(pondWin, 'fish-3-fight.png');
  for (let i = 0; i < 40; i++) { r = await rodState(); if (!r || r.phase !== 'fight') break; pondWin.webContents.send('debug:fishclick'); await wait(90); }
  await wait(1300);
  await save(pondWin, 'fish-4-card.png');
  pondWin.webContents.send('debug:menu');
  await wait(400);
  await save(pondWin, 'menu.png');
  // 待选：钓一条和塘里最普通的鱼同级的鱼 → 进待选 → 打开挑鱼卡片、选一条要换下来的
  const worst = store.state.fish.filter((f) => f.inPond).sort((a, b) => require('./game').grade(a) - require('./game').grade(b))[0];
  if (worst) for (let i = 0; i < 10; i++) { if (game.catchFish('debug', FishData.SPECIES_MAP[worst.speciesId].tier).pending) break; }
  await wait(900);
  await save(pondWin, 'pending-catch.png');
  pondWin.webContents.send('debug:pending', false);
  await wait(700);
  await save(pondWin, 'pending-card.png');
  pondWin.webContents.send('debug:pending', true);
  await wait(500);
  await save(pondWin, 'pending-select.png');
  pondWin.webContents.send('debug:pending', null);
  // 抽鱼：打开抽鱼卡片 → 十连
  pondWin.webContents.send('debug:draw', 'open');
  await wait(600);
  await save(pondWin, 'draw-card.png');
  pondWin.webContents.send('debug:draw', 10);
  await wait(2200);
  await save(pondWin, 'draw-ten.png');
  pondWin.webContents.send('debug:draw', 'close');
  pondWin.webContents.send('debug:agents', []);
  if (flag('pond-only')) { quitting = true; return app.quit(); }
  game.catchFish('debug', 'legendary');
  await wait(1200);
  await save(pondWin, 'pond-catch.png');
  pondWin.webContents.send('debug:hover');
  await wait(400);
  for (const tab of ['dex', 'mine', 'style', 'stats', 'settings']) {
    const w = openPanel(tab);
    await wait(tab === 'dex' ? 2500 : 900);
    await save(w, `panel-${tab}.png`);
  }
  const w = openPanel('dex');
  w.webContents.send('debug:detail', 'kun');
  await wait(900);
  await save(w, 'panel-detail.png');
  quitting = true;
  app.quit();
}
