// 自动更新：定时看 GitHub Release 上有没有新版本 → 后台把安装包下载好 → 用户点"立即更新"（或者下次打开鱼塘时）自动装上并重新打开。
//
// 版本信息不走 GitHub API（公司网络常常很多人共用一个出口 IP，API 一下就被限流），而是读每个 Release 附带的
// latest-win.json / latest-mac.json（打包时由 scripts/after-build.js 生成），地址是固定的：
//   https://github.com/<仓库>/releases/latest/download/latest-win.json
// 里面有版本号、安装包文件名、大小和 sha512。安装包下载完会核对大小和 sha512，对不上就丢掉，下次再下。
//
// 安装方式：
// - Windows（MSI）：另起一个隐藏的 PowerShell，等鱼塘退出后按原来的安装方式（只给自己 / 所有用户）、装在原来的文件夹，
//   用 msiexec /passive 升级（MSI 自带 MajorUpgrade，会先卸掉旧版本），装完重新打开鱼塘。
// - macOS（DMG）：挂载 DMG，把新的 .app 复制到旧的位置替换掉，再打开。装在只读位置（比如直接从 DMG 里运行）时，
//   改成打开安装包让用户自己拖。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const REPO = 'slu56/Table_Aquarium';
const PRODUCT_NAME = '桌面鱼塘';
const MANIFEST_NAME = { win32: 'latest-win.json', darwin: 'latest-mac.json' };
const INSTALLER_EXT = { win32: '.msi', darwin: '.dmg' };
const FIRST_CHECK_MS = 30e3;          // 启动后过一会儿再查，不跟启动抢资源
const CHECK_EVERY_MS = 6 * 3600e3;    // 之后每 6 小时查一次
const TICK_MS = 20 * 60e3;            // 每 20 分钟看一眼到没到时间（电脑睡醒后也能补上）
const MANIFEST_TIMEOUT_MS = 20e3;
const STALL_MS = 60e3;                // 下载时 60 秒没收到任何数据就算失败
const PENDING = 'pending.json';       // 已下载好、等着安装的版本
const RESULT = 'result.json';         // 安装脚本写下的结果，下次启动时读
const INSTALL_PS1 = 'install.ps1';    // Windows 安装脚本（留着方便查问题，下次更新时覆盖）
const KEEP = new Set([PENDING, RESULT, INSTALL_PS1, 'install.log', 'msiexec.log']);

// ─────────────────── 版本号 / 更新信息 ───────────────────

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/.exec(String(v == null ? '' : v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** a 比 b 新 → 1，旧 → -1，一样 → 0；格式不对 → NaN */
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return NaN;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

/** 检查并整理更新信息；文件名只能是不带目录的安装包名，防止被写到别处 */
function readManifest(raw, platform) {
  const m = typeof raw === 'string' ? JSON.parse(raw.replace(/^\uFEFF/, '')) : raw;
  if (!m || typeof m !== 'object') throw new Error('更新信息格式不对');
  const version = String(m.version || '').replace(/^v/, '');
  if (!parseVersion(version)) throw new Error(`更新信息里的版本号不对：${m.version}`);
  const file = String(m.file || '');
  const ext = INSTALLER_EXT[platform];
  if (!ext || !file || /[\\/:]/.test(file) || file.startsWith('.') || !file.toLowerCase().endsWith(ext)) {
    throw new Error(`更新信息里的安装包文件名不对：${m.file}`);
  }
  const size = Number(m.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`更新信息里的文件大小不对：${m.size}`);
  const sha512 = String(m.sha512 || '');
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sha512)) throw new Error('更新信息里的校验值不对');
  return { version, file, size, sha512, date: m.date || null };
}

/** 更新信息和安装包的下载地址；feed 是自测时换成的本地地址 */
function urlsFor(feed, platform) {
  if (feed) {
    const base = feed.endsWith('/') ? feed : feed + '/';
    return { manifest: base + MANIFEST_NAME[platform], asset: (m) => base + encodeURIComponent(m.file) };
  }
  return {
    manifest: `https://github.com/${REPO}/releases/latest/download/${MANIFEST_NAME[platform]}`,
    // 按版本号的固定地址下载，免得刚好又发了新版本、latest 指到别的 Release 上
    asset: (m) => `https://github.com/${REPO}/releases/download/v${m.version}/${encodeURIComponent(m.file)}`,
  };
}

/** 能不能原地替换：Windows 交给 MSI；Mac 要求 .app 所在的位置可写，而且不是在 DMG 里或被系统隔离运行 */
function canReplaceApp(platform, execPath) {
  if (platform === 'win32') return true;
  if (platform !== 'darwin') return false;
  const bundle = macBundlePath(execPath);
  if (!bundle || bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) return false;
  try {
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    fs.accessSync(bundle, fs.constants.W_OK);
    return true;
  } catch (_) { return false; }
}

/** /Applications/桌面鱼塘.app/Contents/MacOS/桌面鱼塘 → /Applications/桌面鱼塘.app */
function macBundlePath(execPath) {
  const bundle = path.posix.resolve(String(execPath || '/'), '..', '..', '..');
  return bundle.endsWith('.app') && bundle.split('/').length >= 3 ? bundle : null;
}

// ─────────────────── 安装脚本 ───────────────────

const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;               // PowerShell 单引号字符串
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;            // sh 单引号字符串
/** Windows 命令行里的一个参数（给 Start-Process -ArgumentList 拼成一整行） */
function winArg(a) {
  a = String(a);
  if (a && !/[\s"]/.test(a)) return a;
  return '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

function windowsScript({ installer, exePath, dir, version, args, pid }) {
  const argLine = (args || []).map(winArg).join(' ');
  return [
    `$ErrorActionPreference = 'Continue'`,
    `$msi = ${psq(installer)}; $exe = ${psq(exePath)}; $dir = ${psq(dir)}; $ver = ${psq(version)}; $argLine = ${psq(argLine)}; $appPid = ${Number(pid) || 0}`,
    `$log = Join-Path $dir 'install.log'`,
    `function Write-Log($m) { try { [IO.File]::AppendAllText($log, ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $m) + [Environment]::NewLine) } catch {} }`,
    `Write-Log "开始更新到 v$ver：$msi"`,
    // 1) 等鱼塘主进程退出（最多半分钟）；剩下的同路径子进程（比如崩溃收集进程）最多再等 5 秒，还没退就直接结束掉，免得文件被占用
    `if ($appPid) { try { Wait-Process -Id $appPid -Timeout 30 -ErrorAction Stop } catch {} }`,
    `$deadline = (Get-Date).AddSeconds(5)`,
    `while ((Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }`,
    `Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force -ErrorAction SilentlyContinue`,
    `Start-Sleep -Milliseconds 800`,
    // 2) 原来是"为所有用户安装"的照旧（会弹一次管理员确认），否则只给当前用户装；都装回原来的文件夹
    `$scope = 'ALLUSERS=2 MSIINSTALLPERUSER=1'`,
    // WindowsInstaller.Installer 在 PowerShell 5.1 里直接 .Products / .ProductInfo() 什么都拿不到，要用 InvokeMember
    `try { $wi = New-Object -ComObject WindowsInstaller.Installer; $t = $wi.GetType(); foreach ($p in $t.InvokeMember('Products', 'GetProperty', $null, $wi, $null)) { try { if ($t.InvokeMember('ProductInfo', 'GetProperty', $null, $wi, @($p, 'ProductName')) -eq ${psq(PRODUCT_NAME)} -and $t.InvokeMember('ProductInfo', 'GetProperty', $null, $wi, @($p, 'AssignmentType')) -eq '1') { $scope = 'ALLUSERS=1' } } catch {} } } catch { Write-Log "查不到原来的安装方式：$_" }`,
    `Write-Log "安装方式：$scope"`,
    `$folder = Split-Path -Parent $exe`,
    `$msiArgs = '/i "' + $msi + '" /passive /norestart ' + $scope + ' APPLICATIONFOLDER="' + $folder + '" /l*v "' + (Join-Path $dir 'msiexec.log') + '"'`,
    `Write-Log "msiexec $msiArgs"`,
    `$code = -1`,
    `try { $code = (Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait -PassThru -ErrorAction Stop).ExitCode } catch { Write-Log "msiexec 没能启动：$_" }`,
    `Write-Log "msiexec 退出码 $code"`,
    `try { [IO.File]::WriteAllText((Join-Path $dir '${RESULT}'), (ConvertTo-Json @{ version = $ver; code = $code; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() } -Compress)) } catch {}`,
    // 3) 重新打开鱼塘：装好了就是新版本，没装上就还是旧版本
    `if (Test-Path -LiteralPath $exe) { if ($argLine) { Start-Process -FilePath $exe -ArgumentList $argLine } else { Start-Process -FilePath $exe } }`,
  ].join('\r\n');
}

/** Windows 跳板：用隐藏窗口另起一个 PowerShell 跑安装脚本，自己马上退出 */
function trampolineScript(ps1) {
  return `Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ${psq(ps1)} + '"')`;
}

function macScript({ installer, bundle, dir, version, args, pid }) {
  if (!bundle || !bundle.endsWith('.app') || bundle.split('/').length < 3) throw new Error('找不到鱼塘程序的位置');
  const openArgs = (args || []).length ? ' --args ' + args.map(shq).join(' ') : '';
  return [
    `DMG=${shq(installer)}; APP=${shq(bundle)}; DIR=${shq(dir)}; VER=${shq(version)}; PID=${Number(pid) || 0}`,
    `LOG="$DIR/install.log"`,
    `log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }`,
    `log "开始更新到 v$VER：$DMG"`,
    // 1) 等鱼塘退出（最多半分钟）
    `i=0; while [ "$PID" -gt 0 ] && kill -0 "$PID" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.3; i=$((i+1)); done`,
    `sleep 1`,
    // 2) 挂载 DMG，复制出新的 .app，替换旧的；替换失败就把旧的放回去
    `code=1`,
    `MNT=$(mktemp -d /tmp/fishpond-update.XXXXXX)`,
    `if hdiutil attach -nobrowse -noautoopen -noverify -mountpoint "$MNT" "$DMG" >>"$LOG" 2>&1; then`,
    `  SRC=$(find "$MNT" -maxdepth 1 -name '*.app' -print | head -n 1)`,
    `  rm -rf "$APP.updating" "$APP.old"`,
    `  if [ -n "$SRC" ] && ditto "$SRC" "$APP.updating" >>"$LOG" 2>&1; then`,
    `    if mv "$APP" "$APP.old" && mv "$APP.updating" "$APP"; then code=0; rm -rf "$APP.old"`,
    `    else log "替换失败，放回旧版本"; [ -d "$APP" ] || mv "$APP.old" "$APP"; rm -rf "$APP.updating"; fi`,
    `  else log "复制新版本失败"; rm -rf "$APP.updating"; fi`,
    `  hdiutil detach "$MNT" -quiet >>"$LOG" 2>&1 || hdiutil detach "$MNT" -force -quiet >>"$LOG" 2>&1`,
    `else log "挂载安装包失败"; fi`,
    `rmdir "$MNT" 2>/dev/null`,
    `xattr -dr com.apple.quarantine "$APP" 2>/dev/null`,
    `printf '{"version":"%s","code":%d,"at":%s000}\\n' "$VER" "$code" "$(date +%s)" > "$DIR/${RESULT}"`,
    `log "结束 code=$code"`,
    // 3) 重新打开鱼塘；没换成功的话顺便打开安装包，让用户自己拖进「应用程序」
    `open "$APP"${openArgs}`,
    `[ "$code" -eq 0 ] || open "$DMG"`,
    '',
  ].join('\n');
}

// ─────────────────── 小工具 ───────────────────

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
}
function writeJson(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}
function rm(file) { try { fs.rmSync(file, { force: true }); } catch (_) {} }

async function sha512Of(file) {
  const hash = crypto.createHash('sha512');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('base64');
}
async function fileMatches(file, m) {
  try { return fs.statSync(file).size === m.size && (await sha512Of(file)) === m.sha512; } catch (_) { return false; }
}

/** 把 fetch 返回的 body（网页标准的 ReadableStream）变成 Node 流 */
function bodyStream(body) {
  if (typeof body.getReader !== 'function') return Readable.from(body);
  const reader = body.getReader();
  return Readable.from((async function* () {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield Buffer.from(value);
      }
    } finally { try { reader.releaseLock(); } catch (_) {} }
  })());
}

function friendlyError(e) {
  if (!e) return '未知错误';
  if (e.name === 'AbortError' || /aborted/i.test(e.message || '')) return '网络太慢或断开了';
  const msg = String(e.message || e);
  if (/ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|CONNECTION|TIMED_OUT|PROXY)|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg)) return '连不上 GitHub';
  return msg;
}

// ─────────────────── 更新器 ───────────────────

/**
 * options:
 *   currentVersion   当前版本
 *   platform         'win32' | 'darwin'
 *   dir              放安装包的目录（存档目录下的 updates）
 *   feed             自测用的更新地址（可选）
 *   fetch(url, init) 网络请求（Electron 里用 net.fetch，走系统代理）
 *   spawn            child_process.spawn
 *   openPath(file)   Mac 上没法原地替换时，用它打开安装包
 *   supported        这个版本能不能自动更新（打包好的正式版才行）
 *   canInstall       能不能自动安装（见 canReplaceApp）
 *   enabled()        设置里有没有开"自动更新"
 *   exePath / args / pid   用来等鱼塘退出、装完重新打开
 * 事件：change(info, statusChanged)、ready(info)
 */
class Updater extends EventEmitter {
  constructor(o) {
    super();
    this.o = o;
    this.platform = o.platform || process.platform;
    this.current = String(o.currentVersion || '0.0.0');
    this.dir = o.dir;
    this.supported = !!o.supported && !!MANIFEST_NAME[this.platform];
    this.canInstall = this.supported && !!o.canInstall;
    this.urls = urlsFor(o.feed, this.platform);
    this.status = 'idle';     // idle / checking / latest / downloading / ready / installing / error
    this.version = null;      // 新版本号
    this.percent = 0;
    this.error = null;
    this.checkedAt = 0;
    this.busy = null;
    this.timers = [];
    this.lastEmit = 0;
    this.ready = this.supported ? this.loadPending() : null;
    if (this.ready) { this.status = 'ready'; this.version = this.ready.version; }
  }

  get enabled() { return this.supported && (this.o.enabled ? !!this.o.enabled() : true); }

  get info() {
    return {
      supported: this.supported, canInstall: this.canInstall, enabled: this.enabled, current: this.current,
      manual: !this.canInstall && this.platform === 'darwin',   // Mac 上没法原地替换：可以打开安装包让用户自己拖
      status: this.status, version: this.version, percent: this.percent, error: this.error, checkedAt: this.checkedAt,
    };
  }

  set(patch) {
    const prev = this.status;
    Object.assign(this, patch);
    const changed = this.status !== prev;
    const now = Date.now();
    // 下载进度最多半秒报一次
    if (!changed && this.status === 'downloading' && now - this.lastEmit < 500) return;
    this.lastEmit = now;
    this.emit('change', this.info, changed);
  }

  // ───── 定时检查 ─────
  start() {
    if (!this.supported || this.timers.length) return;
    this.timers.push(setTimeout(() => this.tick(true), this.o.firstCheckMs != null ? this.o.firstCheckMs : FIRST_CHECK_MS));
    this.timers.push(setInterval(() => this.tick(false), TICK_MS));
    for (const t of this.timers) if (t.unref) t.unref();
  }
  stop() {
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers = [];
  }
  tick(first) {
    if (!this.enabled) return;
    if (!first && Date.now() - this.checkedAt < CHECK_EVERY_MS) return;
    this.check().catch(() => {});
  }
  /** 设置里开关"自动更新"后调用：刚打开、而且一小时内没查过就马上查一次 */
  refresh() {
    if (this.enabled && Date.now() - this.checkedAt > 3600e3) setTimeout(() => this.tick(true), 2000);
    this.emit('change', this.info, false);
  }

  // ───── 检查 + 下载 ─────
  check({ manual = false } = {}) {
    if (!this.supported) return Promise.resolve(this.info);
    if (!this.busy) this.busy = this.doCheck(manual).finally(() => { this.busy = null; });
    return this.busy;
  }

  async doCheck(manual) {
    if (!this.ready) this.set({ status: 'checking', error: null });
    let m = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), MANIFEST_TIMEOUT_MS);
      try {
        const res = await this.o.fetch(this.urls.manifest, { signal: ctrl.signal, cache: 'no-store' });
        // 404：刚发的新版本安装包还在打包，或者那个版本没有附带更新信息 → 当成没有新版本，过几个小时再看
        if (res.status !== 404) {
          if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`);
          m = readManifest(await res.text(), this.platform);
        }
      } finally { clearTimeout(timer); }
    } catch (e) {
      this.checkedAt = Date.now();
      this.set(this.ready ? { status: 'ready' } : { status: 'error', error: '检查更新失败：' + friendlyError(e) });
      return this.info;
    }
    this.checkedAt = Date.now();
    if (!m || !(compareVersions(m.version, this.current) > 0) || (this.ready && compareVersions(this.ready.version, m.version) >= 0)) {
      this.set(this.ready ? { status: 'ready', error: null } : { status: 'latest', error: null, version: null });
      return this.info;
    }
    await this.download(m);
    return this.info;
  }

  async download(m) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, m.file);
    const part = file + '.part';
    this.set({ status: 'downloading', version: m.version, percent: 0, error: null });
    try {
      if (!(await fileMatches(file, m))) {     // 以前已经下好过的就不用再下
        rm(file);
        await this.fetchToFile(this.urls.asset(m), part, m);
        fs.renameSync(part, file);
      }
      const pending = { version: m.version, file: m.file, size: m.size, sha512: m.sha512, downloadedAt: Date.now(), attempted: false };
      writeJson(path.join(this.dir, PENDING), pending);
      this.ready = pending;
      this.cleanup(m.file);
      this.set({ status: 'ready', version: m.version, percent: 100 });
      this.emit('ready', this.info);
    } catch (e) {
      rm(part);
      this.set(this.ready
        ? { status: 'ready', version: this.ready.version, percent: 100 }
        : { status: 'error', error: '下载新版本失败：' + friendlyError(e) });
    }
  }

  async fetchToFile(url, dest, m) {
    const ctrl = new AbortController();
    let stall = setTimeout(() => ctrl.abort(), STALL_MS);
    const bump = () => { clearTimeout(stall); stall = setTimeout(() => ctrl.abort(), STALL_MS); };
    try {
      const res = await this.o.fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`GitHub 返回 HTTP ${res.status}`);
      const hash = crypto.createHash('sha512');
      let got = 0;
      const meter = new Transform({
        transform: (chunk, _enc, cb) => {
          got += chunk.length;
          if (got > m.size) return cb(new Error('文件比预期的大'));
          hash.update(chunk);
          bump();
          this.set({ percent: Math.min(99, Math.floor((got / m.size) * 100)) });
          cb(null, chunk);
        },
      });
      await pipeline(bodyStream(res.body), meter, fs.createWriteStream(dest));
      if (got !== m.size) throw new Error(`文件不完整（${got} / ${m.size} 字节）`);
      if (hash.digest('base64') !== m.sha512) throw new Error('文件校验没通过');
    } finally { clearTimeout(stall); }
  }

  /** 删掉旧的安装包，只留 keep */
  cleanup(keep) {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (_) { return; }
    for (const n of names) if (n !== keep && !KEEP.has(n)) rm(path.join(this.dir, n));
  }

  /** 启动时读上次下载好的版本；已经装上了（或者文件不见了）就清掉 */
  loadPending() {
    const file = path.join(this.dir, PENDING);
    const p = readJson(file);
    if (!p) return null;
    let m;
    try { m = readManifest(p, this.platform); } catch (_) { rm(file); return null; }
    if (!(compareVersions(m.version, this.current) > 0)) { rm(file); this.cleanup(null); return null; }
    let size = -1;
    try { size = fs.statSync(path.join(this.dir, m.file)).size; } catch (_) {}
    if (size !== m.size) { rm(file); return null; }
    return { ...m, downloadedAt: p.downloadedAt || 0, attempted: !!p.attempted };
  }

  /** 安装脚本留下的结果（读一次就删掉）：{ version, code, ok } */
  takeResult() {
    const file = path.join(this.dir, RESULT);
    const r = readJson(file);
    rm(file);
    if (!r || !r.version) return null;
    const code = Number(r.code);
    return { version: String(r.version), code, ok: code === 0 || code === 3010, at: r.at || 0 };
  }

  /** 开着自动更新、有下载好的新版本、而且这个版本还没自动装过 → 启动时直接装（装失败过就不再自动装，免得每次开机都失败一遍） */
  shouldInstallOnStartup() {
    return this.enabled && this.canInstall && !!this.ready && !this.ready.attempted;
  }

  /**
   * 安装下载好的新版本。返回 { ok, mode }：
   *   mode 'restart' → 安装脚本已经在等鱼塘退出，调用方马上退出程序
   *   mode 'manual'  → Mac 上没法原地替换，已经打开安装包
   */
  async install() {
    if (!this.ready) return { ok: false, reason: 'none', error: '还没有下载好的新版本' };
    if (this.status === 'installing') return { ok: false, reason: 'busy', error: '正在更新' };   // 连点了好几下
    const installer = path.join(this.dir, this.ready.file);
    if (!this.canInstall) {
      if (this.platform === 'darwin' && this.o.openPath) { this.o.openPath(installer); return { ok: true, mode: 'manual' }; }
      return { ok: false, reason: 'unsupported', error: '这个版本不能自动安装' };
    }
    const base = { installer, dir: this.dir, version: this.ready.version, args: this.o.args || [], pid: this.o.pid };
    let launch;
    try {
      if (this.platform === 'win32') {
        // Windows：Node 用 detached 方式起的 PowerShell 没有控制台，会一声不吭地直接退出（退出码 0，脚本根本没跑）；
        // 不用 detached 的话，它又在 Node 的任务对象里，鱼塘一退出就被一起杀掉。
        // 所以分两步：先正常起一个"跳板" PowerShell（有隐藏的控制台），由它 Start-Process 一个隐藏窗口的 PowerShell 跑安装脚本。
        // Node 的任务对象允许孙进程静默脱离，安装脚本就不会跟着鱼塘退出；跳板退出后鱼塘再退出。
        // 安装脚本存成带 BOM 的 UTF-8 文件：PowerShell 5.1 读不带 BOM 的脚本会按 GBK 解析，中文路径会乱。
        const ps1 = path.join(this.dir, INSTALL_PS1);
        fs.writeFileSync(ps1, '\uFEFF' + windowsScript({ ...base, exePath: this.o.exePath }));
        launch = {
          cmd: 'powershell.exe',
          argv: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(trampolineScript(ps1), 'utf16le').toString('base64')],
          opts: { stdio: 'ignore', windowsHide: true, cwd: os.tmpdir() },
          until: 'exit',
        };
      } else {
        launch = {
          cmd: '/bin/sh',
          argv: ['-c', macScript({ ...base, bundle: macBundlePath(this.o.exePath) })],
          opts: { detached: true, stdio: 'ignore', cwd: os.tmpdir() },
          until: 'spawn',
        };
      }
    } catch (e) {
      return { ok: false, reason: 'script', error: e.message };
    }
    // 先记下"这个版本自动装过了"，万一装失败，下次启动不会再自动装一遍
    this.ready.attempted = true;
    try { writeJson(path.join(this.dir, PENDING), this.ready); } catch (_) {}
    this.set({ status: 'installing', error: null });
    const err = await new Promise((resolve) => {
      let child;
      try { child = this.o.spawn(launch.cmd, launch.argv, launch.opts); } catch (e) { return resolve(e); }
      const timer = setTimeout(() => resolve(new Error('启动安装程序超时')), 30e3);
      const done = (e) => { clearTimeout(timer); resolve(e); };
      child.once('error', done);
      if (launch.until === 'spawn') child.once('spawn', () => { if (child.unref) child.unref(); done(null); });
      else child.once('exit', (code) => done(code === 0 ? null : new Error(`跳板进程退出码 ${code}`)));
    });
    if (err) {
      this.set({ status: 'ready', error: '安装程序没能启动：' + err.message });
      return { ok: false, reason: 'spawn', error: err.message };
    }
    return { ok: true, mode: 'restart' };
  }
}

module.exports = {
  Updater, compareVersions, parseVersion, readManifest, urlsFor, canReplaceApp, macBundlePath,
  windowsScript, macScript, trampolineScript, winArg, MANIFEST_NAME, CHECK_EVERY_MS,
};
