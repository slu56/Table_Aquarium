#!/usr/bin/env node
/*
 * 桌面鱼塘 - Claude Code 钩子脚本
 *
 * 由 Claude Code 的 hooks 调用（async，不阻塞 Claude）：
 *   node fishpond-hook.js claude    ← stdin 是钩子的 JSON 输入
 * 把事件精简后追加到 ~/.desktop-fish-pond/events.jsonl，桌面鱼塘监听这个文件来显示状态。
 * 只记录事件类型、会话 id、项目目录、工具名、简短的动作说明（命令的描述或前两个词、文件名、搜索词）和通知文案；
 * 不记录提示词，也不记录完整命令和代码内容。
 * 任何异常都静默退出 0，绝不影响 Claude 的正常工作。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const DIR = (process.env.FISHPOND_HOME || path.join(os.homedir(), '.desktop-fish-pond'));
const FILE = path.join(DIR, 'events.jsonl');
const MAX_BYTES = 256 * 1024;

function done() { process.exit(0); }

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const base = (p) => String(p || '').split(/[\\/]/).pop();

/** 从工具参数里提炼一句"在干什么"（尽量不带敏感内容） */
function detailOf(j) {
  const t = j.tool_name || '', i = j.tool_input || {};
  if (t === 'Bash' || t === 'PowerShell') return cut(i.description || String(i.command || '').trim().split(/\s+/).slice(0, 2).join(' '), 40);
  if (/^(Edit|MultiEdit|Write|Read|NotebookEdit)$/.test(t)) return base(i.file_path || i.notebook_path);
  if (t === 'Grep' || t === 'Glob') return cut(i.pattern, 28);
  if (t === 'WebFetch') { try { return new URL(i.url).hostname; } catch (_) { return ''; } }
  if (t === 'WebSearch') return cut(i.query, 28);
  if (t === 'Task' || t === 'Agent') return cut(i.description, 30);
  if (t === 'TodoWrite') { const td = (i.todos || []).find((x) => x.status === 'in_progress'); return td ? cut(td.activeForm || td.content, 34) : ''; }
  if (t === 'Skill') return cut(i.skill || i.name, 30);
  return '';
}
setTimeout(done, 3000).unref();

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; if (input.length > 2e6) done(); });
process.stdin.on('end', () => {
  try {
    const src = process.argv[2] || 'claude';
    let j = {};
    try { j = JSON.parse(input || '{}'); } catch (_) {}
    const ev = {
      t: Date.now(),
      src,
      event: j.hook_event_name || process.argv[3] || 'unknown',
      session: j.session_id || '',
      cwd: j.cwd || '',
    };
    if (j.tool_name) { ev.tool = String(j.tool_name).slice(0, 80); const d = detailOf(j); if (d) ev.detail = d; }
    if (j.message) ev.message = String(j.message).slice(0, 200);
    if (j.notification_type) ev.ntype = String(j.notification_type).slice(0, 40);
    if (j.mcp_server_name) ev.server = String(j.mcp_server_name).slice(0, 60);

    fs.mkdirSync(DIR, { recursive: true });
    // 文件太大时只保留最后一部分
    try {
      const st = fs.statSync(FILE);
      if (st.size > MAX_BYTES) {
        const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
        fs.writeFileSync(FILE, lines.slice(-300).join('\n') + '\n');
      }
    } catch (_) {}
    fs.appendFileSync(FILE, JSON.stringify(ev) + '\n');
  } catch (_) {}
  done();
});
process.stdin.on('error', done);
