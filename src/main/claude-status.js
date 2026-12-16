/*
 * Claude Code 会话状态（做完了 / 需要你 / 干活中）
 *
 * 1) installHooks(): 把 fishpond-hook.js 复制到 ~/.desktop-fish-pond/，
 *    并在 ~/.claude/settings.json 里追加 async 钩子（不阻塞 Claude，不动已有的其他钩子，改之前先备份）。
 * 2) AgentStatus: 监听 ~/.desktop-fish-pond/events.jsonl，把事件整理成每个会话的当前状态。
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const { dirName } = require('./session-names');

const HOOK_DIR = (process.env.FISHPOND_HOME || path.join(os.homedir(), '.desktop-fish-pond'));
const HOOK_SCRIPT = path.join(HOOK_DIR, 'fishpond-hook.js');
const EVENTS_FILE = path.join(HOOK_DIR, 'events.jsonl');
const MARK = 'fishpond-hook.js';

// 需要订阅的钩子事件；值为 matcher（null 表示该事件不需要 matcher）
const HOOK_EVENTS = {
  UserPromptSubmit: null,
  PreToolUse: '*',
  PostToolUse: '*',
  PermissionRequest: '*',
  Elicitation: '*',
  Notification: null,
  Stop: null,
  StopFailure: null,
  SessionEnd: null,
};

function settingsPath() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
}

function findNode() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const p = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  if (process.platform === 'win32') return null;
  // macOS 上从访达 / 启动台打开的程序拿不到终端里的 PATH（Homebrew、nvm 装的 node 都找不到）：
  // 先问一下登录 shell，再挨个看常见的安装位置
  try {
    const sh = process.env.SHELL || '/bin/zsh';
    const out = execFileSync(sh, ['-ilc', 'command -v node'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    const p = out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('/')).pop();
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  const home = os.homedir();
  const cands = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node', path.join(home, '.volta', 'bin', 'node'), path.join(home, '.local', 'bin', 'node')];
  try {
    const dir = path.join(home, '.nvm', 'versions', 'node');
    const ver = (v) => v.replace(/^v/, '').split('.').map(Number);
    const list = fs.readdirSync(dir).sort((a, b) => { const x = ver(a), y = ver(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; });
    for (const v of list) cands.push(path.join(dir, v, 'bin', 'node'));
  } catch (_) {}
  return cands.find((c) => fs.existsSync(c)) || null;
}

const isOurs = (h) => h && ((h.command || '').includes(MARK) || (Array.isArray(h.args) && h.args.some((a) => String(a).includes(MARK))));

function readSettings() {
  const file = settingsPath();
  if (!fs.existsSync(file)) return { file, json: {} };
  const raw = fs.readFileSync(file, 'utf8');
  return { file, json: raw.trim() ? JSON.parse(raw) : {} };   // 解析失败直接抛错，绝不覆盖用户的配置
}

function writeSettings(file, json) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.fishpond-backup');
  const tmp = file + '.fishpond-tmp';
  fs.writeFileSync(tmp, JSON.stringify(json, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function stripOurs(hooks) {
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev]
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (!hooks[ev].length) delete hooks[ev];
  }
}

function hookStatus() {
  const res = { installed: false, partial: false, events: [], settingsFile: settingsPath(), script: HOOK_SCRIPT, error: null };
  try {
    const { json } = readSettings();
    const hooks = json.hooks || {};
    res.events = Object.keys(HOOK_EVENTS).filter((ev) => (hooks[ev] || []).some((g) => (g.hooks || []).some(isOurs)));
    res.installed = res.events.length === Object.keys(HOOK_EVENTS).length && fs.existsSync(HOOK_SCRIPT);
    res.partial = !res.installed && res.events.length > 0;
  } catch (e) {
    res.error = `读取 ${settingsPath()} 失败：${e.message}`;
  }
  return res;
}

function installHooks(bundledScript) {
  const node = findNode();
  if (!node) throw new Error('没有找到 node（钩子脚本需要 Node.js），请先安装 Node.js 并确保 node 在 PATH 里');
  fs.mkdirSync(HOOK_DIR, { recursive: true });
  fs.writeFileSync(HOOK_SCRIPT, fs.readFileSync(bundledScript));
  const { file, json } = readSettings();
  json.hooks = json.hooks || {};
  stripOurs(json.hooks);
  for (const [ev, matcher] of Object.entries(HOOK_EVENTS)) {
    const group = { hooks: [{ type: 'command', command: node, args: [HOOK_SCRIPT, 'claude'], timeout: 10, async: true }] };
    if (matcher) group.matcher = matcher;
    (json.hooks[ev] = json.hooks[ev] || []).push(group);
  }
  writeSettings(file, json);
  return hookStatus();
}

function uninstallHooks() {
  const { file, json } = readSettings();
  if (json.hooks) {
    stripOurs(json.hooks);
    if (!Object.keys(json.hooks).length) delete json.hooks;
    writeSettings(file, json);
  }
  return hookStatus();
}

// ───────────────────────── 状态跟踪 ─────────────────────────

/** 工具名 + 细节 → 一句人话 */
function describe(tool, detail) {
  const d = detail ? String(detail) : '';
  switch (tool) {
    case 'Bash': case 'PowerShell': return d ? `运行：${d}` : '运行命令';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return d ? `编辑 ${d}` : '改代码';
    case 'Write': return d ? `写入 ${d}` : '写文件';
    case 'Read': return d ? `阅读 ${d}` : '读文件';
    case 'Grep': return d ? `搜索 "${d}"` : '搜索代码';
    case 'Glob': return d ? `查找 ${d}` : '查找文件';
    case 'WebFetch': return d ? `浏览 ${d}` : '浏览网页';
    case 'WebSearch': return d ? `搜索网页：${d}` : '搜索网页';
    case 'Task': case 'Agent': return d ? `派出帮手：${d}` : '派出帮手';
    case 'TodoWrite': return d ? `计划：${d}` : '整理计划';
    case 'Skill': return d ? `使用技能 ${d}` : '使用技能';
    default: return tool ? `使用 ${String(tool).replace(/^mcp__/, '').replace(/__/g, '·')}` : '干活中';
  }
}

const PRIORITY = { needs_you: 0, error: 1, done: 2, waiting: 3, working: 4 };
const EXPIRE_MS = { working: 15 * 60e3, done: 30 * 60e3, waiting: 30 * 60e3, error: 30 * 60e3, needs_you: 60 * 60e3 };
// 判断"正在干活"：Claude 在一轮任务中间（收到任务后、做完之前）就算干活，哪怕会话记录一时没写入
// （跑长命令、长时间思考时，Claude Code 要等这一步结束才写记录）。会话异常退出没发结束事件时，靠下面的时限兜底。
const BUSY_IDLE_MS = 10 * 60e3;       // 没在跑工具：最后一个事件之后 10 分钟内算干活
const BUSY_TOOL_MS = 2 * 3600e3;      // 正在跑工具（有 PreToolUse 还没等到 PostToolUse）：2 小时内都算

class AgentStatus extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.known = new Map();      // 见过的会话 → 项目名（会话结束后也保留，用于给活跃会话起名字）
    this.offset = 0;
    this.lastT = 0;
    this.timers = [];
    this.watcher = null;
  }

  start() {
    fs.mkdirSync(HOOK_DIR, { recursive: true });
    // 启动时恢复最近 30 分钟内的状态
    try {
      const st = fs.statSync(EVENTS_FILE);
      const from = Math.max(0, st.size - 128 * 1024);
      const buf = Buffer.alloc(st.size - from);
      const fd = fs.openSync(EVENTS_FILE, 'r');
      fs.readSync(fd, buf, 0, buf.length, from);
      fs.closeSync(fd);
      const cutoff = Date.now() - 30 * 60e3;
      for (const line of buf.toString('utf8').split('\n')) this.applyLine(line, cutoff);
      this.offset = st.size;
    } catch (_) {}
    try {
      this.watcher = fs.watch(HOOK_DIR, { persistent: false }, (_e, name) => { if (!name || String(name) === 'events.jsonl') this.readNew(); });
      this.watcher.on('error', () => {});
    } catch (_) {}
    this.timers.push(setInterval(() => this.readNew(), 2000));
    this.timers.push(setInterval(() => this.expire(), 30e3));
    this.expire(true);
  }

  stop() {
    this.timers.forEach(clearInterval);
    if (this.watcher) try { this.watcher.close(); } catch (_) {}
  }

  /** 读取新追加的事件；多次调用会排队串行执行，返回的 Promise 在本次读取完成后 resolve */
  readNew() {
    this.chain = (this.chain || Promise.resolve()).then(() => this.readOnce()).catch(() => {});
    return this.chain;
  }

  async readOnce() {
    const st = await fsp.stat(EVENTS_FILE).catch(() => null);
    if (!st) return;
    if (st.size < this.offset) this.offset = 0;   // 文件被截断重写
    if (st.size <= this.offset) return;
    const fh = await fsp.open(EVENTS_FILE, 'r');
    const buf = Buffer.alloc(st.size - this.offset);
    try { await fh.read(buf, 0, buf.length, this.offset); } finally { await fh.close(); }
    const text = buf.toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end < 0) return;
    this.offset += Buffer.byteLength(text.slice(0, end + 1));
    let changed = false;
    for (const line of text.slice(0, end).split('\n')) changed = this.applyLine(line) || changed;
    if (changed) this.emitChange();
  }

  applyLine(line, cutoff) {
    if (!line || !line.trim()) return false;
    let ev;
    try { ev = JSON.parse(line); } catch (_) { return false; }
    if (!ev.session || !ev.t) return false;
    if (cutoff && ev.t < cutoff) return false;
    if (ev.t < this.lastT - 5000) return false;    // 截断重读时跳过旧事件
    this.lastT = Math.max(this.lastT, ev.t);
    return this.apply(ev);
  }

  apply(ev) {
    const id = `${ev.src}:${ev.session}`;
    if (ev.event === 'SessionEnd') return this.sessions.delete(id);
    const s = this.sessions.get(id) || { id, src: ev.src, state: null, since: ev.t };
    if (ev.cwd) { s.cwd = ev.cwd; s.project = dirName(ev.cwd); }
    if (s.cwd) this.known.set(id, { project: s.project, cwd: s.cwd });
    let state = s.state, message = s.message;
    switch (ev.event) {
      case 'UserPromptSubmit':
        state = 'working'; message = ''; s.action = '接到新任务'; s.toolRunning = false; break;
      case 'PreToolUse':
        state = 'working'; message = ''; s.action = describe(ev.tool, ev.detail); s.toolRunning = true; break;
      case 'PostToolUse': case 'SubagentStart':
        state = 'working'; message = ''; s.toolRunning = false; break;
      case 'PermissionRequest':
        state = 'needs_you'; message = ev.tool ? `想${describe(ev.tool, ev.detail)}` : '等你批准权限'; break;
      case 'Elicitation':
        state = 'needs_you'; message = `${ev.server || 'MCP'} 需要你填写信息`; break;
      case 'Notification': {
        const m = ev.message || '';
        if (ev.ntype === 'permission_prompt' || /permission/i.test(m)) { state = 'needs_you'; message = m || '等你批准权限'; }
        else if (ev.ntype === 'idle_prompt' || /waiting for your input/i.test(m)) { if (state !== 'done') { state = 'waiting'; message = '等你回复'; } }
        else if (ev.ntype === 'elicitation_dialog') { state = 'needs_you'; message = m || '需要你填写信息'; }
        break;
      }
      case 'Stop': state = 'done'; message = ''; s.action = '做完啦'; s.toolRunning = false; break;
      case 'StopFailure': state = 'error'; message = '出错停下了'; s.toolRunning = false; break;
      default: return false;
    }
    if (state !== s.state) { s.since = ev.t; s.ack = false; }
    s.state = state; s.message = message; s.updatedAt = ev.t;
    this.sessions.set(id, s);
    return true;
  }

  expire(force) {
    const now = Date.now();
    let changed = false;
    for (const [id, s] of this.sessions) {
      const ref = s.state === 'working' ? s.updatedAt : s.since;
      const limit = s.state === 'working' && s.toolRunning ? BUSY_TOOL_MS : (EXPIRE_MS[s.state] || 30 * 60e3);
      if (!s.state || now - ref > limit) { this.sessions.delete(id); changed = true; }
    }
    if (changed || force) this.emitChange();
  }

  /** 按钩子判断现在正在干活的会话（一轮任务进行中），返回 [{ id, src, session, cwd }] */
  busySessions(now = Date.now()) {
    const out = [];
    for (const s of this.sessions.values()) {
      if (s.state !== 'working') continue;
      if (now - s.updatedAt > (s.toolRunning ? BUSY_TOOL_MS : BUSY_IDLE_MS)) continue;
      out.push({ id: s.id, src: s.src, session: s.id.slice(s.id.indexOf(':') + 1), cwd: s.cwd || '' });
    }
    return out;
  }

  /** 某个 Claude 会话当前的工作目录（来自钩子） */
  cwdOf(src, sessionId) {
    const s = this.sessions.get(`${src}:${sessionId}`) || this.known.get(`${src}:${sessionId}`);
    return s && s.cwd;
  }

  dismiss(id) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (s.state === 'working' || s.state === 'needs_you') s.ack = true;
    else this.sessions.delete(id);
    this.emitChange();
  }

  list() {
    return [...this.sessions.values()]
      .filter((s) => s.state && !s.ack)
      .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.since - a.since)
      .slice(0, 6)
      .map(({ id, src, project, cwd, state, message, since, action, updatedAt }) => ({ id, src, project: project || 'Claude', cwd: cwd || '', state, message, since, action: action || '', updatedAt }));
  }

  emitChange() {
    clearTimeout(this.emitTimer);
    this.emitTimer = setTimeout(() => this.emit('change', this.list()), 80);
  }
}

module.exports = { AgentStatus, installHooks, uninstallHooks, hookStatus, describe, EVENTS_FILE, HOOK_DIR, HOOK_EVENTS };
