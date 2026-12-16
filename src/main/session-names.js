/*
 * 会话在鱼塘里显示的名字
 *
 * 优先级：
 *   1. 会话标题
 *      Claude Code：用 /rename 起的名字（custom-title），没有就用 Claude 自动起的标题（ai-title）
 *      Codex：~/.codex/session_index.jsonl 里的 thread_name
 *   2. 项目目录名：会话启动时所在目录的最后一级（主目录、盘符根目录这种不算项目）
 *   3. 都没有就返回 null，由调用方显示 "Claude" / "Codex"
 *
 * 只从会话记录里取"标题"和"工作目录"这两个字段，不解析对话内容：
 * 标题行是整行以 {"type":"ai-title" 这类前缀开头的短行，工作目录用 "cwd":"..." 字段匹配
 * （对话正文里的引号都被转义成 \"，不会误匹配）。
 * Claude 会在记录末尾反复写入标题行，所以只读文件尾部；工作目录读文件开头（启动目录）。
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const REFRESH_MS = 60e3;            // 标题可能会变（Claude 会更新 ai-title），每个会话最多每分钟重读一次
const TAIL_STEPS = [256 * 1024, 2 * 1024 * 1024];
const HEAD_BYTES = 256 * 1024;

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();

/** 工作目录 → 项目目录名；主目录、根目录、临时目录返回 null */
function dirName(cwd) {
  if (!cwd || typeof cwd !== 'string') return null;
  const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop();   // 两种分隔符都认（Mac 上也可能看到 Windows 路径，反之亦然）
  if (!base || /^[a-zA-Z]:$/.test(base)) return null;
  const n = norm(cwd);
  if (n === norm(os.homedir()) || n === norm(os.tmpdir())) return null;
  return base;
}

async function readRange(file, start, length) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally { await fh.close(); }
}

/** 从一段 JSONL 文本里找最后出现的标题行 */
function titlesIn(text) {
  let custom = null, ai = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('{"type":"custom-title"')) { try { custom = JSON.parse(line).customTitle || custom; } catch (_) {} }
    else if (line.startsWith('{"type":"ai-title"')) { try { ai = JSON.parse(line).aiTitle || ai; } catch (_) {} }
  }
  return { custom, ai };
}

function cwdsIn(text) {
  const out = [];
  const re = /"cwd":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text))) { try { out.push(JSON.parse(`"${m[1]}"`)); } catch (_) {} }
  return out;
}

/** Claude Code 会话：标题 + 启动目录 */
async function readClaude(file) {
  const st = await fsp.stat(file);
  let custom = null, ai = null, lastCwd = null;
  for (const n of TAIL_STEPS) {
    const len = Math.min(n, st.size);
    const text = await readRange(file, st.size - len, len);
    const t = titlesIn(text);
    custom = custom || t.custom; ai = ai || t.ai;
    if (!lastCwd) lastCwd = cwdsIn(text).pop() || null;
    if (custom || ai || len >= st.size) break;
  }
  const head = await readRange(file, 0, Math.min(HEAD_BYTES, st.size));
  const h = titlesIn(head);
  custom = custom || h.custom;
  const dirs = [cwdsIn(head)[0], lastCwd].map(dirName).filter(Boolean);
  return { title: custom || ai || null, dir: dirs[0] || null };
}

let codexIndex = { mtime: 0, map: new Map() };
async function codexThreadNames() {
  const file = path.join(codexHome(), 'session_index.jsonl');
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return new Map();
  if (st.mtimeMs !== codexIndex.mtime) {
    const map = new Map();
    for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
      try { const o = JSON.parse(line); if (o.id && o.thread_name) map.set(o.id, o.thread_name); } catch (_) {}
    }
    codexIndex = { mtime: st.mtimeMs, map };
  }
  return codexIndex.map;
}

/** Codex 会话：第一行 session_meta 里有会话 id 和工作目录，标题在 session_index.jsonl */
async function readCodex(file) {
  const st = await fsp.stat(file);
  const head = await readRange(file, 0, Math.min(HEAD_BYTES, st.size));
  const first = head.split('\n')[0];
  let meta = null;
  try { meta = JSON.parse(first).payload; } catch (_) {}
  const pick = (k) => (meta && meta[k]) || ((first.match(new RegExp(`"${k}":"([^"]+)"`)) || [])[1]);
  const ids = ['id', 'session_id', 'forked_from_id', 'parent_thread_id'].map(pick).filter(Boolean);
  const names = await codexThreadNames();
  const title = ids.map((id) => names.get(id)).find(Boolean) || null;
  return { title, dir: dirName(pick('cwd')) };
}

// 在 ~/.claude/projects 的各个项目文件夹里找 <sessionId>.jsonl
// （会话中途 cd 过的话，文件夹名和当前目录对不上，所以直接按会话 id 找）
async function findClaudeFile(sessionId) {
  const root = path.join(claudeHome(), 'projects');
  let dirs;
  try { dirs = await fsp.readdir(root, { withFileTypes: true }); } catch (_) { return null; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const f = path.join(root, d.name, `${sessionId}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

class SessionNames extends EventEmitter {
  constructor() {
    super();
    this.cache = new Map();      // `${src}:${session}` -> { name, title, dir, at, file }
    this.pending = new Set();
  }

  /**
   * 立即返回已知的名字（可能是 null），需要时在后台刷新；名字变了会发 'change'
   * @param {string} src      'claude' | 'codex'
   * @param {string} session  会话 id（Claude 是 uuid，Codex 是 rollout-*.jsonl 的文件名）
   * @param {object} hint     { file: 会话文件完整路径, cwd: 钩子报告的当前目录 }
   */
  get(src, session, hint = {}) {
    const key = `${src}:${session}`;
    const c = this.cache.get(key);
    if ((!c || Date.now() - c.at > REFRESH_MS) && !this.pending.has(key)) this.refresh(key, src, session, hint, c);
    const name = c && c.name;
    return name || dirName(hint.cwd) || null;
  }

  /** 项目目录名（显示在悬停提示里） */
  dirOf(src, session) {
    const c = this.cache.get(`${src}:${session}`);
    return (c && c.dir) || null;
  }

  async refresh(key, src, session, hint, prev) {
    this.pending.add(key);
    try {
      let file = hint.file || (prev && prev.file);
      if (!file && src === 'claude') file = await findClaudeFile(session);
      let info = { title: null, dir: null };
      if (file) info = await (src === 'codex' ? readCodex(file) : readClaude(file)).catch(() => info);
      const dir = info.dir || dirName(hint.cwd);
      const name = info.title || dir || null;
      this.cache.set(key, { name, title: info.title, dir, at: Date.now(), file });
      if (!prev || prev.name !== name || prev.dir !== dir) this.emit('change');
    } finally {
      this.pending.delete(key);
    }
  }
}

module.exports = { SessionNames, dirName, titlesIn, cwdsIn, readClaude, readCodex };
