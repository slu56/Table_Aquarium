/*
 * AI 活动检测
 *
 * 原理：Claude Code 和 Codex 工作时会持续往本地会话记录文件里追加内容
 *   Claude Code: ~/.claude/projects/<项目>/<会话>.jsonl（子代理在 <会话>/subagents/*.jsonl）
 *   Codex:       ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
 * 只要某个会话文件在最近 activeWindowSec 秒内被写过，就认为这个 AI 会话"正在工作"。
 *
 * 实现：fs.watch 递归监听（Windows 下是系统原生通知，几乎零开销）
 *      + 每 60 秒一次的兜底扫描（防止监听失效或漏事件）。
 * 这里只读取文件的修改时间；会话名字（标题 / 项目目录）由 session-names.js 单独读取。
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const HOME = os.homedir();

function builtinSources() {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
  const codexHome = process.env.CODEX_HOME || path.join(HOME, '.codex');
  return [
    {
      id: 'claude', name: 'Claude Code',
      dir: path.join(claudeHome, 'projects'),
      match: (rel) => rel.endsWith('.jsonl'),
      // 子代理的记录归并到主会话
      sessionKey: (rel) => {
        const parts = rel.split(/[\\/]/);
        const i = parts.indexOf('subagents');
        return i > 0 ? parts.slice(0, i).join('/') : parts.join('/').replace(/\.jsonl$/, '');
      },
      scanDepth: 4,
    },
    {
      id: 'codex', name: 'Codex',
      dir: path.join(codexHome, 'sessions'),
      match: (rel) => rel.endsWith('.jsonl'),
      sessionKey: (rel) => rel.replace(/\\/g, '/'),
      scanDepth: 4,
      // 按日期分目录，兜底扫描只看今天和昨天
      scanFilter: (relDir) => {
        const parts = relDir.split(/[\\/]/).filter(Boolean);
        if (parts.length === 0) return true;
        const recent = [new Date(), new Date(Date.now() - 86400000)].map((d) => [
          String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')]);
        return recent.some((r) => parts.every((p, i) => i >= 3 || p === r[i]));
      },
    },
  ];
}

/** 从会话文件路径猜一个临时的项目名（读到会话标题之前先用它；主目录里开的会话返回 null） */
function guessProject(src, key) {
  const first = key.split('/')[0] || '';
  if (src === 'claude') {
    const home = HOME.replace(/[^a-zA-Z0-9]/g, '-');     // Claude 把目录里的非字母数字都换成 -
    const rest = first.toLowerCase().startsWith(home.toLowerCase()) ? first.slice(home.length) : first.replace(/^[a-zA-Z]--/, '');
    return rest.replace(/^-+/, '') || null;
  }
  if (src === 'codex') return null;
  return first || '自定义';
}

class ActivityMonitor extends EventEmitter {
  constructor(getSettings) {
    super();
    this.getSettings = getSettings;
    this.watchers = new Map();     // sourceId -> { watcher, dir }
    this.activity = new Map();     // `${sourceId}|${sessionKey}` -> mtimeMs
    this.timers = [];
    this.status = { active: false, sessions: 0, sources: {} };
  }

  sources() {
    const st = this.getSettings();
    const list = builtinSources().filter((s) => st.sources[s.id] !== false);
    (st.customDirs || []).forEach((dir, i) => {
      if (!dir || !dir.trim()) return;
      list.push({
        id: 'custom', key: `custom${i}`, name: '自定义', dir: dir.trim(),
        match: () => true,
        sessionKey: (rel) => rel.replace(/\\/g, '/'),
        scanDepth: 3,
      });
    });
    return list;
  }

  start() {
    this.refreshWatchers();
    this.fullScan();
    this.timers.push(setInterval(() => this.tick(), 5000));
    this.timers.push(setInterval(() => this.fullScan(), 60000));
    this.timers.push(setInterval(() => this.refreshWatchers(), 60000));
    this.tick();
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const { watcher } of this.watchers.values()) try { watcher.close(); } catch (_) {}
    this.watchers.clear();
  }

  /** 设置变化（开关来源 / 自定义目录）后调用 */
  reconfigure() {
    for (const { watcher } of this.watchers.values()) try { watcher.close(); } catch (_) {}
    this.watchers.clear();
    this.activity.clear();
    this.refreshWatchers();
    this.fullScan().then(() => this.tick());
  }

  refreshWatchers() {
    const wanted = this.sources();
    const wantedKeys = new Set(wanted.map((s) => s.key || s.id));
    for (const [k, w] of this.watchers) {
      if (!wantedKeys.has(k)) { try { w.watcher.close(); } catch (_) {} this.watchers.delete(k); }
    }
    for (const src of wanted) {
      const key = src.key || src.id;
      if (this.watchers.has(key) || !fs.existsSync(src.dir)) continue;
      try {
        const watcher = fs.watch(src.dir, { recursive: true, persistent: false }, (_evt, filename) => {
          if (!filename) return;
          const rel = filename.toString();
          if (!src.match(rel)) return;
          this.touch(src, rel, path.join(src.dir, rel));
        });
        watcher.on('error', () => { try { watcher.close(); } catch (_) {} this.watchers.delete(key); });
        this.watchers.set(key, { watcher, dir: src.dir });
      } catch (e) {
        console.warn('[monitor] 无法监听', src.dir, e.message);
      }
    }
  }

  async touch(src, rel, full) {
    try {
      const st = await fsp.stat(full);
      if (!st.isFile()) return;
      this.record(src, rel, st.mtimeMs);
    } catch (_) { /* 文件被删除/改名 */ }
  }

  record(src, rel, mtimeMs) {
    const k = `${src.id}|${src.sessionKey(rel)}`;
    const prev = this.activity.get(k) || 0;
    if (mtimeMs > prev) this.activity.set(k, mtimeMs);
    if (Date.now() - mtimeMs < 5000 && !this.status.active) this.tick(); // 刚开始工作，立刻刷新状态
  }

  async fullScan() {
    const cutoff = Date.now() - 3600 * 1000;
    for (const src of this.sources()) {
      if (!fs.existsSync(src.dir)) continue;
      let budget = 4000;
      const walk = async (dir, relDir, depth) => {
        if (depth > src.scanDepth || budget <= 0) return;
        if (src.scanFilter && !src.scanFilter(relDir)) return;
        let entries;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of entries) {
          if (budget-- <= 0) return;
          const rel = relDir ? path.join(relDir, e.name) : e.name;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) await walk(full, rel, depth + 1);
          else if (e.isFile() && src.match(rel)) {
            try {
              const st = await fsp.stat(full);
              if (st.mtimeMs > cutoff) this.record(src, rel, st.mtimeMs);
            } catch (_) {}
          }
        }
      };
      await walk(src.dir, '', 0);
    }
  }

  tick() {
    const st = this.getSettings();
    const windowMs = Math.max(10, st.activeWindowSec || 60) * 1000;
    const now = Date.now();
    const sources = {};
    const dirs = {};
    for (const src of builtinSources()) {
      dirs[src.id] = src.dir;
      sources[src.id] = { name: src.name, active: 0, last: 0, enabled: st.sources[src.id] !== false, found: fs.existsSync(src.dir), list: [] };
    }
    if ((st.customDirs || []).some((d) => d && d.trim())) sources.custom = { name: '自定义', active: 0, last: 0, enabled: true, found: true, list: [] };

    for (const [k, mtime] of this.activity) {
      const id = k.slice(0, k.indexOf('|'));
      if (!sources[id]) continue;
      if (now - mtime > 6 * 3600 * 1000) { this.activity.delete(k); continue; }
      sources[id].last = Math.max(sources[id].last, mtime);
      if (now - mtime <= windowMs) {
        sources[id].active++;
        const key = k.slice(k.indexOf('|') + 1);
        const file = dirs[id] ? path.join(dirs[id], key.endsWith('.jsonl') ? key : key + '.jsonl') : null;
        sources[id].list.push({ session: key.split('/').pop().replace(/\.jsonl$/, ''), label: guessProject(id, key), file });
      }
    }
    const sessions = Object.values(sources).reduce((a, s) => a + (s.enabled ? s.active : 0), 0);
    this.status = { active: sessions > 0, sessions, sources, at: now };
    this.emit('status', this.status);
  }
}

module.exports = { ActivityMonitor };
