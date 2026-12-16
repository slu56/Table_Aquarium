// 会话名字自测：会话标题 > 项目目录名；主目录不当项目名；不被对话正文里的同名字段骗到
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-names-'));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
process.env.CODEX_HOME = path.join(tmp, 'codex');
const { SessionNames, dirName, readClaude, readCodex } = require('../src/main/session-names');

const J = (o) => JSON.stringify(o);
const write = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.join('\n') + '\n'); };
const filler = (kb) => Array.from({ length: kb }, (_, i) => J({ type: 'assistant', uuid: `f${i}`, message: { content: 'x'.repeat(1000) } }));
// 对话正文里故意放上 "cwd" 和 ai-title 字样：写进 JSONL 后引号会被转义，不应该被当成真的字段
const trap = J({ type: 'user', message: { content: '看看这个 {"type":"ai-title","aiTitle":"假标题"} 还有 "cwd":"C:\\\\evil"' } });

(async () => {
  // dirName
  assert.strictEqual(dirName('D:\\work\\my-app'), 'my-app');
  assert.strictEqual(dirName('D:\\work\\my-app\\'), 'my-app');
  assert.strictEqual(dirName(os.homedir()), null, '主目录不算项目');
  assert.strictEqual(dirName('C:\\'), null, '盘符根目录不算项目');
  assert.strictEqual(dirName(''), null);

  const projects = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects');

  // 1) ai-title 在文件尾部 256KB 之外（要多读一段才找得到），启动目录取第一个 cwd
  const f1 = path.join(projects, 'D--work-my-app', 'sess-1.jsonl');
  write(f1, [
    J({ parentUuid: null, cwd: 'D:\\work\\my-app', sessionId: 'sess-1', type: 'user', message: { content: 'hi' } }),
    trap,
    J({ type: 'ai-title', aiTitle: '水膜配准仿真', sessionId: 'sess-1' }),
    ...filler(300),
    J({ cwd: 'D:\\work\\my-app\\sub\\deep', type: 'assistant', message: { content: 'ok' } }),
    trap,
  ]);
  let r = await readClaude(f1);
  assert.strictEqual(r.title, '水膜配准仿真');
  assert.strictEqual(r.dir, 'my-app', '项目目录取会话启动时的目录');

  // 2) /rename 起的名字优先于自动标题
  const f2 = path.join(projects, 'D--work-other', 'sess-2.jsonl');
  write(f2, [
    J({ type: 'custom-title', customTitle: '我起的名字', sessionId: 'sess-2' }),
    J({ cwd: 'D:\\work\\other', type: 'user', message: { content: 'hi' } }),
    J({ type: 'ai-title', aiTitle: '自动标题', sessionId: 'sess-2' }),
  ]);
  r = await readClaude(f2);
  assert.strictEqual(r.title, '我起的名字');

  // 3) 主目录里开的会话、还没有标题：不显示用户名
  const f3 = path.join(projects, 'C--Users-someone', 'sess-3.jsonl');
  write(f3, [J({ cwd: os.homedir(), type: 'user', message: { content: 'hi' } }), trap]);
  r = await readClaude(f3);
  assert.strictEqual(r.title, null);
  assert.strictEqual(r.dir, null);

  // 4) Codex：标题在 session_index.jsonl；fork 出来的会话用原会话的标题
  const codex = process.env.CODEX_HOME;
  write(path.join(codex, 'session_index.jsonl'), [
    J({ id: 'thread-a', thread_name: '旧名字', updated_at: '1' }),
    J({ id: 'thread-a', thread_name: '分析编排升级', updated_at: '2' }),
  ]);
  const c1 = path.join(codex, 'sessions', '2026', '12', '16', 'rollout-2026-12-16T10-00-00-thread-a.jsonl');
  write(c1, [J({ type: 'session_meta', payload: { id: 'thread-a', cwd: 'C:\\git\\Speed_Project', base_instructions: 'y'.repeat(5000) } })]);
  r = await readCodex(c1);
  assert.deepStrictEqual(r, { title: '分析编排升级', dir: 'Speed_Project' });
  const c2 = path.join(codex, 'sessions', '2026', '12', '16', 'rollout-2026-12-16T11-00-00-thread-b.jsonl');
  write(c2, [J({ type: 'session_meta', payload: { id: 'thread-b', session_id: 'thread-a', forked_from_id: 'thread-a', cwd: 'C:\\git\\Speed_Project' } })]);
  r = await readCodex(c2);
  assert.strictEqual(r.title, '分析编排升级');

  // 5) SessionNames：先返回目录名，后台读到标题后发 change；只给会话 id 也能找到文件
  const names = new SessionNames();
  const changed = new Promise((res) => names.once('change', res));
  assert.strictEqual(names.get('claude', 'sess-1', { cwd: 'D:\\work\\my-app\\sub' }), 'sub', '还没读到标题时先用当前目录名');
  await changed;
  assert.strictEqual(names.get('claude', 'sess-1', { cwd: 'D:\\work\\my-app\\sub' }), '水膜配准仿真');
  assert.strictEqual(names.dirOf('claude', 'sess-1'), 'my-app');

  const home = new SessionNames();
  const changedHome = new Promise((res) => home.once('change', res));
  assert.strictEqual(home.get('claude', 'sess-3', { cwd: os.homedir() }), null, '主目录会话不显示用户名');
  await changedHome;
  assert.strictEqual(home.get('claude', 'sess-3', { cwd: os.homedir() }), null);

  const cx = new SessionNames();
  const changedCx = new Promise((res) => cx.once('change', res));
  cx.get('codex', path.basename(c1, '.jsonl'), { file: c1 });
  await changedCx;
  assert.strictEqual(cx.get('codex', path.basename(c1, '.jsonl'), { file: c1 }), '分析编排升级');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('会话名字测试全部通过 ✓');
})().catch((e) => { console.error(e); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1); });
