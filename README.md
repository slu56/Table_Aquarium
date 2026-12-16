# 🐟 桌面鱼塘

> AI 在干活，你在摸鱼。

一个常驻桌面的小鱼塘挂件：检测到 **Claude Code / Codex** 正在工作时，每累计一段 AI 工作时长就自动钓上一条鱼，养进你的鱼塘。
47 种鱼、6 档稀有度、闪光异色、保底，外加用浮漂显示 Claude 的状态：**需要你 / 做完啦 / 干活中**。

## 快速开始

```bash
npm install
npm start            # 启动（常驻托盘，点托盘图标显示/隐藏鱼塘）
npm run dev          # 开发模式：按 c 立即钓一条，1~6 钓指定稀有度，t 切换风格
npm test             # 概率自测 + Claude 钩子自测（钩子测试只在临时目录里演练，不动真实配置）
npm run gallery      # 重新生成 10 种风格稿 → docs/style-drafts/
npm run sheet        # 生成全部鱼种一览图 → docs/species-sheet.png
```

演示模式（独立的临时存档 + 预置一批鱼）：`npx electron . --demo`

## 玩法

| 机制 | 说明 |
|---|---|
| 钓鱼 | AI 每工作 **5 分钟**（可调 1~30 分钟）钓一条；多个 AI 会话同时工作会加速，每多一个 +50%，最高 ×3 |
| 稀有度 | 普通 55% · 优良 27% · 稀有 12% · 史诗 4.5% · 传说 1.3% · 神话 0.2%，档位内再按权重分配 |
| 闪光 | 任何鱼都有 1/80 的概率是异色闪光个体 |
| 保底 | 连续 50 条没出史诗及以上，下一条必出 |
| 体长 | 每条鱼体长随机，偏向小号；前 10% 是"巨物" |
| 鱼塘 / 鱼篓 | 鱼塘最多养 15 条（可调 3~30）。满了以后钓到**更高级**的鱼，会自动把塘里最普通的那条换进鱼篓；不比塘里的鱼高级就直接进鱼篓。可在"我的鱼"里手动调换、放生 |
| 互动 | 右键切换 **喂鱼模式**（点水面撒鱼食，点鱼会吓跑它，河豚会鼓起来）和 **钓鱼模式**（点一条鱼把它钓上来，或点水面下钩等附近的鱼来咬）；钓上来后可以放回去 / 放进鱼篓 / 放生。右键菜单里也能直接"钓起这条"、换风格 |
| 会话鱼 | 每个正在干活的 AI 会话会"附身"到你鱼塘里的一条鱼上（优先挑最稀有的），鱼下面挂着项目名牌，头上间歇冒气泡说明在干什么 |

按默认设置，每天 AI 工作 6 小时大约 1 天出一条传说、7 天出一条神话。

## Claude 状态提醒

在 **设置 → Claude 状态提醒** 里点"一键安装"，会往 `~/.claude/settings.json` 追加 9 个 **async** 钩子：

- `UserPromptSubmit` / `PreToolUse` / `PostToolUse` → 干活中（气泡里显示"运行：Run tests""编辑 pond.js"这样的动作）
- `PermissionRequest` / `Elicitation` → **需要你**（代班的鱼游到状态条下面扭来扭去，其他鱼围过去，鱼塘被隐藏时会自动弹出）
- `Stop` → **做完啦**（撒花，3 分钟内顶部状态条变绿）
- `StopFailure` → 出错了；`SessionEnd` → 移除

钩子脚本会被复制到 `~/.desktop-fish-pond/fishpond-hook.js`，只把事件类型、会话 id、项目目录名、工具名和简短的动作摘要（Claude 写的命令说明或命令前两个词、文件名）写进 `~/.desktop-fish-pond/events.jsonl`，**不记录提示词、完整命令和代码**。
安装前会备份为 `settings.json.fishpond-backup`，不会动已有的其他钩子；"卸载"会把配置恢复原样。新开的 Claude 会话生效。

## AI 工作检测原理

不需要任何配置：Claude Code 和 Codex 工作时会持续写本地会话记录——

- Claude Code：`~/.claude/projects/<项目>/<会话>.jsonl`
- Codex：`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`

鱼塘只看这些文件的**修改时间**（不读内容）：某个会话文件在最近 60 秒内被写过，就算这个 AI 正在工作。
用 `fs.watch` 递归监听（Windows 原生通知），外加每分钟一次兜底扫描。其他 AI 工具可以在设置里添加自定义监控目录。

## 风格

10 种鱼塘风格可以在 **图鉴窗口 → 风格** 里实时切换（托盘菜单也可以）：

![风格总览](docs/style-drafts/overview.png)

## 目录结构

```
src/
  main/
    main.js           Electron 主进程：窗口、托盘、IPC、设置、演示/截图工具
    monitor.js        AI 活动检测（会话文件修改时间）
    game.js           钓鱼逻辑：进度累计、抽鱼、鱼塘/鱼篓
    store.js          存档（JSON，原子写入 + 备份）
    claude-status.js  Claude 钩子安装/卸载 + 会话状态跟踪
    preload.js        暴露给页面的有限 API
  hooks/
    fishpond-hook.js  Claude Code 钩子脚本（异步追加事件）
  shared/
    fish-data.js      47 种鱼 + 稀有度 + 抽卡算法（主进程和页面共用）
  renderer/
    fish-render.js    程序化画鱼（预渲染贴图，每帧只旋转/摆尾）
    themes.js         10 种鱼塘风格
    pond.*            桌面鱼塘窗口
    panel.*           图鉴 / 我的鱼 / 风格 / 统计 / 设置
scripts/              图标生成、测试、风格稿/鱼种图生成、CPU 测量
docs/style-drafts/    10 种风格稿
```

## 性能

透明悬浮窗在 Windows 上每一帧都要整窗回读，所以做了这些取舍：

- 鱼预渲染成贴图，每帧只做旋转和摆尾；场景背景只画一次
- 用定时器按 20 帧驱动（不用 `requestAnimationFrame`，也不用无限循环的 CSS 动画——它们会按屏幕刷新率重绘整窗）
- 默认关闭硬件加速（透明窗口下软件渲染实测更省），设置里可以打开

实测（20 核机器，27 条鱼）：从最初写实版的 ~118% 单核降到 ~15–20% 单核（约占整机 1%）。`scripts/measure-cpu.ps1` 可以复测。

## 存档

`%APPDATA%/桌面鱼塘/save.json`（设置页底部有路径）。
