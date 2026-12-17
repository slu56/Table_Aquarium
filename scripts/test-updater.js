// 自动更新自测：版本号比较、更新信息校验、下载 + 校验、启动时自动安装的判断、安装脚本的语法和转义
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { execFileSync, spawnSync } = require('child_process');
const U = require('../src/main/updater');
const { writeManifest } = require('./update-manifest');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpond-updater-'));
const sha = (buf) => crypto.createHash('sha512').update(buf).digest('base64');

// ─── 版本号 ───
assert.strictEqual(U.compareVersions('0.4.0', '0.3.0'), 1);
assert.strictEqual(U.compareVersions('v0.3.10', '0.3.9'), 1, '按数字比，不按字符串比');
assert.strictEqual(U.compareVersions('0.3.0', '0.3.0'), 0);
assert.strictEqual(U.compareVersions('0.3.0', '1.0.0'), -1);
assert.strictEqual(U.compareVersions('1.2.3-beta.1', '1.2.3'), 0);
assert.ok(Number.isNaN(U.compareVersions('abc', '0.1.0')));

// ─── 更新信息校验 ───
const good = { version: '0.4.0', file: 'DesktopFishPond-Setup-0.4.0-x64.msi', size: 123, sha512: sha('x') };
assert.deepStrictEqual(U.readManifest(JSON.stringify(good), 'win32').version, '0.4.0');
assert.strictEqual(U.readManifest('\uFEFF' + JSON.stringify({ ...good, version: 'v0.4.0' }), 'win32').version, '0.4.0', '带 BOM、带 v 也行');
for (const [bad, why] of [
  [{ ...good, file: '../evil.msi' }, '不能带目录'],
  [{ ...good, file: 'C:\\evil.msi' }, '不能是绝对路径'],
  [{ ...good, file: 'setup.exe' }, '扩展名要对'],
  [{ ...good, version: 'latest' }, '版本号要对'],
  [{ ...good, size: -1 }, '大小要对'],
  [{ ...good, sha512: 'abc' }, '校验值要对'],
]) assert.throws(() => U.readManifest(bad, 'win32'), undefined, why);
assert.throws(() => U.readManifest(good, 'darwin'), undefined, 'Mac 要 .dmg');
assert.throws(() => U.readManifest('not json', 'win32'));

// ─── 地址 ───
const gh = U.urlsFor(null, 'win32');
assert.strictEqual(gh.manifest, 'https://github.com/slu56/Table_Aquarium/releases/latest/download/latest-win.json');
assert.strictEqual(gh.asset(good), 'https://github.com/slu56/Table_Aquarium/releases/download/v0.4.0/DesktopFishPond-Setup-0.4.0-x64.msi');
assert.strictEqual(U.urlsFor('http://127.0.0.1:1/f', 'darwin').manifest, 'http://127.0.0.1:1/f/latest-mac.json');

// ─── 能不能原地替换 ───
assert.strictEqual(U.canReplaceApp('win32', 'C:\\x\\桌面鱼塘.exe'), true);
assert.strictEqual(U.canReplaceApp('linux', '/opt/x'), false);
assert.strictEqual(U.canReplaceApp('darwin', '/Volumes/桌面鱼塘 0.4.0/桌面鱼塘.app/Contents/MacOS/桌面鱼塘'), false, '从 DMG 里直接运行不能替换');
assert.strictEqual(U.canReplaceApp('darwin', '/private/var/folders/x/AppTranslocation/y/d/桌面鱼塘.app/Contents/MacOS/桌面鱼塘'), false);
assert.strictEqual(U.macBundlePath('/Applications/桌面鱼塘.app/Contents/MacOS/桌面鱼塘'), '/Applications/桌面鱼塘.app');
assert.strictEqual(U.macBundlePath('/usr/bin/node'), null);

// ─── 安装脚本：转义和语法 ───
assert.strictEqual(U.winArg('--demo'), '--demo');
assert.strictEqual(U.winArg('--update-feed=http://a b/'), '"--update-feed=http://a b/"');
assert.strictEqual(U.winArg('C:\\a b\\'), '"C:\\a b\\\\"', '结尾的反斜杠要成对，免得吃掉引号');
const winOpts = { installer: "C:\\Users\\O'Neil\\AppData\\Roaming\\桌面鱼塘\\updates\\DesktopFishPond-Setup-0.4.0-x64.msi", exePath: "C:\\Users\\O'Neil\\AppData\\Local\\Programs\\桌面鱼塘\\桌面鱼塘.exe", dir: "C:\\Users\\O'Neil\\AppData\\Roaming\\桌面鱼塘\\updates", version: '0.4.0', args: ['--demo', '--x=a b'], pid: 4242 };
const ps = U.windowsScript(winOpts);
assert.ok(ps.includes("$msi = 'C:\\Users\\O''Neil\\"), '单引号要写成两个');
assert.ok(ps.includes('$appPid = 4242'));
assert.ok(ps.includes('/passive') && ps.includes('MSIINSTALLPERUSER=1') && ps.includes("'ALLUSERS=1'"));
assert.ok(ps.includes("InvokeMember('ProductInfo'"), 'PowerShell 5.1 里查安装方式要用 InvokeMember');
if (process.platform === 'win32') {
  // 用 PowerShell 自己的语法分析器检查生成的脚本（不执行）
  const check = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${Buffer.from(ps, 'utf16le').toString('base64')}')), [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check], { stdio: 'inherit' });
}
const sh = U.macScript({ installer: "/Users/o'neil/Library/Application Support/桌面鱼塘/updates/DesktopFishPond-0.4.0-mac-universal.dmg", bundle: '/Applications/桌面鱼塘.app', dir: "/Users/o'neil/Library/Application Support/桌面鱼塘/updates", version: '0.4.0', args: ['--demo'], pid: 4242 });
assert.ok(sh.includes(`DMG='/Users/o'\\''neil/`), 'sh 单引号转义');
assert.ok(sh.includes(`open "$APP" --args '--demo'`));
assert.throws(() => U.macScript({ installer: '/x.dmg', bundle: '/', dir: '/tmp', version: '1.0.0' }), undefined, '不是 .app 不能替换');
const shCheck = spawnSync('sh', ['-n'], { input: sh });
if (!shCheck.error) assert.strictEqual(shCheck.status, 0, 'mac 安装脚本语法有错：' + shCheck.stderr);

// ─── 更新流程：本地起一个假的 Release ───
const files = new Map();      // 路径 → { body, status }
let hits = {};
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  hits[p] = (hits[p] || 0) + 1;
  const f = files.get(p);
  if (!f) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(f.status || 200, { 'Content-Length': f.body.length });
  res.end(f.body);
});

/** 假的 spawn：fail = 'error' 起不来；数字 = 跳板进程的退出码 */
function fakeSpawn(log, fail) {
  return (cmd, argv, opts) => {
    const c = new EventEmitter();
    c.unref = () => { c.unrefed = true; };
    log.push({ cmd, argv, opts, child: c });
    setImmediate(() => {
      if (fail === 'error') return c.emit('error', new Error('ENOENT'));
      c.emit('spawn');
      setImmediate(() => c.emit('exit', typeof fail === 'number' ? fail : 0));
    });
    return c;
  };
}

function publish(version, body, platform = 'win32', tweak = {}) {
  const file = platform === 'win32' ? `DesktopFishPond-Setup-${version}-x64.msi` : `DesktopFishPond-${version}-mac-universal.dmg`;
  const m = { version, file, size: body.length, sha512: sha(body), ...tweak };
  files.set(`/feed/${U.MANIFEST_NAME[platform]}`, { body: Buffer.from(JSON.stringify(m)) });
  files.set(`/feed/${file}`, { body: tweak.serve || body });
  return m;
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const feed = `http://127.0.0.1:${server.address().port}/feed/`;
  const make = (dir, extra = {}) => new U.Updater({
    currentVersion: '0.3.0', platform: 'win32', dir, feed, fetch: (u, i) => fetch(u, i), supported: true, canInstall: true,
    enabled: () => true, exePath: 'C:\\Apps\\桌面鱼塘\\桌面鱼塘.exe', args: ['--demo'], pid: 4242, ...extra,
  });

  // 1) 有新版本 → 下载、校验、记下来
  const dir = path.join(tmp, 'a');
  const v1 = crypto.randomBytes(300 * 1024 + 7);
  const m1 = publish('0.4.0', v1);
  let u = make(dir);
  const events = [];
  let readyEvents = 0;
  u.on('change', (info) => events.push(info.status));
  u.on('ready', () => readyEvents++);
  let info = await u.check();
  assert.strictEqual(info.status, 'ready', JSON.stringify(info));
  assert.strictEqual(info.version, '0.4.0');
  assert.strictEqual(readyEvents, 1);
  assert.ok(events.includes('checking') && events.includes('downloading'), events.join(','));
  assert.ok(fs.readFileSync(path.join(dir, m1.file)).equals(v1), '下载的内容要一样');
  assert.ok(!fs.existsSync(path.join(dir, m1.file + '.part')));

  // 2) 同一个版本再查一次：不重复下载
  info = await u.check();
  assert.strictEqual(info.status, 'ready');
  assert.strictEqual(hits[`/feed/${m1.file}`], 1, '已经下好的不重复下载');

  // 3) 重新启动：读到下载好的版本，应该自动安装
  u = make(dir);
  assert.strictEqual(u.info.status, 'ready');
  assert.strictEqual(u.shouldInstallOnStartup(), true);
  assert.strictEqual(make(dir, { enabled: () => false }).shouldInstallOnStartup(), false, '关了自动更新就不自动装');
  assert.strictEqual(make(dir, { canInstall: false }).shouldInstallOnStartup(), false);

  // 4) 安装：起一个隐藏的 PowerShell，脚本里带着安装包路径、原来的参数
  const spawned = [];
  u = make(dir, { spawn: fakeSpawn(spawned) });
  let r = await u.install();
  assert.deepStrictEqual(r, { ok: true, mode: 'restart' });
  assert.strictEqual(u.info.status, 'installing');
  assert.strictEqual((await u.install()).reason, 'busy', '连点不会起第二个安装程序');
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(spawned[0].cmd, 'powershell.exe');
  // detached 起的 PowerShell 没有控制台、什么都不做，所以用跳板：跳板不 detached，由它 Start-Process 真正的安装脚本
  assert.ok(!spawned[0].opts.detached, '跳板不能 detached');
  const stage1 = Buffer.from(spawned[0].argv[spawned[0].argv.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.ok(stage1.includes('Start-Process') && stage1.includes('-WindowStyle Hidden') && stage1.includes(path.join(dir, 'install.ps1')), stage1);
  const ps1 = fs.readFileSync(path.join(dir, 'install.ps1'), 'utf8');
  assert.ok(ps1.startsWith('\uFEFF'), 'install.ps1 要带 BOM，不然 PowerShell 5.1 按 GBK 读中文路径');
  assert.ok(ps1.includes(path.join(dir, m1.file)) && ps1.includes("$argLine = '--demo'") && ps1.includes('msiexec.exe'));
  // 自动装过一次：下次启动不再自动装（免得装失败后每次开机都失败一遍），但还能手动点
  u = make(dir);
  assert.strictEqual(u.info.status, 'ready');
  assert.strictEqual(u.shouldInstallOnStartup(), false);

  // 5) 安装程序起不来 / 跳板出错 → 不退出鱼塘，还是"已下载好"
  for (const fail of ['error', 1]) {
    u = make(dir, { spawn: fakeSpawn([], fail) });
    r = await u.install();
    assert.strictEqual(r.ok, false, String(fail));
    assert.strictEqual(u.info.status, 'ready');
    assert.match(u.info.error, /没能启动/);
  }

  // 6) 等着装的时候又出了更新的版本 → 下新的，旧安装包删掉
  const v2 = crypto.randomBytes(1000);
  const m2 = publish('0.4.1', v2);
  u = make(dir);
  info = await u.check();
  assert.strictEqual(info.version, '0.4.1');
  assert.ok(fs.existsSync(path.join(dir, m2.file)) && !fs.existsSync(path.join(dir, m1.file)), '旧安装包要删掉');
  assert.strictEqual(make(dir).shouldInstallOnStartup(), true, '新版本还没自动装过');

  // 7) 装好以后（当前版本 = 0.4.1）：清掉安装包；安装结果读一次就删
  fs.writeFileSync(path.join(dir, 'result.json'), '\uFEFF{"version":"0.4.1","code":0,"at":1}');
  u = make(dir, { currentVersion: '0.4.1' });
  assert.strictEqual(u.ready, null);
  assert.ok(!fs.existsSync(path.join(dir, m2.file)) && !fs.existsSync(path.join(dir, 'pending.json')), '装好后清掉');
  assert.deepStrictEqual(u.takeResult(), { version: '0.4.1', code: 0, ok: true, at: 1 });
  assert.strictEqual(u.takeResult(), null);

  // 8) 已经是最新 / 还没传更新信息（404）
  info = await make(dir, { currentVersion: '0.4.1' }).check();
  assert.strictEqual(info.status, 'latest');
  files.delete('/feed/latest-win.json');
  info = await make(path.join(tmp, 'b')).check();
  assert.strictEqual(info.status, 'latest', '没有更新信息就当没有新版本');

  // 9) 校验值不对 / 文件被截断 / 服务器出错 / 文件名想往外写 → 报错，不留半截文件
  const v3 = crypto.randomBytes(5000);
  for (const [tweak, expect] of [
    [{ sha512: sha(Buffer.from('other')) }, /校验/],
    [{ size: v3.length + 10 }, /不完整/],
    [{ serve: Buffer.concat([v3, Buffer.from('extra')]) }, /比预期的大|不完整/],
  ]) {
    const d = path.join(tmp, 'bad-' + Math.random().toString(36).slice(2));
    publish('0.5.0', v3, 'win32', tweak);
    info = await make(d).check();
    assert.strictEqual(info.status, 'error', JSON.stringify(tweak));
    assert.match(info.error, expect);
    assert.deepStrictEqual(fs.readdirSync(d), [], '失败了不留文件');
  }
  files.set('/feed/latest-win.json', { body: Buffer.from('oops'), status: 500 });
  info = await make(path.join(tmp, 'c')).check();
  assert.strictEqual(info.status, 'error');
  assert.match(info.error, /500/);
  publish('0.5.0', v3, 'win32', { file: '..\\..\\evil.msi' });
  info = await make(path.join(tmp, 'd')).check();
  assert.strictEqual(info.status, 'error');
  assert.ok(!fs.existsSync(path.join(tmp, 'evil.msi')));

  // 10) 不支持自动更新的（开发版）：不联网
  hits = {};
  info = await make(path.join(tmp, 'e'), { supported: false }).check();
  assert.strictEqual(info.supported, false);
  assert.deepStrictEqual(hits, {});

  // 11) Mac：位置不能写的时候，改成打开安装包
  const dm = crypto.randomBytes(2000);
  publish('0.4.0', dm, 'darwin');
  const opened = [];
  u = make(path.join(tmp, 'mac'), { platform: 'darwin', canInstall: false, openPath: (p) => opened.push(p) });
  info = await u.check();
  assert.strictEqual(info.status, 'ready');
  assert.strictEqual(u.shouldInstallOnStartup(), false);
  r = await u.install();
  assert.deepStrictEqual(r, { ok: true, mode: 'manual' });
  assert.ok(opened[0].endsWith('.dmg'));

  // 12) Windows 上真跑一次跳板：父进程不等安装脚本，跳板一退出就走；安装脚本（路径里有中文和单引号）还要接着跑完
  if (process.platform === 'win32') {
    const wdir = path.join(tmp, "跳板 O'Neil");
    fs.mkdirSync(wdir, { recursive: true });
    const ps1Path = path.join(wdir, 'stage2.ps1');
    const mark = path.join(wdir, 'ran.txt');
    fs.writeFileSync(ps1Path, '\uFEFF' + "Start-Sleep -Milliseconds 1500; [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'ran.txt'), '跑完了')");
    const { spawn } = require('child_process');
    const code = await new Promise((resolve) => {
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(U.trampolineScript(ps1Path), 'utf16le').toString('base64')], { stdio: 'ignore', windowsHide: true });
      c.on('exit', resolve);
    });
    assert.strictEqual(code, 0, '跳板要正常退出');
    assert.ok(!fs.existsSync(mark), '跳板不该等安装脚本跑完');
    for (let i = 0; i < 40 && !fs.existsSync(mark); i++) await new Promise((r2) => setTimeout(r2, 250));
    assert.strictEqual(fs.readFileSync(mark, 'utf8'), '跑完了', '安装脚本要在跳板退出后接着跑完');
  }

  // 13) 打包时生成的版本信息能被读回来
  const inst = path.join(tmp, 'DesktopFishPond-Setup-9.9.9-x64.msi');
  fs.writeFileSync(inst, crypto.randomBytes(4096));
  const out = await writeManifest(inst, '9.9.9', 'win');
  const back = U.readManifest(fs.readFileSync(out, 'utf8'), 'win32');
  assert.strictEqual(back.file, path.basename(inst));
  assert.strictEqual(back.sha512, sha(fs.readFileSync(inst)));

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('自动更新测试全部通过 ✓');
})().catch((e) => { console.error(e); process.exit(1); });
