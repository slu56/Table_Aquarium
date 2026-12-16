// Claude 状态钩子自测：node scripts/test-hooks.js
// 全程在临时目录里进行（复制一份真实的 ~/.claude/settings.json 做演练），不会修改你的真实配置。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-hooktest-'));
const claudeDir = path.join(tmp, 'claude');
const fishHome = path.join(tmp, 'fishpond');
fs.mkdirSync(claudeDir, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = claudeDir;
process.env.FISHPOND_HOME = fishHome;

// 用真实配置的副本演练（没有的话用一个带其他钩子的样例）
const real = path.join(os.homedir(), '.claude', 'settings.json');
const sample = { model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool.exe', timeout: 10 }] }], PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'other' }] }] } };
// 如果真实配置里已经装过鱼塘钩子，演练前先去掉，模拟"干净"的初始状态
const start = fs.existsSync(real) ? JSON.parse(fs.readFileSync(real, 'utf8')) : sample;
for (const ev of Object.keys(start.hooks || {})) {
  start.hooks[ev] = start.hooks[ev].map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !JSON.stringify(h).includes('fishpond-hook.js')) })).filter((g) => g.hooks.length);
  if (!start.hooks[ev].length) delete start.hooks[ev];
}
fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify(start, null, 2));
const original = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));

const CS = require('../src/main/claude-status');

// 1. 安装
let st = CS.installHooks(path.join(__dirname, '..', 'src', 'hooks', 'fishpond-hook.js'));
assert(st.installed, '安装后应显示已安装：' + JSON.stringify(st));
const after = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
assert(fs.existsSync(path.join(claudeDir, 'settings.json.fishpond-backup')), '应生成备份');
for (const [ev, groups] of Object.entries(original.hooks || {})) {
  const ours = (after.hooks[ev] || []).filter((g) => !JSON.stringify(g).includes('fishpond-hook.js'));
  assert.deepStrictEqual(ours, groups, `已有的 ${ev} 钩子不应被改动`);
}
for (const k of Object.keys(original)) if (k !== 'hooks') assert.deepStrictEqual(after[k], original[k], `其他配置 ${k} 不应被改动`);
const ourHook = after.hooks.Stop.flatMap((g) => g.hooks).find((h) => (h.args || []).some((a) => a.includes('fishpond-hook.js')));
assert(ourHook && ourHook.async === true, '我们的钩子应为 async');
console.log(`✓ 安装：追加了 ${Object.keys(CS.HOOK_EVENTS).length} 个异步钩子，原有钩子和配置保持不变，已备份`);

// 再装一次不应重复
CS.installHooks(path.join(__dirname, '..', 'src', 'hooks', 'fishpond-hook.js'));
const twice = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
assert.strictEqual(JSON.stringify(twice), JSON.stringify(after), '重复安装不应产生重复条目');
console.log('✓ 重复安装是幂等的');

// 2. 钩子脚本：模拟 Claude 调用
const fire = (j) => execFileSync(ourHook.command, [...ourHook.args], { input: JSON.stringify(j), env: process.env, timeout: 10000 });
const base = { session_id: 'sess-1', cwd: 'C:\\git\\demo-project', transcript_path: 'x' };
fire({ ...base, hook_event_name: 'UserPromptSubmit', prompt: '这段提示词不应被记录' });
fire({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test -- --token=SECRET123', description: 'Run unit tests' } });
fire({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'C:\\git\\demo\\src\\pond.js', old_string: 'PRIVATE_CODE', new_string: 'x' } });
fire({ ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf C:/top-secret-dir' } });
const lines = fs.readFileSync(path.join(fishHome, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
assert.strictEqual(lines.length, 4);
assert.strictEqual(lines[1].detail, 'Run unit tests', '有描述时用 Claude 写的命令描述');
assert.strictEqual(lines[2].detail, 'pond.js', '编辑文件只记文件名');
assert.strictEqual(lines[3].event, 'PermissionRequest');
assert.strictEqual(lines[3].detail, 'rm -rf', '没有描述时只记命令前两个词');
const raw = fs.readFileSync(path.join(fishHome, 'events.jsonl'), 'utf8');
for (const secret of ['提示词', 'SECRET123', 'PRIVATE_CODE', 'top-secret-dir', 'C:\\\\git\\\\demo\\\\src']) assert(!raw.includes(secret), '不应记录：' + secret);
console.log('✓ 钩子脚本：只记录动作摘要（命令描述 / 文件名），不包含提示词、完整命令和代码');

// 3. 状态跟踪
(async () => {
  const tracker = new CS.AgentStatus();
  tracker.start();
  let list = tracker.list();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].state, 'needs_you');
  assert.strictEqual(list[0].project, 'demo-project');
  assert.strictEqual(list[0].action, '编辑 pond.js');
  console.log('✓ 状态：PermissionRequest → 需要你（' + list[0].message + '），上一个动作：' + list[0].action);

  fire({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash' });
  fire({ ...base, hook_event_name: 'Stop' });
  fire({ session_id: 'sess-2', cwd: 'C:\\git\\other', hook_event_name: 'UserPromptSubmit' });
  await tracker.readNew();
  list = tracker.list();
  const s1 = list.find((a) => a.project === 'demo-project'), s2 = list.find((a) => a.project === 'other');
  assert.strictEqual(s1.state, 'done');
  assert.strictEqual(s2.state, 'working');
  console.log('✓ 状态：Stop → 做完啦；另一个会话 → 干活中');

  // 跑长命令 / 长时间思考时会话记录一时不写，但钩子知道这一轮还没做完 → 算在干活（攒金币）
  const busy = (now, sid) => tracker.busySessions(now).some((b) => b.session === sid);
  assert(busy(Date.now(), 'sess-2'), '收到任务、还没做完 → 算干活');
  assert(!busy(Date.now(), 'sess-1'), '做完了 → 不算干活');
  const t0 = Date.now();
  tracker.apply({ t: t0, src: 'claude', session: 'sess-3', event: 'PreToolUse', tool: 'Bash', detail: 'Long build' });
  assert(busy(t0 + 30 * 60e3, 'sess-3'), '一条命令跑了 30 分钟还算干活');
  assert(!busy(t0 + 3 * 3600e3, 'sess-3'), '超过 2 小时没动静就不算了');
  tracker.apply({ t: t0, src: 'claude', session: 'sess-3', event: 'PostToolUse', tool: 'Bash' });
  assert(busy(t0 + 5 * 60e3, 'sess-3'), '命令跑完、在思考 → 算干活');
  assert(!busy(t0 + 11 * 60e3, 'sess-3'), '10 分钟没有任何动静 → 不算（防止会话异常退出后一直算）');
  tracker.sessions.delete('claude:sess-3');
  console.log('✓ 干活判断：跑长命令、长时间思考时也算在干活');

  fire({ ...base, hook_event_name: 'Notification', message: 'Claude is waiting for your input', notification_type: 'idle_prompt' });
  fire({ session_id: 'sess-2', cwd: 'C:\\git\\other', hook_event_name: 'SessionEnd' });
  await tracker.readNew();
  list = tracker.list();
  assert.strictEqual(list.length, 1, '会话结束后应移除');
  assert.strictEqual(list[0].state, 'done', '做完后的"等待输入"通知不应覆盖"做完啦"');
  tracker.dismiss(list[0].id);
  assert.strictEqual(tracker.list().length, 0);
  console.log('✓ 状态：SessionEnd 移除会话；点浮漂可以收起');
  tracker.stop();

  // 4. 卸载后恢复原样
  st = CS.uninstallHooks();
  assert(!st.installed && !st.partial);
  const restored = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
  assert.deepStrictEqual(restored, original, '卸载后配置应与安装前完全一致');
  console.log('✓ 卸载：配置恢复到安装前的样子');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n钩子测试全部通过 ✓');
})().catch((e) => { console.error(e); process.exit(1); });
