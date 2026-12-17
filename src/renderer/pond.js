// 鱼塘窗口：主题化的场景 + 鱼群 AI + Claude 状态浮漂 + 交互
(() => {
  'use strict';
  const FD = window.FishData, FR = window.FishRender, TH = window.PondThemes, api = window.pond;
  const canvas = document.getElementById('scene');
  const overlay = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');
  const octx = overlay.getContext('2d');
  const $ = (id) => document.getElementById(id);
  const TAU = Math.PI * 2;
  const TOP = 30;                                 // 顶部状态栏高度
  const Q = new URLSearchParams(location.search);
  const FPS_OVERRIDE = Number(Q.get('fps')) || 0;
  const THEME_OVERRIDE = Q.get('theme');
  const GALLERY = Q.has('gallery');               // 生成风格预览图时使用：窗口隐藏也照常渲染

  let theme = TH.getTheme(THEME_OVERRIDE || 'cream');
  let W = 0, H = 0, DPR = 1, RD = 1, RES = 2, S = 1;
  let P = null;                                   // 鱼塘几何 + 工具（给主题用）
  let layers = {}, pads = [], clipPath = null;
  let actors = [], foods = [], ripples = [], particles = [], bubbles = [];
  let agents = [];
  let mode = 'feed';          // feed 喂鱼 / fish 钓鱼
  let rod = null;             // 正在进行的钓鱼动作
  let state = null;
  let prog = { progress: 0, interval: 300, multiplier: 0, ratio: 0, monitor: { active: false, sources: {} } };
  let progAt = performance.now();
  let time = 0, last = performance.now(), lastHud = 0, overlayDirty = true;
  const mouse = { x: -1, y: -1 };
  let ignoring = null;
  let hoverTimer = null;
  const fps = () => FPS_OVERRIDE || (state && state.settings.fps) || 20;

  // ───────────────────── 几何 ─────────────────────
  function insidePond(x, y, margin) {
    const dx = (x - P.cx) / P.rx, dy = (y - P.cy) / P.ry;
    return Math.hypot(dx, dy) < P.R(Math.atan2(dy, dx)) - (margin || 0);
  }
  function randomPoint(margin) {
    for (let i = 0; i < 60; i++) {
      const x = P.cx + (Math.random() * 2 - 1) * P.rx, y = P.cy + (Math.random() * 2 - 1) * P.ry;
      if (insidePond(x, y, margin)) return { x, y };
    }
    return { x: P.cx, y: P.cy };
  }
  function seeded(seed) {
    let a = seed;
    return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  function makeP() {
    const [mx, mt, mb] = theme.margin;
    const R = theme.shape;
    const top = TOP + mt * S, bottom = H - mb * S;
    const p = {
      W, H, S, RD, cache: {},
      cx: W / 2, cy: (top + bottom) / 2, rx: W / 2 - mx * S, ry: (bottom - top) / 2, R,
      point(th, d) { const r = R(th) * d; return { x: p.cx + Math.cos(th) * p.rx * r, y: p.cy + Math.sin(th) * p.ry * r }; },
      ring(off) {
        const path = new Path2D();
        for (let k = 0; k <= 160; k++) {
          const th = k / 160 * TAU, r = R(th);
          const x = p.cx + Math.cos(th) * (p.rx * r + off), y = p.cy + Math.sin(th) * (p.ry * r + off);
          k ? path.lineTo(x, y) : path.moveTo(x, y);
        }
        path.closePath();
        return path;
      },
      rnd: seeded,
      // 离屏小画布：尺寸按 CSS 像素给，内部按渲染分辨率放大
      sprite(w, h, fn) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.ceil(w * RD)); c.height = Math.max(1, Math.ceil(h * RD));
        const g = c.getContext('2d');
        g.scale(RD, RD);
        fn(g);
        return c;
      },
    };
    p.path = p.ring(0);
    return p;
  }

  function resize() {
    DPR = window.devicePixelRatio || 1;
    W = window.innerWidth; H = window.innerHeight;
    RD = theme.pixel ? 1 / theme.pixel : DPR;          // 场景渲染分辨率（像素风会故意降低）
    RES = theme.pixel ? 1 / theme.pixel : DPR * 1.25;   // 鱼贴图分辨率
    canvas.width = Math.round(W * RD); canvas.height = Math.round(H * RD);
    canvas.style.imageRendering = theme.pixel ? 'pixelated' : 'auto';
    overlay.width = Math.round(W * DPR); overlay.height = Math.round(H * DPR);
    S = Math.min(W / 480, H / 340);
    document.body.classList.toggle('small', W < 420);
    document.body.classList.toggle('tiny', W < 330);
    P = makeP();
    clipPath = theme.clip ? theme.clip(P) : P.path;
    buildLayers();
    for (const a of actors) {
      FR.setStyle(a.fish, theme.fish);
      FR.setLength(a.fish, fishLen(a.sp, a.rec.size));
      a.base = baseSpeed(a);
      if (!insidePond(a.fish.x, a.fish.y, 0.1)) Object.assign(a.fish, randomPoint(0.2));
      a.target = randomPoint(0.16);
    }
    for (const ss of sessions.values()) ss.float = null;
    syncSessions();
    applyHud();
  }

  function buildLayers() {
    const layer = (fn) => {
      if (!fn) return null;
      const c = document.createElement('canvas');
      c.width = canvas.width; c.height = canvas.height;
      const g = c.getContext('2d');
      g.scale(RD, RD);
      fn.call(theme, g, P);
      return c;
    };
    layers = { bg: layer(theme.background), surface: layer(theme.surface), top: layer(theme.top) };
    pads = theme.pads ? theme.pads(P) : [];
  }

  function applyTheme(id) {
    const t = TH.getTheme(THEME_OVERRIDE || id);
    if (t === theme && P) return;
    theme = t;
    document.body.dataset.theme = theme.id;
    resize();
  }

  function applyHud() {
    const h = theme.hud || {};
    const st = document.body.style;
    st.setProperty('--pill-bg', h.bg || '#fff');
    st.setProperty('--pill-border', h.border || '#cdeff2');
    st.setProperty('--pill-text', h.text || '#3d5a63');
    st.setProperty('--pill-strong', h.strong || '#4a8a93');
    st.setProperty('--bar-bg', h.bar || '#e3f3f5');
    st.setProperty('--hud-font', h.font || '"Microsoft YaHei UI", "PingFang SC", "Segoe UI", sans-serif');
    st.setProperty('--hud-radius', h.radius || '12px');
    st.setProperty('--done-bg', h.doneBg || '#effcf4');
    st.setProperty('--need-bg', h.needBg || '#fff0f2');
    // 菜单用不透明的底色（把状态条底色的透明度去掉）
    const m = /rgba?\(([^)]+)\)/.exec(h.bg || '');
    st.setProperty('--menu-bg', m ? `rgb(${m[1].split(',').slice(0, 3).join(',')})` : (h.bg || '#ffffff'));
  }

  // ───────────────────── 鱼群 ─────────────────────
  const fishLen = (sp, size) => FR.lengthPx(sp, size, S) * (theme.fishScale || 1);
  function baseSpeed(a) { return Math.max(8 * S, a.fish.L * 0.55 * (a.sp.swim.speed || 1)); }

  function makeActor(rec, opt) {
    const sp = FD.SPECIES_MAP[rec.speciesId];
    if (!sp) return null;
    opt = opt || {};
    const fish = FR.createFish(rec, fishLen(sp, rec.size), theme.fish);
    const p = opt.at || randomPoint(0.2);
    fish.x = p.x; fish.y = p.y; fish.angle = Math.random() * TAU;
    const a = {
      rec, sp, fish, speed: 0, target: randomPoint(0.16),
      retarget: time + 2 + Math.random() * 6, depth: Math.random(), burst: opt.splash ? 1.5 : 0,
      grow: opt.splash ? 0.2 : 1, flee: 0, puffT: 0, flip: 0, nextFlip: time + 8 + Math.random() * 20,
      nextBubble: time + 3 + Math.random() * 12, gather: Math.random() < 0.65,
    };
    a.base = baseSpeed(a);
    a.speed = a.base;
    if (sp.tier === 'mythic' || sp.tier === 'legendary') a.depth *= 0.4;
    return a;
  }

  function syncActors() {
    if (!state) return;
    const want = state.fish.filter((f) => f.inPond);
    const have = new Map(actors.map((a) => [a.rec.uid, a]));
    const next = [];
    const offstage = rod && rod.target && !actors.includes(rod.target) ? rod.target : null;   // 正被钓出水面、在卡片上展示的鱼
    for (const f of want) {
      const a = have.get(f.uid);
      if (a) { a.rec = f; next.push(a); continue; }
      if (offstage && offstage.rec.uid === f.uid) { offstage.rec = f; continue; }
      const swapped = justSwapped === f.uid && P;
      const at = swapped ? randomPoint(0.3) : undefined;
      const n = makeActor(f, swapped ? { at, splash: true } : undefined);
      if (!n) continue;
      if (swapped) { n.depth = 0; splash(at.x, at.y, FD.TIER_MAP[n.sp.tier].color, false); justSwapped = null; }
      next.push(n);
    }
    actors = next;
    if (P) assignFish();
    updateCount();
  }

  const wrap = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

  // 干活的鱼之间至少隔开这么远（CSS 像素，椭圆：横向 / 纵向）
  const SEP_X = 125, SEP_Y = 62;
  /** 给干活的鱼挑目的地：随机试几个点，选离其他干活的鱼（现在的位置和要去的地方）最远的 */
  function spreadPoint(a) {
    let best = null, bestD = -1;
    for (let k = 0; k < 8; k++) {
      const p = randomPoint(0.16);
      let dmin = Infinity;
      for (const b of actors) {
        if (b === a || !b.session) continue;
        dmin = Math.min(dmin,
          Math.hypot((p.x - b.fish.x) / (SEP_X * S), (p.y - b.fish.y) / (SEP_Y * S)),
          b.target ? Math.hypot((p.x - b.target.x) / (SEP_X * S), (p.y - b.target.y) / (SEP_Y * S)) : Infinity);
      }
      if (dmin > bestD) { bestD = dmin; best = p; }
    }
    return best || randomPoint(0.16);
  }

  function updateActor(a, dt, lure) {
    const sw = a.sp.swim, fish = a.fish, ss = a.session;
    let mul = 1;
    let food = null, best = Math.max(P.rx, P.ry) * 0.75;
    for (const f of foods) { const d = Math.hypot(f.x - fish.x, f.y - fish.y); if (d < best) { best = d; food = f; } }
    if (a.hooking && rod && rod.phase === 'wait') {          // 被鱼钩吸引，游过去咬钩
      a.target = { x: rod.x, y: rod.y }; mul = 1.4;
    } else if (ss && ss.state === 'needs_you') {            // 会话需要你：游到状态条下面扭来扭去
      a.target = { x: P.cx + (ss.h - 0.5) * P.rx * 0.5, y: P.cy - P.ry * 0.5 };
      if (Math.hypot(a.target.x - fish.x, a.target.y - fish.y) < fish.L * 0.8) { mul = 0.15; fish.angle += Math.sin(time * 10) * dt * 5; fish.phase += dt * 6; } else mul = 1.9;
    } else if (food && sw.mode !== 'lazy') {
      a.target = food; mul = 1.8;
      if (best < Math.max(4, fish.L * 0.4)) {
        foods.splice(foods.indexOf(food), 1);
        ripples.push({ x: food.x, y: food.y, r: 2, max: 10 * S, t: 0, life: 0.7 });
        a.burst = 0.6; a.retarget = time + 1;
      }
    } else if (lure && lure !== fish && a.gather && !ss && sw.mode !== 'lazy') {
      if (!a.lureOff || time > a.retarget) {
        const ang = Math.random() * TAU, r = (16 + Math.random() * 18) * S;
        a.lureOff = { x: Math.cos(ang) * r, y: Math.sin(ang) * r * 0.8 };
        a.retarget = time + 1.5 + Math.random() * 2.5;
      }
      a.target = { x: lure.x + a.lureOff.x, y: lure.y + a.lureOff.y };
      mul = 1.25;
    } else if (time > a.retarget || Math.hypot(a.target.x - fish.x, a.target.y - fish.y) < fish.L * 0.6) {
      a.target = ss ? spreadPoint(a) : randomPoint(0.16);
      a.retarget = time + (sw.mode === 'lazy' ? 15 + Math.random() * 20 : sw.mode === 'glide' ? 5 + Math.random() * 6 : 3 + Math.random() * 6);
      a.lureOff = null;
    }
    if (ss && (ss.state === 'done' || ss.state === 'waiting')) mul *= 0.5;
    if (a.flee > 0) { a.flee -= dt; mul = Math.max(mul, 2.6); }
    if (sw.mode === 'dart' && Math.random() < dt * 0.25) a.burst = 1;
    a.burst = Math.max(0, a.burst - dt * 1.2);
    mul *= 1 + a.burst * 1.6;
    if (sw.mode === 'jitter') fish.angle += (Math.random() - 0.5) * dt * 7;
    if (sw.mode === 'lazy') { mul *= 0.35; if (time > a.nextFlip) { a.flip = 1.3; a.nextFlip = time + 18 + Math.random() * 25; } }

    // 干活的鱼（挂着名牌和气泡）互相让开，免得字叠在一起：名牌和气泡都是横着的，所以横向要让得更远
    let want = Math.atan2(a.target.y - fish.y, a.target.x - fish.x);
    if (ss && !a.hooking) {
      let ax = 0, ay = 0;
      for (const b of actors) {
        if (b === a || !b.session || b.hooking || b.appearAt) continue;
        const dx = (fish.x - b.fish.x) / (SEP_X * S), dy = (fish.y - b.fish.y) / (SEP_Y * S);
        const d = Math.hypot(dx, dy);
        if (d < 1) { const k = d > 1e-3 ? (1 - d) / d : 1; ax += (d > 1e-3 ? dx : Math.random() - 0.5) * k; ay += (d > 1e-3 ? dy : Math.random() - 0.5) * k; }
      }
      if (ax || ay) {
        const tx = a.target.x - fish.x, ty = a.target.y - fish.y, tl = Math.hypot(tx, ty) || 1;
        want = Math.atan2(ty / tl + ay * 2.5, tx / tl + ax * 2.5);
        mul = Math.max(mul, 1.3);
        if (Math.hypot(ax, ay) > 0.6) a.retarget = Math.min(a.retarget, time + 0.5);   // 挤得太近：尽快换个远一点的目的地
      }
    }
    const turn = (sw.mode === 'glide' ? 1.2 : 2.4) * (1 + a.burst);
    fish.angle += Math.max(-turn * dt, Math.min(turn * dt, wrap(want - fish.angle)));
    const look = fish.L * 0.9;
    if (!insidePond(fish.x + Math.cos(fish.angle) * look, fish.y + Math.sin(fish.angle) * look, 0.1)) {
      const back = Math.atan2(P.cy - fish.y, P.cx - fish.x);
      fish.angle += Math.max(-3.4 * dt, Math.min(3.4 * dt, wrap(back - fish.angle)));
    }
    if (a.flip > 0) { a.flip -= dt; fish.angle += dt * 5; mul = 0.2; }

    a.speed += (a.base * mul - a.speed) * Math.min(1, dt * 2.5);
    fish.x += Math.cos(fish.angle) * a.speed * dt;
    fish.y += Math.sin(fish.angle) * a.speed * dt;
    if (!insidePond(fish.x, fish.y, 0.04)) { fish.x += (P.cx - fish.x) * 0.05; fish.y += (P.cy - fish.y) * 0.05; }
    fish.phase += dt * (3 + (a.speed / fish.L) * 7);
    fish.wag = a.flip > 0 ? 2 : 0.6 + 0.4 * Math.min(1.6, a.speed / a.base);
    if (a.puffT > 0) a.puffT -= dt;
    fish.puff += ((a.puffT > 0 ? 1 : 0) - fish.puff) * Math.min(1, dt * 4);
    if (a.grow < 1) a.grow = Math.min(1, a.grow + dt * 1.4);
    if (time > a.nextBubble) {
      a.nextBubble = time + 6 + Math.random() * 16;
      bubbles.push({ x: fish.x + Math.cos(fish.angle) * fish.L * 0.55, y: fish.y + Math.sin(fish.angle) * fish.L * 0.55, t: 0, life: 1.6, r: (1.5 + Math.random()) * S });
    }
  }

  // ───────────────────── 会话：每个干活的 AI 会话"附身"到你鱼塘里的一条鱼上 ─────────────────────
  const AGENT_TEXT = { needs_you: '需要你', done: '做完啦 ✓', waiting: '等你回复', error: '出错了', working: '干活中' };
  const AGENT_COLOR = { needs_you: '#ff5d7a', done: '#3cc98a', waiting: '#5aa9ff', error: '#ff9f43', working: '#9ab3ba' };
  const SRC_NAME = { claude: 'Claude', codex: 'Codex' };
  const hexA = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  const FLOAT_SLOTS = [-0.75, -2.4, 0.55, 2.55, -1.57, 1.57];
  let sessions = new Map();   // 会话 id → { ag, actor | float, state, … }

  const hashId = (str) => { let h = 7; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return Math.abs(h) || 1; };
  const gradeOf = (a) => FD.tierRank(a.sp.tier) * 10 + (a.rec.shiny ? 5 : 0);
  /** 会话对应的"身体"：附身的鱼，或者鱼不够时的小浮漂 */
  const bodyOf = (s) => s.actor ? s.actor.fish : s.float;

  /** 给还没有鱼的会话分配一条：优先挑最稀有、最大的、还没被占用的鱼 */
  function assignFish() {
    for (const s of sessions.values()) if (s.actor && !actors.includes(s.actor)) { s.actor.session = null; s.actor = null; }
    const free = actors.filter((a) => !a.session && !a.hooking).sort((p, q) => gradeOf(q) - gradeOf(p) || q.rec.size - p.rec.size);
    const usedSlots = new Set([...sessions.values()].filter((s) => s.float).map((s) => s.float.slot));
    for (const s of sessions.values()) {
      if (s.actor) continue;
      const a = free.shift();
      if (a) {
        s.actor = a; a.session = s; s.float = null;
        if (a.depth0 == null) a.depth0 = a.depth;
        a.depth = 0;
        ripples.push({ x: a.fish.x, y: a.fish.y, r: 3, max: 22 * S, t: 0, life: 1 });
        s.bubbleUntil = time + 5;
      } else if (!s.float) {
        const slot = FLOAT_SLOTS.findIndex((_, i) => !usedSlots.has(i));
        usedSlots.add(slot);
        const p = P.point(FLOAT_SLOTS[Math.max(0, slot)], 0.55);
        s.float = { slot, x: p.x, y: p.y, L: 14 * S, angle: 0, bx: p.x, by: p.y };
      }
    }
  }

  function releaseActor(s) {
    if (!s.actor) return;
    s.actor.session = null;
    if (s.actor.depth0 != null) { s.actor.depth = s.actor.depth0; s.actor.depth0 = null; }
    s.actor = null;
  }

  function syncSessions() {
    if (!P) return;
    const show = !state || state.settings.showAgents !== false;
    const list = show ? agents : [];
    const seen = new Set(), changed = [];
    for (const ag of list) {
      seen.add(ag.id);
      let s = sessions.get(ag.id);
      if (!s) {
        s = { ag, actor: null, float: null, state: null, changed: time, bubbleUntil: time + 5, nextBubble: time + 12 + Math.random() * 4, h: hashId(ag.id) % 1000 / 1000 };
        sessions.set(ag.id, s);
      }
      if (s.state !== ag.state) { changed.push([s, s.state, ag.state]); s.state = ag.state; s.changed = time; s.bubbleUntil = time + 6; }
      if ((ag.action || '') !== (s.ag.action || '')) s.bubbleUntil = Math.max(s.bubbleUntil, time + 4.5);
      s.ag = ag;
    }
    for (const [id, s] of sessions) if (!seen.has(id)) { releaseActor(s); sessions.delete(id); }
    // 同一个项目有好几个会话时，名字后面加编号区分
    const byName = new Map();
    for (const ss of sessions.values()) {
      const n = ss.ag.project || SRC_NAME[ss.ag.src] || 'AI';
      const k = (byName.get(n) || 0) + 1; byName.set(n, k);
      ss.label = k > 1 ? `${n} #${k}` : n;
    }
    assignFish();
    for (const [s, prev, cur] of changed) {
      const b = bodyOf(s);
      if (!b) continue;
      if (cur === 'done' && prev) celebrate(b);
      if (cur === 'needs_you') for (let k = 0; k < 3; k++) ripples.push({ x: b.x, y: b.y, r: 3, max: 26 * S, t: -k * 0.25, life: 1.1 });
    }
    overlayDirty = true;
    renderStatus();
  }

  function celebrate(f) {
    ripples.push({ x: f.x, y: f.y, r: 3, max: 30 * S, t: 0, life: 1.2 });
    const cols = ['#ffd166', '#ff8fab', '#7bdff2', '#b2f7ef', '#cdb4db'];
    for (let i = 0; i < 18; i++) {
      const ang = Math.random() * TAU, v = (30 + Math.random() * 50) * S;
      particles.push({ x: f.x, y: f.y - 6 * S, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v - 20 * S, life: 0.9 + Math.random() * 0.6, t: 0, size: (1.5 + Math.random() * 1.5) * S, color: cols[i % cols.length], star: i % 3 === 0 });
    }
    for (const a of actors) if (!a.session && Math.hypot(a.fish.x - f.x, a.fish.y - f.y) < 70 * S) { a.burst = 1.2; a.target = randomPoint(0.2); }
  }

  /** 每帧：定时冒气泡、浮漂上下浮动 */
  function updateSessions() {
    for (const s of sessions.values()) {
      if (s.state === 'working' && time > s.nextBubble) { s.bubbleUntil = time + 4; s.nextBubble = time + 10 + Math.random() * 6; }
      if (s.float) {
        s.float.y = s.float.by + Math.sin(time * 2 + s.h * 6) * 1.2 * S;
        s.float.x = s.float.bx + (s.state === 'needs_you' ? Math.sin(time * 22) * 1.6 * S : 0);
      }
    }
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
    g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
    g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
  }

  function bubbleText(s) {
    const ag = s.ag, st = s.state, name = s.label || ag.project || SRC_NAME[ag.src] || 'AI';
    if (st === 'needs_you') return `${name} 需要你${ag.message ? ' · ' + ag.message : ''}`;
    if (st === 'done') return `${name} 做完啦 ✓`;
    if (st === 'error') return `${name} 出错了`;
    if (st === 'waiting') return `${name} 等你回复`;
    return `${name} · ${ag.action || '干活中' + '.'.repeat(1 + Math.floor(time * 2) % 3)}`;
  }

  function fitText(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (g.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1; }
    return text.slice(0, lo) + '…';
  }

  const PRI = { needs_you: 0, error: 1, done: 2, waiting: 3, working: 4 };
  function drawSessionsOverlay(g) {
    const placed = [];
    const list = [...sessions.values()].filter((s) => bodyOf(s) && !(s.actor && s.actor.hooking)).sort((a, b) => (PRI[a.state] ?? 5) - (PRI[b.state] ?? 5));
    for (const s of list) if (s.float) drawFloat(g, s);
    for (const s of list) drawSessionBubble(g, s, placed);
    for (const s of list) drawNameTag(g, s, placed);
  }

  function drawFloat(g, s) {
    const f = s.float, r = 6 * S, need = s.state === 'needs_you';
    if ((need && (time * 2) % 1 < 0.06) || (!need && (time * 0.5 + s.h) % 1 < 0.025)) ripples.push({ x: f.bx, y: f.by, r, max: (need ? 24 : 14) * S, t: 0, life: 1 });
    g.save();
    g.beginPath(); g.arc(f.x, f.y, r, 0, TAU); g.clip();
    g.fillStyle = '#ffffff'; g.fillRect(f.x - r, f.y - r, r * 2, r * 2);
    g.fillStyle = need ? '#ff3d62' : '#ff6b6b'; g.fillRect(f.x - r, f.y - r, r * 2, r);
    g.restore();
    g.lineWidth = 1.5 * S; g.strokeStyle = '#8a3d45'; g.beginPath(); g.arc(f.x, f.y, r, 0, TAU); g.stroke();
    g.fillStyle = '#ffd166'; g.beginPath(); g.arc(f.x, f.y, r * 0.3, 0, TAU); g.fill();
  }

  function drawSessionBubble(g, s, placed) {
    const st = s.state, f = bodyOf(s);
    const sticky = st === 'needs_you' || st === 'done' || st === 'error';
    const a = sticky ? 1 : Math.max(0, Math.min(1, (s.bubbleUntil - time) / 0.4));
    s.hitBubble = null;
    if (a <= 0.01) return;
    g.save();
    g.globalAlpha = a;
    g.font = `bold ${Math.round(11 * Math.max(0.9, S))}px "Microsoft YaHei UI", sans-serif`;
    const text = fitText(g, bubbleText(s), Math.min(W * 0.62, 240 * S));
    const tw = g.measureText(text).width;
    const bw = tw + 14 * S, bh = 18 * S;
    let bx = f.x - bw / 2, by = f.y - f.L * 0.5 - bh - 7 * S;
    if (st === 'needs_you') by -= Math.abs(Math.sin(time * 6)) * 2 * S;
    let below = false;
    if (by < TOP + 2) { by = f.y + f.L * 0.5 + 18 * S; below = true; }
    bx = Math.max(4, Math.min(W - bw - 4, bx));
    const hits = (y) => placed.some((r) => bx < r.x1 + 3 && bx + bw > r.x0 - 3 && y < r.y1 + 3 && y + bh > r.y0 - 3);
    if (hits(by)) for (const k of [-1, 1, -2, 2, -3, 3]) { const y = by + k * (bh + 4 * S); if (y >= TOP + 2 && y + bh <= H - 2 && !hits(y)) { by = y; break; } }
    placed.push({ x0: bx, x1: bx + bw, y0: by, y1: by + bh });
    // 半透明气泡：能透过去看到下面的鱼；文字描一圈边，压在鱼身上也看得清
    const col = AGENT_COLOR[st] || '#9ab3ba';
    const plain = st === 'working' || st === 'waiting';
    const fill = plain ? 'rgba(255,255,255,0.55)' : hexA(col, 0.72);
    const px = Math.max(bx + 8 * S, Math.min(bx + bw - 8 * S, f.x));
    roundRect(g, bx, by, bw, bh, bh / 2);
    if (below) { g.moveTo(px - 4 * S, by + 0.5); g.lineTo(px, by - 4 * S); g.lineTo(px + 4 * S, by + 0.5); }
    else { g.moveTo(px - 4 * S, by + bh - 0.5); g.lineTo(px, by + bh + 4 * S); g.lineTo(px + 4 * S, by + bh - 0.5); }
    g.closePath();
    g.fillStyle = fill; g.fill();                  // 气泡和小尖角一次填充，重叠处不会叠出一道深色
    roundRect(g, bx, by, bw, bh, bh / 2);
    g.lineWidth = 1.2 * S; g.strokeStyle = plain ? (st === 'waiting' ? 'rgba(169,207,255,0.7)' : 'rgba(207,227,230,0.7)') : 'rgba(255,255,255,0.55)'; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.lineWidth = 3 * S; g.strokeStyle = plain ? 'rgba(255,255,255,0.8)' : hexA(col, 0.9);
    g.strokeText(text, bx + bw / 2, by + bh / 2 + 0.5);
    g.fillStyle = plain ? (st === 'waiting' ? '#3d7fd6' : '#4f6f77') : '#ffffff';
    g.fillText(text, bx + bw / 2, by + bh / 2 + 0.5);
    g.restore();
    s.hitBubble = { x0: bx, x1: bx + bw, y0: by, y1: by + bh };
  }

  /** 一直显示的小名牌：这条鱼在替哪个会话干活 */
  function drawNameTag(g, s, placed) {
    const f = bodyOf(s);
    g.save();
    g.font = `${Math.round(9.5 * Math.max(0.9, S))}px "Microsoft YaHei UI", sans-serif`;
    const icon = s.ag.src === 'codex' ? '⚙ ' : '✦ ';
    const text = icon + fitText(g, s.label || s.ag.project || SRC_NAME[s.ag.src] || 'AI', 90 * S);
    const tw = g.measureText(text).width, bw = tw + 10 * S, bh = 14 * S;
    const bx = Math.max(3, Math.min(W - bw - 3, f.x - bw / 2)), by = Math.min(H - bh - 3, f.y + f.L * 0.42 + 4 * S);
    if (placed.some((r) => bx < r.x1 && bx + bw > r.x0 && by < r.y1 && by + bh > r.y0)) { g.restore(); return; }
    roundRect(g, bx, by, bw, bh, bh / 2);
    const solid = s.state === 'needs_you' || s.state === 'done';
    g.fillStyle = s.state === 'needs_you' ? 'rgba(255,93,122,0.75)' : s.state === 'done' ? 'rgba(60,201,138,0.75)' : 'rgba(255,255,255,0.5)';
    g.fill();
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    if (!solid) { g.lineWidth = 2.5 * S; g.strokeStyle = 'rgba(255,255,255,0.75)'; g.strokeText(text, bx + bw / 2, by + bh / 2 + 0.5); }
    g.fillStyle = solid ? '#ffffff' : (s.ag.src === 'codex' ? '#2f8f86' : '#c8633e');
    g.fillText(text, bx + bw / 2, by + bh / 2 + 0.5);
    g.restore();
    s.hitTag = { x0: bx, x1: bx + bw, y0: by, y1: by + bh };
  }

  // ───────────────────── 特效 ─────────────────────
  function splash(x, y, color, big) {
    ripples.push({ x, y, r: 3, max: (big ? 44 : 28) * S, t: 0, life: 1.3 });
    ripples.push({ x, y, r: 1, max: (big ? 28 : 16) * S, t: -0.25, life: 1.1 });
    const n = big ? 26 : 12;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, v = (30 + Math.random() * (big ? 80 : 45)) * S;
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.6 + Math.random() * (big ? 1 : 0.5), t: 0, size: (1.5 + Math.random() * 1.8) * S, color: i % 3 === 0 && color ? color : '#ffffff', star: big && i % 2 === 0 });
    }
  }

  function drawWaterFx(dt) {
    const rc = theme.ripple || '255,255,255';
    ctx.lineWidth = 1.6 * S;
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i];
      r.t += dt;
      if (r.t >= r.life) { ripples.splice(i, 1); continue; }
      if (r.t < 0) continue;
      const k = r.t / r.life, rr = r.r + (r.max - r.r) * k;
      ctx.strokeStyle = `rgba(${rc},${0.8 * (1 - k)})`;
      ctx.beginPath(); ctx.ellipse(r.x, r.y, rr, rr * 0.85, 0, 0, TAU); ctx.stroke();
    }
    for (let i = bubbles.length - 1; i >= 0; i--) {
      const b = bubbles[i];
      b.t += dt;
      if (b.t >= b.life) { bubbles.splice(i, 1); continue; }
      const k = b.t / b.life;
      ctx.strokeStyle = `rgba(${rc},${0.9 * (1 - k * k)})`; ctx.lineWidth = 1.1 * S;
      ctx.beginPath(); ctx.arc(b.x, b.y - k * 3 * S, b.r * (0.6 + k), 0, TAU); ctx.stroke();
    }
    for (const f of foods) {
      f.t += dt;
      ctx.globalAlpha = Math.min(1, (f.life - f.t) / 2);
      ctx.fillStyle = '#d99a5b'; ctx.beginPath(); ctx.arc(f.x, f.y, 2.6 * S, 0, TAU); ctx.fill();
      ctx.fillStyle = '#ffe2b8'; ctx.beginPath(); ctx.arc(f.x - 0.8 * S, f.y - 0.8 * S, 1 * S, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    }
    foods = foods.filter((f) => f.t < f.life);
  }

  function drawParticles(g, dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.t += dt;
      if (p.t >= p.life) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.93; p.vy *= 0.93;
      g.globalAlpha = 1 - p.t / p.life;
      g.fillStyle = p.color;
      if (p.star) {
        const r = p.size * 2;
        g.beginPath();
        g.moveTo(p.x, p.y - r); g.quadraticCurveTo(p.x, p.y, p.x + r, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y + r);
        g.quadraticCurveTo(p.x, p.y, p.x - r, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y - r); g.fill();
      } else { g.beginPath(); g.arc(p.x, p.y, p.size, 0, TAU); g.fill(); }
    }
    g.globalAlpha = 1;
  }

  // ───────────────────── 主循环 ─────────────────────
  // 用定时器按目标帧率驱动（requestAnimationFrame 会按屏幕刷新率唤醒合成器，透明窗口下很费电）
  function loop() {
    const now = performance.now();
    if (!document.hidden || GALLERY) frame(now);
    setTimeout(loop, Math.max(5, 1000 / fps() - (performance.now() - now)));
  }

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    time += dt;
    if (!P) return;

    let lure = null;
    for (const ss of sessions.values()) if (ss.state === 'needs_you') { const b = bodyOf(ss); if (b) { lure = b; break; } }
    for (const a of actors) if (!(a.hooking && rod && rod.phase !== 'wait' && rod.phase !== 'cast')) updateActor(a, dt, lure);
    updateSessions();
    updateRod(dt);

    ctx.setTransform(RD, 0, 0, RD, 0, 0);
    ctx.imageSmoothingEnabled = !theme.pixel;
    ctx.clearRect(0, 0, W, H);
    if (layers.bg) ctx.drawImage(layers.bg, 0, 0, W, H);

    ctx.save();
    ctx.clip(clipPath);
    if (theme.under) theme.under(ctx, P, time);
    for (const a of actors) {     // 刚抽到的鱼按顺序一条条溅水花出现
      if (a.appearAt && time >= a.appearAt) { a.appearAt = 0; a.grow = 0.2; a.burst = 1.5; splash(a.fish.x, a.fish.y, a.splashColor, a.bigSplash); }
    }
    const sorted = actors.filter((a) => !a.appearAt).sort((p, q) => q.depth - p.depth);
    const sh = theme.shadow || { color: 'rgba(40,120,130,0.18)', off: 1 };
    ctx.fillStyle = sh.color;
    for (const a of sorted) {
      const off = (2 + (1 - a.depth) * 4) * S * sh.off;
      FR.drawShadow(ctx, a.fish, off, off * 1.2);
    }
    // 被会话"附身"的鱼：身下一圈淡淡的光
    for (const a of sorted) {
      if (!a.session || a.hooking) continue;
      const f = a.fish, st = a.session.state;
      ctx.globalAlpha = 0.5 + 0.18 * Math.sin(time * 3 + a.session.h * 6);
      ctx.fillStyle = st === 'needs_you' ? '#ff8fa3' : st === 'done' ? '#9ff0c4' : '#fff1c4';
      ctx.beginPath(); ctx.ellipse(f.x, f.y, f.L * 0.75, f.L * 0.52, f.angle, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1;
    }
    for (const a of sorted) {
      const g = a.grow >= 1 ? 1 : 1 - Math.pow(1 - a.grow, 3);
      FR.drawFish(ctx, a.fish, time, { res: RES, alpha: (1 - a.depth * 0.25) * Math.min(1, a.grow * 1.6) * (a.reelAlpha == null ? 1 : a.reelAlpha), scale: g * (1 - a.depth * 0.08) * (a.reelScale || 1) });
    }
    if (layers.surface) ctx.drawImage(layers.surface, 0, 0, W, H);
    for (const p of pads) {
      const bx = p.x + Math.sin(time * 0.4 + p.ph) * 1.2 * S, by = p.y + Math.cos(time * 0.35 + p.ph) * 1 * S;
      ctx.drawImage(p.c, bx - p.size / 2, by - p.size / 2, p.size, p.size);
    }
    drawWaterFx(dt);
    ctx.restore();
    if (layers.top) ctx.drawImage(layers.top, 0, 0, W, H);
    if (theme.over) theme.over(ctx, P, time);

    // 浮漂和粒子画在全分辨率的覆盖层上（像素风下文字也清晰）
    const busy = sessions.size || particles.length || rod || floaters.length || mode === 'fish' || cardFish || pendOpen;
    if (busy || overlayDirty) {
      octx.setTransform(DPR, 0, 0, DPR, 0, 0);
      octx.clearRect(0, 0, W, H);
      drawSessionsOverlay(octx);
      drawPendTarget(octx);
      drawRod(octx);
      drawParticles(octx, dt);
      overlayDirty = !!busy;
    }
    if (cardFish) drawCardFish();
    if (pendOpen && pendDraw) drawPendFish();
    pulseHud();
    if (now - lastHud > 500) { lastHud = now; renderEta(); updateTip(); }
  }

  // ───────────────────── HUD ─────────────────────
  const fmt = (sec) => { sec = Math.max(0, Math.ceil(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const short = (s) => (s || '').length > 8 ? s.slice(0, 7) + '…' : (s || 'Claude');

  // 状态点的呼吸效果、"需要你"时状态条轻轻跳动（跟随画布帧率，不用 CSS 无限动画）
  function pulseHud() {
    const pill = $('statusPill'), dot = $('dot');
    const need = pill.classList.contains('need');
    const on = dot.classList.contains('on') || need;
    dot.style.transform = on ? `scale(${0.75 + 0.25 * Math.abs(Math.sin(time * (need ? 4.5 : 2)))})` : '';
    pill.style.transform = need ? `translateY(${-Math.max(0, Math.sin(time * 5)) * 2}px)` : '';
    const k = 1 - (time - coinBumpAt) / 0.6;               // 金币到账时跳一下
    const cs = k > 0 ? `scale(${(1 + 0.4 * Math.sin(k * Math.PI)).toFixed(3)})` : '';
    if (cs !== coinScale) { coinScale = cs; $('coins').style.transform = cs; }
  }

  function renderStatus() {
    const pill = $('statusPill');
    const compact = W < 420;
    const show = !state || state.settings.showAgents !== false;
    const need = show && agents.find((a) => a.state === 'needs_you');
    const done = show && agents.find((a) => a.state === 'done' && Date.now() - a.since < 3 * 60e3);
    pill.classList.toggle('need', !!need);
    pill.classList.toggle('done', !need && !!done);
    const m = prog.monitor || { sources: {} };
    $('dot').classList.toggle('on', !!m.active);
    if (need) {
      $('statusText').textContent = compact ? '需要你' : `${short(need.project)} 需要你`;
      pill.title = `Claude（${need.project}）${need.message || '需要你处理'}`;
      return;
    }
    if (done) {
      $('statusText').textContent = compact ? '做完啦' : `${short(done.project)} 做完啦`;
      pill.title = `Claude（${done.project}）已经做完了`;
      return;
    }
    const act = Object.entries(m.sources || {}).filter(([, s]) => s.enabled && s.active > 0);
    const names = act.map(([id, s]) => id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : s.name);
    const x = prog.multiplier > 1 ? ' ×' + prog.multiplier : '';
    // 一个 AI 工具都没找到（没装 Claude Code / Codex，或者还没用过）：直接说清楚，别让人以为只是在休息
    const srcs = Object.entries(m.sources || {});
    const noneFound = srcs.length > 0 && !srcs.some(([, s]) => s.enabled && s.found);
    pill.classList.toggle('nosrc', noneFound && !m.active);
    $('statusText').textContent = m.active ? (compact ? `干活中${x}` : `${names.join('+')} 干活中${x}`)
      : noneFound ? (compact ? '没找到 AI' : '没检测到 AI') : (compact ? '休息中' : 'AI 休息中');
    const projects = act.flatMap(([, s]) => (s.list || []).map((it) => it.label)).filter(Boolean);
    pill.title = m.active
      ? `AI 正在干活，你可以安心摸鱼～\n${[...new Set(projects)].map((p) => '· ' + p).join('\n')}\n共 ${m.sessions} 个会话${x ? `，多开加速${x}` : ''}，金币进度在走`
      : noneFound ? '没找到 Claude Code 或 Codex 的会话记录（~/.claude/projects、~/.codex/sessions）。\n装好并用过一次后会自动识别；其他 AI 工具可以在设置里添加监控目录。'
      : '没有检测到 Claude / Codex 在干活，金币进度暂停';
  }

  function renderEta() {
    const active = prog.monitor && prog.monitor.active;
    const local = Math.min(prog.interval, prog.progress + (active ? (performance.now() - progAt) / 1000 * prog.multiplier : 0));
    $('barFill').style.width = `${(local / prog.interval) * 100}%`;
    const left = (prog.interval - local) / Math.max(1, prog.multiplier || 1);
    $('eta').textContent = (active ? '' : '⏸') + fmt(left);
    $('eta').style.opacity = active ? 1 : 0.55;
    if (agents.some((a) => a.state === 'done')) renderStatus();
  }

  function updateCount() {
    if (!state) return;
    const pend = state.fish.filter((f) => f.pending).length;
    $('count').textContent = `🐟 ${actors.length}`;
    $('count').title = `鱼塘里 ${actors.length} / ${state.settings.pondCapacity} 条，一共 ${state.fish.length} 条${pend ? `（待选 ${pend} 条）` : ''}`;
    setCoins(state.coins || 0);
    $('pendN').textContent = pend;
    $('pendBtn').classList.toggle('show', pend > 0 && !pendOpen);
    document.querySelector('[data-act="pin"]').classList.toggle('off', !state.settings.alwaysOnTop);
  }

  // ───── 金币 ─────
  let shownCoins = null, coinBumpAt = -9, coinScale = '';
  function setCoins(n) {
    if (shownCoins != null && n > shownCoins) coinBumpAt = time;
    shownCoins = n;
    $('coins').textContent = `🪙 ${n}`;
    $('coins').classList.toggle('ready', n >= FD.DRAW_COST);
    updateDrawCard();
  }
  /** 金币到账：状态条上的金币跳一下，旁边飘个 +N */
  function coinGain(n) {
    if (!n) return;
    const r = $('coins').getBoundingClientRect();
    floater(`+${n} 🪙`, r.left + r.width / 2, r.bottom + 12, '#ffd166', n >= 50);
    if (state) setCoins((state.coins || 0));
    coinBumpAt = time;
  }
  const gradeRec = (f) => { const sp = FD.SPECIES_MAP[f.speciesId]; return (sp ? FD.tierRank(sp.tier) : 0) * 10 + (f.shiny ? 5 : 0); };
  const coinsRec = (f) => { const sp = FD.SPECIES_MAP[f.speciesId]; return sp ? FD.coinValue(sp, f.size, f.shiny) : 1; };

  let bannerTimer = null;
  function showBanner(ev) {
    const sp = FD.SPECIES_MAP[ev.fish.speciesId], tier = FD.TIER_MAP[ev.tier];
    const b = $('banner');
    b.style.setProperty('--c', tier.color);
    const grade = FD.sizeGrade(sp, ev.fish.size);
    const tags = [ev.isNew ? 'NEW' : '', ev.fish.shiny ? '✨闪光' : '', grade].filter(Boolean).map((t) => `<span class="tag">${t}</span>`).join('');
    const rp = ev.replaced && FD.SPECIES_MAP[ev.replaced.speciesId];
    const sub = [
      ev.pity ? '保底触发！' : ev.guaranteed ? '十连保底！' : '',
      rp ? `换下了【${FD.TIER_MAP[rp.tier].name}】${rp.name}，卖了 ${ev.replaced.coins} 🪙` : '',
      ev.sold ? (ev.soldWhy === 'auto' ? `按设置自动卖掉，+${ev.sold} 🪙` : `比塘里的鱼都普通，卖了 ${ev.sold} 🪙`) : '',
      ev.pending ? '鱼塘满了，先放进待选，点左下角 📥 挑一挑' : '',
    ].filter(Boolean).join(' · ');
    b.innerHTML = `🎣 <span class="tier">【${tier.name}】</span>${sp.name} · ${ev.fish.size}cm${tags}${sub ? `<span class="sub">${sub}</span>` : ''}`;
    bannerAction = null; b.classList.remove('click');
    b.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => b.classList.remove('show'), FD.tierRank(ev.tier) >= 4 ? 7000 : 4500);
  }

  /** 多抽的横幅：最好的那条 + 去向统计 */
  function showDrawSummary(ev) {
    const rs = ev.results, best = rs.slice().sort((a, b) => FD.tierRank(b.tier) - FD.tierRank(a.tier) || (b.fish.shiny - a.fish.shiny))[0];
    const tier = FD.TIER_MAP[best.tier], sp = FD.SPECIES_MAP[best.fish.speciesId];
    const inPond = rs.filter((r) => r.fish.inPond).length, pend = rs.filter((r) => r.pending).length, sold = rs.filter((r) => r.sold);
    const coins = sold.reduce((s, r) => s + r.sold, 0) + rs.reduce((s, r) => s + (r.replaced ? r.replaced.coins : 0), 0);
    const sub = [`进塘 ${inPond} 条`, pend ? `待选 ${pend} 条` : '', sold.length ? `卖了 ${sold.length} 条` : '', coins ? `+${coins} 🪙` : ''].filter(Boolean).join(' · ');
    showNotice(`🎣 钓了 ${ev.count} 竿：最好的是 <span class="tier">【${tier.name}】</span>${best.fish.shiny ? '✨' : ''}${escHtml(sp.name)}`, sub, tier.color, FD.tierRank(best.tier) >= 3 ? 7000 : 5000, true);
  }

  let bannerAction = null;
  /** 横幅提示；带 action 的可以点（比如"点这里打开设置"） */
  function showNotice(text, sub, color, ms, html, action) {
    const b = $('banner');
    b.style.setProperty('--c', color || '#4fc8c0');
    b.innerHTML = `${html ? text : escHtml(text)}${sub ? `<span class="sub">${escHtml(sub)}</span>` : ''}`;
    bannerAction = action || null;
    b.classList.toggle('click', !!action);
    b.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { b.classList.remove('show', 'click'); bannerAction = null; }, ms || 4500);
  }
  $('banner').addEventListener('click', () => {
    if (!bannerAction) return;
    api.noticeAction(bannerAction);
    bannerAction = null;
    $('banner').classList.remove('show', 'click');
  });

  // ───── 抽鱼卡片 ─────
  let drawOpen = false, drawBusy = false;
  function openDraw() {
    if (pendOpen) closePending();
    if (cardFish) closeCard('back');
    closeMenu();
    drawOpen = true;
    $('dcResult').innerHTML = '';
    $('dcRates').innerHTML = FD.TIERS.map((t) => `<span style="--c:${t.color}">${t.name} ${+(t.prob * 100).toFixed(1)}%</span>`).join('');
    $('dcAuto').value = (state && state.settings.autoSell) || 'none';
    updateDrawCard();
    $('drawCard').classList.add('show');
    setIgnore(false);
    $('tip').classList.remove('show');
  }
  function closeDraw() { drawOpen = false; $('drawCard').classList.remove('show'); }
  function updateDrawCard() {
    if (!drawOpen || !state) return;
    const c = state.coins || 0, n = Math.min(100, Math.floor(c / FD.DRAW_COST));
    $('dcCoins').textContent = `🪙 ${c}`;
    $('drawCard').querySelector('[data-dc="1"]').disabled = drawBusy || c < FD.DRAW_COST;
    $('drawCard').querySelector('[data-dc="10"]').disabled = drawBusy || c < FD.TEN_COST;
    $('drawCard').querySelector('[data-dc="-1"]').disabled = drawBusy || n < 2;
    $('dcMax').textContent = n >= 2 ? `${n} 竿 · ${n * FD.DRAW_COST} 🪙` : '至少 2 竿';
    const left = FD.PITY_EPIC - (state.stats.sinceEpic || 0);
    const need = Math.max(0, FD.DRAW_COST - c);
    $('dcPity').textContent = need ? `再攒 ${need} 🪙 就能钓` : `再钓 ${left} 竿必出史诗+`;
  }
  async function doDraw(n) {
    if (drawBusy || !state) return;
    if (!drawOpen) openDraw();
    drawBusy = true; updateDrawCard();
    const r = await api.draw(n);
    if (!r || !r.ok) showNotice(r ? r.msg : '钓不了', '', '#ff8a8a', 3000);
    setTimeout(() => { drawBusy = false; updateDrawCard(); }, 450);   // 防连点
  }
  /** 卡片里列出这次钓到的鱼，一条条弹出来 */
  function showDrawResult(ev) {
    const box = $('dcResult');
    const where = (r) => r.fish.inPond ? '进塘' : r.pending ? '待选' : r.sold ? `+${r.sold}🪙` : '鱼篓';
    const list = ev.results.slice().sort((a, b) => FD.tierRank(b.tier) - FD.tierRank(a.tier));
    const show = list.slice(0, 20);
    box.innerHTML = show.map((r) => {
      const t = FD.TIER_MAP[r.tier], sp = FD.SPECIES_MAP[r.fish.speciesId], hi = FD.tierRank(r.tier) >= 3 || r.fish.shiny;
      return `<span class="r ${hi ? 'hi' : ''}" style="--c:${t.color}"><b>${t.name}</b> ${r.fish.shiny ? '✨' : ''}${escHtml(sp.name)}${r.isNew ? ' 🆕' : ''}<i>${where(r)}</i></span>`;
    }).join('') + (list.length > show.length ? `<span class="sum">……还有 ${list.length - show.length} 条普通的</span>` : '');
    [...box.querySelectorAll('.r')].forEach((el, i) => setTimeout(() => el.classList.add('in'), 60 + i * 70));
  }
  $('coins').addEventListener('click', (e) => { e.stopPropagation(); drawOpen ? closeDraw() : openDraw(); });
  $('coins').addEventListener('dblclick', (e) => e.stopPropagation());
  document.querySelectorAll('#drawCard [data-dc]').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.dc;
    if (v === 'close') closeDraw(); else doDraw(Number(v));
  }));
  $('dcAuto').addEventListener('change', (e) => api.setSettings({ autoSell: e.target.value }));

  // ───────────────────── 提示 / 交互 ─────────────────────
  function fishAt(x, y) {
    let best = null;
    for (const a of actors) if (FR.hitTest(a.fish, x, y, 4 * S) && (!best || a.depth < best.depth)) best = a;
    return best;
  }
  function sessionAt(x, y) {
    const inR = (r) => r && x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
    for (const ss of sessions.values()) {
      if (inR(ss.hitBubble) || inR(ss.hitTag)) return ss;
      if (ss.actor && !ss.actor.hooking && FR.hitTest(ss.actor.fish, x, y, 5 * S)) return ss;
      if (ss.float && Math.hypot(ss.float.x - x, ss.float.y - y) < 10 * S) return ss;
    }
    return null;
  }
  // 顶部状态条和工具按钮的范围（留一点余量，方便点到）
  function overHud(x, y) {
    const pb = $('pendBtn');
    for (const el of [$('statusPill'), document.querySelector('.tools'), cardFish ? $('catchCard') : null, menuOpen ? $('ctxMenu') : null,
      pendOpen ? $('pendCard') : null, pb.classList.contains('show') ? pb : null, drawOpen ? $('drawCard') : null,
      bannerAction ? $('banner') : null]) {
      if (!el) continue;
      const r = el.getBoundingClientRect(), pad = 6;
      if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) return true;
    }
    return false;
  }
  const ago = (ts) => { const s = (Date.now() - ts) / 1000; return s < 60 ? '刚刚' : s < 3600 ? `${Math.floor(s / 60)} 分钟前` : `${Math.floor(s / 3600)} 小时前`; };
  const escHtml = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function updateTip() {
    const tip = $('tip');
    if (mouse.x < 0 || !P) { tip.classList.remove('show'); return; }
    const ss = sessionAt(mouse.x, mouse.y);
    const fishLine = (a) => { const tier = FD.TIER_MAP[a.sp.tier], grade = FD.sizeGrade(a.sp, a.rec.size); return `<b style="color:${tier.color}">【${tier.name}】</b>${a.rec.shiny ? '✨' : ''}${a.sp.name} · ${a.rec.size}cm${grade ? ' · ' + grade : ''}`; };
    if (ss && mode !== 'fish') {
      const ag = ss.ag;
      const hint = ag.state === 'working' ? '点一下看它在干什么' : ag.state === 'needs_you' ? '点一下先不提醒' : '点一下收起';
      const what = ag.state === 'needs_you' ? ag.message : ag.action;
      tip.innerHTML = `<b style="color:${AGENT_COLOR[ag.state]}">${SRC_NAME[ag.src] || 'AI'} · ${escHtml(ag.project)}</b> ${AGENT_TEXT[ag.state]}<span class="m">${what ? escHtml(what) + ' · ' : ''}${ago(ag.since)}开始 · ${hint}</span>${ag.dir && ag.dir !== ag.project ? `<span class="m">📁 ${escHtml(ag.dir)}</span>` : ''}${ss.actor ? `<span class="m">由 ${fishLine(ss.actor)} 代班</span>` : ''}`;
    } else {
      const a = fishAt(mouse.x, mouse.y);
      if (!a) { tip.classList.remove('show'); return; }
      tip.innerHTML = fishLine(a) + (mode === 'fish' ? '<span class="m">🎣 点一下把它钓上来</span>' : '');
    }
    const r = tip.getBoundingClientRect();
    let x = mouse.x + 12, y = mouse.y + 14;
    if (x + r.width > W - 4) x = mouse.x - r.width - 10;
    if (y + r.height > H - 4) y = mouse.y - r.height - 10;
    tip.style.left = `${Math.max(2, x)}px`; tip.style.top = `${Math.max(2, y)}px`;
    tip.classList.add('show');
  }

  function setIgnore(v) { if (!GALLERY && ignoring !== v) { ignoring = v; api.setIgnoreMouse(v); } }
  window.addEventListener('mousemove', (e) => {
    if (!P) return;
    mouse.x = e.clientX; mouse.y = e.clientY;
    const hud = overHud(e.clientX, e.clientY);
    const interactive = menuOpen || hud || insidePond(e.clientX, e.clientY, -0.12) || !!sessionAt(e.clientX, e.clientY);
    setIgnore(!interactive);
    document.body.classList.toggle('hover', interactive);
    // 鼠标快速移出窗口时不一定收到 mouseleave：停一会儿后，如果不在按钮上就收起
    clearTimeout(hoverTimer);
    const arm = () => { hoverTimer = setTimeout(() => { if (overHud(mouse.x, mouse.y)) return arm(); document.body.classList.remove('hover'); $('tip').classList.remove('show'); }, 3000); };
    arm();
    if (!interactive) $('tip').classList.remove('show'); else updateTip();
  });
  document.addEventListener('mouseleave', () => { mouse.x = -1; document.body.classList.remove('hover'); $('tip').classList.remove('show'); });

  overlay.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const x = e.clientX, y = e.clientY;
    if (menuOpen) return;
    if (pendOpen) {                                        // 挑待选时：直接点塘里的鱼来选要换下来的那条
      const a = fishAt(x, y);
      if (a && a.rec.inPond) selectPendTarget(a.rec.uid);
      return;
    }
    if (mode === 'fish') { fishingClick(x, y); return; }   // 钓鱼模式：抛竿 / 收竿 / 连点拉鱼
    const ss = sessionAt(x, y);
    if (ss) {
      const b = bodyOf(ss);
      ripples.push({ x: b.x, y: b.y, r: 3, max: 20 * S, t: 0, life: 0.8 });
      if (ss.state === 'working') { ss.bubbleUntil = time + 5; overlayDirty = true; }
      else api.dismissAgent(ss.ag.id);
      return;
    }
    if (!insidePond(x, y, 0.01)) return;
    const a = fishAt(x, y);
    if (a) {
      if (a.sp.look.extras && a.sp.look.extras.puff) a.puffT = 3.5;
      a.flee = 1.1;
      a.target = { x: a.fish.x + (a.fish.x - x) * 4, y: a.fish.y + (a.fish.y - y) * 4 };
      if (!insidePond(a.target.x, a.target.y, 0.15)) a.target = randomPoint(0.2);
      ripples.push({ x, y, r: 2, max: 14 * S, t: 0, life: 0.8 });
      return;
    }
    dropFood(x, y);
  });

  function dropFood(x, y) {
    if (!insidePond(x, y, 0.01)) return;
    if (foods.length < 10) foods.push({ x, y, t: 0, life: 14 });
    ripples.push({ x, y, r: 2, max: 18 * S, t: 0, life: 1 });
  }

  // ───────────────────── 右键菜单 & 钓鱼模式 ─────────────────────
  // ───── 右键菜单（自己画的，跟随主题配色） ─────
  let menuOpen = false, menuCtx = null;
  const escAttr = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function openMenu(x, y) {
    const a = fishAt(x, y);
    const inWater = insidePond(x, y, 0.01);
    menuCtx = { x, y, fish: a };
    const m = $('ctxMenu');
    const tier = a && FD.TIER_MAP[a.sp.tier];
    const head = a
      ? `<div class="cm-head"><b style="color:${tier.color}">【${tier.name}】</b>${a.rec.shiny ? '✨' : ''}${escAttr(a.sp.name)}<small>${a.rec.size} cm · 约 ${FD.formatWeight(FD.weightOf(a.sp, a.rec.size))}${a.session ? ` · 替 ${escAttr(a.session.label || a.session.ag.project)} 干活` : ''}</small></div>`
      : `<div class="cm-head">🐟 桌面鱼塘<small>${actors.length} 条鱼在游 · 🪙 ${(state && state.coins) || 0}${sessions.size ? ` · ${sessions.size} 个 AI 在干活` : ''}</small></div>`;
    const pend = pendingList().length;
    const pendItem = pend ? `<button class="cm-item" data-a="pending"><span>📥</span>挑待选的鱼<i>${pend} 条</i></button>` : '';
    const upd = state && state.update;
    const updItem = upd && upd.status === 'ready' && (upd.canInstall || upd.manual)
      ? `<button class="cm-item cm-update" data-a="update"><span>🎁</span>更新到 v${escAttr(upd.version)}<i>${upd.canInstall ? '重启一下就好' : '打开安装包'}</i></button>` : '';
    const fishItems = a
      ? `<button class="cm-item" data-a="hook"><span>🪝</span>钩上来看看<i>要拉 ${FD.reelClicks(a.sp, a.rec.size)} 下</i></button>
         <button class="cm-item" data-a="basket"><span>🧺</span>收进鱼篓</button>
         <button class="cm-item" data-a="sell"><span>🪙</span>卖掉这条<i>+${FD.coinValue(a.sp, a.rec.size, a.rec.shiny)} 🪙</i></button>`
      : inWater ? `<button class="cm-item" data-a="feed"><span>🍤</span>在这里撒鱼食</button>` : '';
    const coins = (state && state.coins) || 0;
    m.innerHTML = `${head}
      <div class="cm-seg cm-draw"><button data-d="1" ${coins < FD.DRAW_COST ? 'disabled' : ''} title="钓一竿（F）">钓一竿<i>${FD.DRAW_COST}🪙</i></button><button data-d="10" ${coins < FD.TEN_COST ? 'disabled' : ''} title="十连竿，必出稀有及以上（T）">十连<i>${FD.TEN_COST}🪙</i></button><button data-d="open" title="打开金币钓鱼">⋯</button></div>
      <div class="cm-seg"><button data-m="feed" class="${mode === 'feed' ? 'on' : ''}">🍤 喂鱼</button><button data-m="fish" class="${mode === 'fish' ? 'on' : ''}" title="把塘里的鱼钩上来看看">🪝 钩鱼</button></div>
      ${fishItems}${pendItem}${updItem}
      <div class="cm-sep"></div>
      <button class="cm-item" data-a="dex"><span>📖</span>图鉴 / 我的鱼</button>
      <div class="cm-label">🎨 风格<em id="cmThemeName">${escAttr(theme.name)}</em></div>
      <div class="cm-themes">${TH.THEMES.map((t) => `<button data-t="${t.id}" data-name="${escAttr(t.name)}" class="${t.id === theme.id ? 'on' : ''}" style="--a:${t.swatch[0]};--b:${t.swatch[1]}"></button>`).join('')}</div>
      <div class="cm-sep"></div>
      <button class="cm-item" data-a="autolaunch"><span>🚀</span>开机自启<i>${state && state.settings.autoLaunch ? '✅ 已开启' : '点一下开启'}</i></button>
      <button class="cm-item" data-a="settings"><span>⚙️</span>设置</button>
      <button class="cm-item" data-a="hide"><span>🙈</span>隐藏鱼塘<i>托盘可唤回</i></button>`;
    m.classList.add('show');
    // 放在鼠标旁边，超出窗口就翻到另一侧
    const r = m.getBoundingClientRect();
    let mx = x + 4, my = y + 4;
    if (mx + r.width > W - 4) mx = x - r.width - 4;
    if (my + r.height > H - 4) my = y - r.height - 4;
    m.style.left = `${clamp(mx, 4, Math.max(4, W - r.width - 4))}px`;
    m.style.top = `${clamp(my, 4, Math.max(4, H - r.height - 4))}px`;
    menuOpen = true;
    setIgnore(false);
    $('tip').classList.remove('show');
  }

  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false; menuCtx = null;
    $('ctxMenu').classList.remove('show');
  }

  $('ctxMenu').addEventListener('mouseover', (e) => {
    const t = e.target.closest('[data-t]');
    const n = $('cmThemeName'); if (n) n.textContent = t ? t.dataset.name : theme.name;
  });
  $('ctxMenu').addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || !menuCtx) return;
    const { x, y, fish } = menuCtx;
    if (el.dataset.m) { if (el.dataset.m !== mode) setMode(el.dataset.m); closeMenu(); return; }
    if (el.dataset.t) { api.setSettings({ theme: el.dataset.t }); closeMenu(); return; }
    if (el.dataset.d) { closeMenu(); const d = el.dataset.d; if (d === 'open') openDraw(); else doDraw(Number(d)); return; }
    const act = el.dataset.a;
    if (act === 'sell' && fish && !el.dataset.armed) {      // 卖鱼要再点一次确认
      el.dataset.armed = '1'; el.classList.add('warn');
      el.innerHTML = `<span>🪙</span>再点一次确认卖掉<i>+${FD.coinValue(fish.sp, fish.rec.size, fish.rec.shiny)} 🪙</i>`;
      return;
    }
    closeMenu();
    if (act === 'sell' && fish) {
      if (fish.session) releaseActor(fish.session);
      const { x: fx, y: fy } = fish.fish;
      api.sell(fish.rec.uid).then((r) => { if (r && r.ok) { splash(fx, fy, null, false); coinGain(r.coins); } });
      return;
    }
    if (act === 'feed') dropFood(x, y);
    else if (act === 'hook' && fish && !rod) { if (mode !== 'fish') setMode('fish'); castAt(fish.fish.x, fish.fish.y, fish); }
    else if (act === 'basket' && fish) { if (fish.session) releaseActor(fish.session); api.setInPond(fish.rec.uid, false); }
    else if (act === 'pending') openPending(0);
    else if (act === 'update') api.installUpdate();
    else if (act === 'autolaunch' && state) {
      const on = !state.settings.autoLaunch;
      api.setSettings({ autoLaunch: on });
      showNotice(on ? '🚀 已开启开机自启' : '已关闭开机自启', on ? '开机后鱼塘会自动出现在桌面上' : '', on ? '#3cc98a' : '#98a6ae', 3000);
    }
    else if (act === 'dex') api.openPanel('dex');
    else if (act === 'settings') api.openPanel('settings');
    else if (act === 'hide') api.hidePond();
  });
  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (e.target.closest && e.target.closest('#ctxMenu')) return;
    closeMenu();
    openMenu(e.clientX, e.clientY);
  });
  window.addEventListener('mousedown', (e) => { if (menuOpen && !e.target.closest('#ctxMenu')) { closeMenu(); e.stopPropagation(); } }, true);
  window.addEventListener('blur', closeMenu);

  let hintTimer = null;
  function setMode(m) {
    mode = m === 'fish' ? 'fish' : 'feed';
    document.body.classList.toggle('fishing', mode === 'fish');
    const b = $('banner');
    b.style.setProperty('--c', mode === 'fish' ? '#3d9cf0' : '#4fc8c0');
    b.innerHTML = mode === 'fish' ? '🪝 钩鱼模式<span class="sub">点塘里的一条鱼把它钩上来看看，点水面下钩等鱼咬 · 右键或 Esc 切回喂鱼</span>' : '🍤 喂鱼模式<span class="sub">点水面撒鱼食</span>';
    bannerAction = null; b.classList.remove('click');
    b.classList.add('show');
    clearTimeout(hintTimer); hintTimer = setTimeout(() => b.classList.remove('show'), 3000);
    overlayDirty = true;
  }

  function nearestFish(x, y, maxD) {
    let best = null, bd = maxD;
    for (const a of actors) { if (a.hooking) continue; const d = Math.hypot(a.fish.x - x, a.fish.y - y); if (d < bd) { bd = d; best = a; } }
    return best;
  }

  // 钓鱼流程：抛竿 cast → 等鱼 wait → 试探 nibble → 咬钩 bite（快点！）→ 拉鱼 fight（连点）→ 出水 reel → 卡片
  //          等鱼/试探时再点一下 = 收竿 retract；咬钩后太慢或者被鱼拉回去 = 跑掉 escape
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let floaters = [];   // 飘字："+1""跑掉了…"

  function floater(text, x, y, color, big) {
    floaters.push({ text, x, y, color: color || '#ffffff', t: 0, life: big ? 1.6 : 0.9, big: !!big });
  }

  /** 抛竿：点中了鱼，就把钩子抛到它嘴边；点水面就等附近的鱼游过来 */
  function castAt(x, y, target) {
    if (rod) return;
    let hx = x, hy = y;
    if (target) {
      const f = target.fish;
      hx = f.x + Math.cos(f.angle) * f.L * 0.9; hy = f.y + Math.sin(f.angle) * f.L * 0.9;
      if (!insidePond(hx, hy, 0.06)) { hx = f.x; hy = f.y; }
    }
    rod = { phase: 'cast', t: 0, x: hx, y: hy, sx: clamp(x + (Math.random() - 0.5) * 60 * S, 20, W - 20), sy: 0,
      want: target || null, target: null, progress: 0, need: 0, rate: 0, clicks: 0, shake: 0 };
  }

  function fishingClick(x, y) {
    if (!rod) { if (insidePond(x, y, 0.01)) castAt(x, y, fishAt(x, y)); return; }
    if (rod.phase === 'wait' || rod.phase === 'nibble') retract(rod.phase === 'nibble' ? '收早啦～' : '收竿');
    else if (rod.phase === 'bite') { rod.phase = 'fight'; rod.t = 0; pull(); }
    else if (rod.phase === 'fight') pull();
  }

  function pull() {
    rod.progress = Math.min(rod.need, rod.progress + 1);
    rod.clicks++; rod.shake = 1;
    ripples.push({ x: rod.x, y: rod.y, r: 2, max: 14 * S, t: 0, life: 0.6 });
    for (let i = 0; i < 3; i++) { const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2, v = (30 + Math.random() * 30) * S; particles.push({ x: rod.x, y: rod.y, vx: Math.cos(ang) * v, vy: Math.sin(ang) * v, life: 0.5, t: 0, size: 1.6 * S, color: '#ffffff' }); }
    floater('+1', rod.x + (Math.random() - 0.5) * 14 * S, rod.y - 16 * S, '#ffd166');
    if (rod.progress >= rod.need) { rod.phase = 'reel'; rod.t = 0; splash(rod.x, rod.y, null, false); }
  }

  function releaseHooked(flee) {
    const a = rod && rod.target;
    if (a) {
      a.hooking = null; a.reelScale = null; a.reelAlpha = null;
      if (flee) { a.flee = 2; a.burst = 1.5; a.target = randomPoint(0.2); }
    }
    if (rod) rod.target = null;
  }

  function retract(msg) {
    releaseHooked(false);
    if (msg) floater(msg, rod.x, rod.y - 14 * S, '#ffffff');
    rod.phase = 'retract'; rod.t = 0;
  }

  function escape() {
    splash(rod.x, rod.y, null, false);
    floater('跑掉了…', rod.x, rod.y - 18 * S, '#ff8fa3', true);
    releaseHooked(true);
    rod.phase = 'retract'; rod.t = 0;
  }

  function endRod(putBack) {
    if (!rod) return;
    const a = rod.target;
    if (a) {
      a.hooking = null; a.reelScale = null; a.reelAlpha = null;
      // 放回去之前确认这条鱼还在塘里、也没有被重新建出来（卡片开着时可能收到过状态更新）
      if (putBack && !actors.includes(a) && !actors.some((x) => x.rec.uid === a.rec.uid) && state && state.fish.some((f) => f.uid === a.rec.uid && f.inPond)) {
        const p = randomPoint(0.25);
        a.fish.x = p.x; a.fish.y = p.y; a.grow = 0.3; a.burst = 1.2;
        actors.push(a);
        splash(p.x, p.y, null, false);
        assignFish();
      }
    }
    rod = null;
    overlayDirty = true;
  }

  function thrash(a, k) {
    const f = a.fish;
    f.x = rod.x - Math.cos(f.angle) * f.L * 0.45 + Math.sin(rod.t * 38) * 1.6 * S * k;
    f.y = rod.y - Math.sin(f.angle) * f.L * 0.45 + Math.cos(rod.t * 31) * 1.2 * S * k;
    f.angle += Math.sin(rod.t * 24) * 0.12 * k;
    f.phase += 0.016 * 22 * k; f.wag = 1.2 + 0.8 * k;
  }

  function updateRod(dt) {
    floaters = floaters.filter((f) => (f.t += dt) < f.life);
    if (!rod) return;
    rod.t += dt;
    rod.shake = Math.max(0, rod.shake - dt * 4);
    const a = rod.target;
    switch (rod.phase) {
      case 'cast':
        if (rod.t >= 0.4) {
          rod.phase = 'wait'; rod.t = 0;
          ripples.push({ x: rod.x, y: rod.y, r: 2, max: 16 * S, t: 0, life: 0.9 });
          if (rod.want && actors.includes(rod.want) && !rod.want.hooking) { rod.target = rod.want; rod.want.hooking = rod; }
        }
        break;
      case 'wait': {
        if (!rod.target && rod.t % 0.5 < dt) { const n = nearestFish(rod.x, rod.y, 130 * S); if (n) { rod.target = n; n.hooking = rod; } }
        const b = rod.target;
        if (b && Math.hypot(b.fish.x - rod.x, b.fish.y - rod.y) < b.fish.L * 0.6) { rod.phase = 'nibble'; rod.t = 0; rod.nibbleFor = 0.8 + Math.random() * 1.6; }
        else if (rod.t > 9) retract('没鱼咬钩');
        break;
      }
      case 'nibble':                                        // 鱼在试探，浮漂轻轻点头
        if (a) { const f = a.fish; f.angle += Math.max(-3 * dt, Math.min(3 * dt, wrap(Math.atan2(rod.y - f.y, rod.x - f.x) - f.angle))); f.x += (rod.x - Math.cos(f.angle) * f.L * 0.55 - f.x) * dt * 4; f.y += (rod.y - Math.sin(f.angle) * f.L * 0.55 - f.y) * dt * 4; f.phase += dt * 6; }
        if (!a) retract();
        else if (rod.t > rod.nibbleFor) {
          rod.phase = 'bite'; rod.t = 0;
          const w = FD.weightOf(a.sp, a.rec.size);
          rod.need = FD.reelClicks(a.sp, a.rec.size);
          rod.rate = 0.6 + 0.14 * FD.tierRank(a.sp.tier) + 0.22 * Math.log10(1 + w / 1000);   // 鱼往回拉的速度（下/秒）
          for (let k = 0; k < 2; k++) ripples.push({ x: rod.x, y: rod.y, r: 3, max: 24 * S, t: -k * 0.2, life: 0.9 });
          for (const o of actors) if (o !== a && Math.hypot(o.fish.x - rod.x, o.fish.y - rod.y) < 60 * S) { o.flee = 1; o.target = randomPoint(0.2); }
        }
        break;
      case 'bite':                                          // 咬钩了！2.5 秒内开始点
        if (a) thrash(a, 0.8);
        if (rod.t > 2.5) escape();
        break;
      case 'fight':                                         // 连点拉鱼，鱼会往回拽
        if (a) thrash(a, 1 + rod.shake);
        rod.progress -= rod.rate * dt;
        if (rod.progress <= 0) escape();
        break;
      case 'reel': {                                        // 拉出水面
        const k = Math.min(1, rod.t / 0.7);
        if (a) {
          a.fish.y = rod.y - k * 34 * S; a.fish.x = rod.x;
          a.fish.angle += (-Math.PI / 2 - a.fish.angle) * Math.min(1, dt * 8);
          a.fish.phase += dt * 16; a.reelScale = 1 + k * 0.5; a.reelAlpha = 1 - Math.max(0, k - 0.75) * 4;
        }
        if (rod.t > 0.7) {
          if (a) { const i = actors.indexOf(a); if (i >= 0) actors.splice(i, 1); showCard(a); rod.phase = 'show'; }
          else endRod(false);
        }
        break;
      }
      case 'retract':
        if (rod.t > 0.4) endRod(false);
        break;
    }
  }

  function drawRod(g) {
    // 钓鱼模式：鼠标悬停的鱼画个虚线圈
    if (mode === 'fish' && !rod && mouse.x >= 0 && !menuOpen) {
      const a = fishAt(mouse.x, mouse.y);
      if (a) {
        g.save(); g.strokeStyle = 'rgba(61,156,240,0.9)'; g.lineWidth = 2 * S; g.setLineDash([4 * S, 3 * S]); g.lineDashOffset = -time * 20;
        g.beginPath(); g.ellipse(a.fish.x, a.fish.y, a.fish.L * 0.75, a.fish.L * 0.55, a.fish.angle, 0, TAU); g.stroke(); g.restore();
      }
    }
    if (rod && rod.phase !== 'show') {
      let fx = rod.x, fy = rod.y, r = 5.5 * S;
      const ph = rod.phase;
      if (ph === 'cast') { const k = Math.min(1, rod.t / 0.4); fx = rod.sx + (rod.x - rod.sx) * k; fy = rod.sy + (rod.y - rod.sy) * k - Math.sin(k * Math.PI) * 30 * S; }
      if (ph === 'retract') { const k = Math.min(1, rod.t / 0.4); fx = rod.x + (rod.sx - rod.x) * k; fy = rod.y + (rod.sy - rod.y) * k - Math.sin(k * Math.PI) * 20 * S; }
      if (ph === 'reel') { const k = Math.min(1, rod.t / 0.7); fy = rod.y - k * 34 * S; }
      if (ph === 'nibble') fy += Math.max(0, Math.sin(rod.t * 9)) * 2 * S;
      if (ph === 'bite') { fy += 2 * S; r *= 0.7 + 0.3 * Math.abs(Math.sin(rod.t * 30)); }
      if (ph === 'fight') { fx += Math.sin(rod.t * 40) * 1.2 * S * (1 + rod.shake); r *= 0.85; }
      const tense = ph === 'bite' || ph === 'fight';
      g.strokeStyle = tense ? 'rgba(255,240,200,0.95)' : 'rgba(255,255,255,0.85)';
      g.lineWidth = (tense ? 1.5 : 1.1) * S;
      g.beginPath(); g.moveTo(rod.sx, 0);
      if (tense) g.lineTo(fx, fy); else g.quadraticCurveTo((rod.sx + fx) / 2, fy * 0.55 + 10 * S, fx, fy);
      g.stroke();
      g.save(); g.beginPath(); g.arc(fx, fy, r, 0, TAU); g.clip();
      g.fillStyle = '#ffffff'; g.fillRect(fx - r, fy - r, r * 2, r * 2);
      g.fillStyle = '#ff5d5d'; g.fillRect(fx - r, fy - r, r * 2, r);
      g.restore();
      g.lineWidth = 1.4 * S; g.strokeStyle = '#8a3d45'; g.beginPath(); g.arc(fx, fy, r, 0, TAU); g.stroke();
      if (ph === 'wait' && (time * 1.5) % 1 < 0.05) ripples.push({ x: rod.x, y: rod.y, r: 2, max: 12 * S, t: 0, life: 1 });
      if (ph === 'nibble' && (rod.t * 1.4) % 1 < 0.05) ripples.push({ x: rod.x, y: rod.y, r: 2, max: 10 * S, t: 0, life: 0.6 });
      // 咬钩：大大的"！"
      if (ph === 'bite') {
        const s2 = 1 + 0.15 * Math.sin(rod.t * 16), bx = fx, by = fy - 26 * S;
        g.save(); g.translate(bx, by); g.scale(s2, s2);
        g.fillStyle = '#ff5d7a'; g.beginPath(); g.arc(0, 0, 11 * S, 0, TAU); g.fill();
        g.lineWidth = 2 * S; g.strokeStyle = '#ffffff'; g.stroke();
        g.fillStyle = '#ffffff'; g.font = `bold ${15 * S}px "Microsoft YaHei UI", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('!', 0, 1 * S);
        g.restore();
        drawPill(g, fx, fy + 22 * S, '咬钩了！快点！', '#ff5d7a', '#ffffff');
      }
      // 拉鱼：进度环 + 计数
      if (ph === 'fight') {
        const k = clamp(rod.progress / rod.need, 0, 1), R = 15 * S;
        g.lineCap = 'round';
        g.lineWidth = 4 * S; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.arc(fx, fy, R, 0, TAU); g.stroke();
        g.strokeStyle = k > 0.66 ? '#3cc98a' : k > 0.33 ? '#ffc94a' : '#ff7a8a';
        g.beginPath(); g.arc(fx, fy, R, -Math.PI / 2, -Math.PI / 2 + TAU * k); g.stroke();
        g.lineCap = 'butt';
        drawPill(g, fx, fy - R - 13 * S, `点点点！ ${Math.floor(rod.progress)}/${rod.need}`, '#ffffff', '#3d5a63');
      }
    }
    // 飘字
    for (const f of floaters) {
      const k = f.t / f.life;
      g.save(); g.globalAlpha = 1 - k * k;
      g.font = `bold ${(f.big ? 14 : 12) * S}px "Microsoft YaHei UI", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = 3 * S; g.strokeStyle = 'rgba(40,80,90,0.55)'; g.lineJoin = 'round';
      g.strokeText(f.text, f.x, f.y - k * 18 * S);
      g.fillStyle = f.color; g.fillText(f.text, f.x, f.y - k * 18 * S);
      g.restore();
    }
  }

  function drawPill(g, cx, cy, text, bg, fg) {
    g.save();
    g.font = `bold ${Math.round(11 * Math.max(0.9, S))}px "Microsoft YaHei UI", sans-serif`;
    const w = g.measureText(text).width + 14 * S, h = 18 * S;
    const x = clamp(cx - w / 2, 3, W - w - 3), y = clamp(cy - h / 2, TOP + 2, H - h - 2);
    roundRect(g, x, y, w, h, h / 2);
    g.fillStyle = bg; g.fill();
    g.lineWidth = 1.5 * S; g.strokeStyle = bg === '#ffffff' ? '#cfe3e6' : 'rgba(255,255,255,0.9)'; g.stroke();
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, x + w / 2, y + h / 2 + 0.5);
    g.restore();
  }

  // ───── 钓上来的鱼：展示卡片 ─────
  let cardFish = null, cardTimer = null, cardCtx = null;
  function showCard(a) {
    cardFish = a;
    const card = $('catchCard'), tier = FD.TIER_MAP[a.sp.tier];
    const grade = FD.sizeGrade(a.sp, a.rec.size);
    card.style.setProperty('--c', tier.color);
    $('ccTitle').innerHTML = `<span style="color:${tier.color}">【${tier.name}】</span>${a.rec.shiny ? '✨' : ''}${escHtml(a.sp.name)}`;
    const clicks = rod ? rod.clicks : 0;
    $('ccMeta').textContent = `${a.rec.size} cm · 约 ${FD.formatWeight(FD.weightOf(a.sp, a.rec.size))}${grade ? ' · ' + grade : ''}${clicks ? ` · 拉了 ${clicks} 下` : ''}${a.session ? ` · 正在替 ${a.session.label || a.session.ag.project} 干活` : ''}`;
    $('ccDesc').textContent = a.sp.desc;
    $('ccSell').textContent = `卖 ${FD.coinValue(a.sp, a.rec.size, a.rec.shiny)}🪙`;
    card.classList.add('show');
    const c = $('ccCanvas');
    c.width = Math.round(c.clientWidth * DPR); c.height = Math.round(c.clientHeight * DPR);
    cardCtx = c.getContext('2d');
    a.cardFish = FR.createFish(a.rec, 40, theme.fish);
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => closeCard('back'), 12000);
  }
  function drawCardFish() {
    const c = $('ccCanvas'), w = c.clientWidth, h = c.clientHeight;
    cardCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cardCtx.clearRect(0, 0, w, h);
    FR.drawDisplayFish(cardCtx, cardFish.cardFish, time, { x: 0, y: 0, w, h }, { res: DPR * 1.2 });
  }
  function closeCard(action) {
    if (!cardFish) return;
    const a = cardFish;
    clearTimeout(cardTimer);
    $('catchCard').classList.remove('show');
    cardFish = null;
    if (action === 'basket') { if (a.session) releaseActor(a.session); api.setInPond(a.rec.uid, false); endRod(false); }
    else if (action === 'release') { if (a.session) releaseActor(a.session); api.sell(a.rec.uid).then((r) => r && r.ok && coinGain(r.coins)); endRod(false); }
    else endRod(true);
    assignFish();
  }
  document.querySelectorAll('#catchCard [data-cc]').forEach((b) => b.addEventListener('click', () => closeCard(b.dataset.cc)));

  // ───── 待选：鱼塘满了、和塘里同级的新鱼，等你挑 ─────
  let pendOpen = false, pendRec = null, pendIdx = 0, pendSel = null, pendHover = null, pendDraw = null, pendCtx = null, justSwapped = null;
  const pendingList = () => (state ? state.fish.filter((f) => f.pending).sort((a, b) => a.caughtAt - b.caughtAt) : []);

  function openPending(i) {
    const list = pendingList();
    if (!list.length) { closePending(); return; }
    if (cardFish) closeCard('back');
    if (drawOpen) closeDraw();
    closeMenu();
    pendIdx = clamp(i == null ? pendIdx : i, 0, list.length - 1);
    const f = list[pendIdx], sp = FD.SPECIES_MAP[f.speciesId], tier = FD.TIER_MAP[sp.tier];
    pendOpen = true; pendRec = f; pendSel = null;
    const card = $('pendCard');
    card.style.setProperty('--c', tier.color);
    $('pcIdx').textContent = list.length > 1 ? `第 ${pendIdx + 1} / ${list.length} 条` : '';
    $('pcTitle').innerHTML = `<span style="color:${tier.color}">【${tier.name}】</span>${f.shiny ? '✨' : ''}${escHtml(sp.name)}`;
    const grade = FD.sizeGrade(sp, f.size);
    $('pcMeta').textContent = `${f.size} cm · 约 ${FD.formatWeight(FD.weightOf(sp, f.size))}${grade ? ' · ' + grade : ''}`;
    $('pcSell').textContent = `卖掉 +${coinsRec(f)}🪙`;
    // 塘里的鱼：从最普通、最小的开始列
    const pond = state.fish.filter((x) => x.inPond).sort((a, b) => gradeRec(a) - gradeRec(b) || a.size - b.size);
    $('pcList').innerHTML = pond.map((x) => {
      const s2 = FD.SPECIES_MAP[x.speciesId], t2 = FD.TIER_MAP[s2.tier];
      return `<button data-uid="${x.uid}" style="--c:${t2.color}" title="【${t2.name}】${escHtml(s2.name)}，换下来得 ${coinsRec(x)} 金币"><span class="d"></span>${x.shiny ? '✨' : ''}${escHtml(s2.name)} ${x.size}cm<i>${coinsRec(x)}🪙</i></button>`;
    }).join('');
    const room = pond.length < state.settings.pondCapacity;      // 塘里刚空出位置：不用换，直接放
    $('pcSwap').disabled = !room;
    $('pcSwap').textContent = room ? '放进鱼塘' : '换进来';
    card.classList.add('show');
    $('pendBtn').classList.remove('show');
    const c = $('pcCanvas');
    c.width = Math.round(c.clientWidth * DPR); c.height = Math.round(c.clientHeight * DPR);
    pendCtx = c.getContext('2d');
    pendDraw = FR.createFish(f, 34, theme.fish);
    setIgnore(false);
    $('tip').classList.remove('show');
  }

  function closePending() {
    pendOpen = false; pendRec = null; pendSel = null; pendHover = null; pendDraw = null;
    $('pendCard').classList.remove('show');
    overlayDirty = true;
    updateCount();
  }

  /** 状态更新后：当前这条已经处理掉了就看下一条，没有了就关掉 */
  function refreshPending() {
    if (!pendOpen) return;
    const list = pendingList();
    if (!list.length) { closePending(); return; }
    const i = pendRec ? list.findIndex((f) => f.uid === pendRec.uid) : -1;
    const targetGone = pendSel && !state.fish.some((f) => f.uid === pendSel && f.inPond);
    if (i < 0 || targetGone) openPending(Math.min(pendIdx, list.length - 1));
    else $('pcIdx').textContent = list.length > 1 ? `第 ${i + 1} / ${list.length} 条` : '';
  }

  function selectPendTarget(uid) {
    pendSel = uid;
    for (const b of $('pcList').children) b.classList.toggle('on', b.dataset.uid === uid);
    const t = state.fish.find((f) => f.uid === uid);
    if (t) {
      $('pcSwap').disabled = false;
      $('pcSwap').textContent = `换掉${FD.SPECIES_MAP[t.speciesId].name}`;
      const b = [...$('pcList').children].find((x) => x.dataset.uid === uid);
      if (b) b.scrollIntoView({ block: 'nearest' });
    }
    overlayDirty = true;
  }

  function drawPendFish() {
    const c = $('pcCanvas'), w = c.clientWidth, h = c.clientHeight;
    pendCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
    pendCtx.clearRect(0, 0, w, h);
    FR.drawDisplayFish(pendCtx, pendDraw, time, { x: 0, y: 0, w, h }, { res: DPR * 1.2 });
  }

  /** 塘里被选中 / 鼠标指着的那条：画个圈，标上"换下" */
  function drawPendTarget(g) {
    if (!pendOpen) return;
    for (const [uid, sel] of [[pendHover, false], [pendSel, true]]) {
      const a = uid && actors.find((x) => x.rec.uid === uid);
      if (!a) continue;
      const f = a.fish;
      g.save();
      g.strokeStyle = sel ? '#ff8a3d' : 'rgba(255,170,80,0.8)'; g.lineWidth = 2 * S;
      g.setLineDash([4 * S, 3 * S]); g.lineDashOffset = -time * 20;
      g.beginPath(); g.ellipse(f.x, f.y, f.L * 0.8, f.L * 0.6, f.angle, 0, TAU); g.stroke();
      g.restore();
      if (sel) drawPill(g, f.x, f.y - f.L * 0.6 - 10 * S, `换下 +${coinsRec(a.rec)} 🪙`, '#ff8a3d', '#ffffff');
    }
  }

  $('pendBtn').addEventListener('click', () => openPending(0));
  $('pcList').addEventListener('click', (e) => { const b = e.target.closest('button[data-uid]'); if (b) selectPendTarget(b.dataset.uid); });
  $('pcList').addEventListener('mouseover', (e) => { const b = e.target.closest('button[data-uid]'); pendHover = b ? b.dataset.uid : null; });
  $('pcList').addEventListener('mouseleave', () => { pendHover = null; });
  document.querySelectorAll('#pendCard [data-pc]').forEach((b) => b.addEventListener('click', async () => {
    const f = pendRec;
    if (!f) return;
    const act = b.dataset.pc;
    if (act === 'later') { closePending(); return; }
    if (act === 'sell') {
      const r = await api.sell(f.uid);
      if (r && r.ok) coinGain(r.coins);
    } else if (act === 'swap') {
      const target = pendSel && actors.find((a) => a.rec.uid === pendSel);
      justSwapped = f.uid;
      const r = await api.swapIn(f.uid, pendSel);
      if (!r || !r.ok) { justSwapped = null; floater((r && r.msg) || '换不了', W / 2, H / 2, '#ff8a8a'); return; }
      if (target) {
        if (target.session) releaseActor(target.session);
        splash(target.fish.x, target.fish.y, null, false);
        const i = actors.indexOf(target); if (i >= 0) actors.splice(i, 1);
      }
      coinGain(r.coins);
    }
    refreshPending();
  }));


  document.querySelectorAll('.tools button').forEach((btn) => btn.addEventListener('click', () => {
    const act = btn.dataset.act;
    if (act === 'dex') api.openPanel('dex');
    else if (act === 'style') api.openPanel('style');
    else if (act === 'hide') api.hidePond();
    else if (act === 'pin' && state) api.setSettings({ alwaysOnTop: !state.settings.alwaysOnTop });
  }));
  $('statusPill').addEventListener('dblclick', () => api.openPanel('stats'));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (menuOpen) closeMenu(); else if (drawOpen) closeDraw(); else if (pendOpen) closePending(); else if (cardFish) closeCard('back'); else if (rod && (rod.phase === 'wait' || rod.phase === 'nibble')) retract('收竿'); else if (mode === 'fish') setMode('feed'); return; }
    if (e.ctrlKey || e.altKey || e.metaKey || e.target.tagName === 'SELECT') return;
    // 快捷键：F（或 D）钓一竿、T 十连竿
    const k = e.key.toLowerCase();
    if (k === 'f' || k === 'd') { doDraw(1); return; }
    if (k === 't') { doDraw(10); return; }
    if (!state || !state.dev) return;
    const tiers = { 1: 'common', 2: 'uncommon', 3: 'rare', 4: 'epic', 5: 'legendary', 6: 'mythic' };
    if (e.key === 'c') api.devCatch();
    else if (tiers[e.key]) api.devCatch(tiers[e.key]);
    else if (e.key === 'y') { const i = TH.THEMES.indexOf(theme); api.setSettings({ theme: TH.THEMES[(i + 1) % TH.THEMES.length].id }); }
  });

  // ───────────────────── 主进程事件 ─────────────────────
  api.onProgress((p) => { prog = p; progAt = performance.now(); renderStatus(); renderEta(); });
  api.onState((s) => { state = s; applyTheme(s.settings.theme); syncActors(); syncSessions(); refreshPending(); });
  api.onAgents((list) => { agents = list; syncSessions(); });
  /** 抽到鱼：进塘的一条条溅水花出现，被替换的溅水花消失，卖掉的飘金币 */
  api.onDraw((ev) => {
    if (!state || !P) return;
    const results = ev.results || [];
    const gone = new Set([...results.map((r) => r.replaced && r.replaced.uid), ...(ev.autoSold || []).map((x) => x.uid)].filter(Boolean));
    for (const r of results) if (!r.sold) state.fish.push(r.fish);
    if (gone.size) state.fish = state.fish.filter((f) => !gone.has(f.uid));
    for (const uid of gone) {
      const i = actors.findIndex((a) => a.rec.uid === uid);
      if (i >= 0) { const a = actors[i]; if (a.session) releaseActor(a.session); splash(a.fish.x, a.fish.y, null, false); actors.splice(i, 1); }
    }
    state.coins = ev.coins;
    results.filter((r) => r.fish.inPond && state.fish.some((f) => f.uid === r.fish.uid)).forEach((r, i) => {
      const at = randomPoint(0.3);
      const a = makeActor(r.fish, { at, splash: true });
      if (!a) return;
      a.depth = 0; a.appearAt = time + i * 0.16; a.splashColor = FD.TIER_MAP[r.tier].color; a.bigSplash = FD.tierRank(r.tier) >= 4;
      actors.push(a);
    });
    updateCount();
    if (results.length === 1) showBanner(results[0]); else showDrawSummary(ev);
    const earned = results.reduce((s, r) => s + (r.replaced ? r.replaced.coins : 0) + (r.sold || 0), 0) + (ev.autoSold || []).reduce((s, x) => s + x.coins, 0);
    if (earned) setTimeout(() => coinGain(earned), 500);
    if (drawOpen) showDrawResult(ev);
    refreshPending();
  });
  api.onCoin((ev) => { if (state) state.coins = ev.coins; coinGain(ev.gained); updateDrawCard(); });
  api.onNotice((n) => showNotice(n.text, n.sub, n.color, n.ms, false, n.action));
  api.onUpdate((u) => { if (state) state.update = u; });
  api.onDebug('hover', () => {
    const a = actors.find((x) => x.sp.tier === 'legendary') || actors[0];
    if (a) { mouse.x = a.fish.x; mouse.y = a.fish.y; updateTip(); }
  });
  api.onDebug('agents', (list) => { agents = list; syncSessions(); });
  api.onDebug('fishclick', () => fishingClick(rod ? rod.x : W / 2, rod ? rod.y : H / 2));
  api.onDebug('menu', () => { const a = actors.find((x) => !x.session) || actors[0]; openMenu(a ? a.fish.x : W / 2, a ? a.fish.y : H / 2); });
  api.onDebug('draw', (v) => { if (v === 'open') openDraw(); else if (v === 'close') closeDraw(); else doDraw(v); });
  api.onDebug('pending', (sel) => {
    closeMenu();
    if (sel === null) { closePending(); return; }
    if (!pendOpen) openPending(0);
    if (sel) { const b = $('pcList').firstElementChild; if (b) selectPendTarget(b.dataset.uid); }
  });
  window.__rod = () => (rod ? { phase: rod.phase, need: rod.need, progress: rod.progress } : null);
  api.onDebug('fishing', () => { setMode('fish'); const a = actors.filter((x) => !x.session).sort((p, q) => gradeOf(q) - gradeOf(p))[0]; if (a) castAt(a.fish.x, a.fish.y, a); });
  // 预热：让鱼先游一会儿再截图
  let readyResolve; window.__ready = new Promise((r) => { readyResolve = r; });
  window.__warmup = (sec) => { for (let i = 0; i < sec * 30; i++) { time += 1 / 30; for (const a of actors) updateActor(a, 1 / 30, null); } };

  document.body.dataset.theme = theme.id;
  window.addEventListener('resize', resize);
  api.getState().then((s) => {
    state = s;
    theme = TH.getTheme(THEME_OVERRIDE || s.settings.theme);
    document.body.dataset.theme = theme.id;
    prog = s.progress; progAt = performance.now();
    agents = s.agents || [];
    resize();
    syncActors(); syncSessions();
    renderStatus(); renderEta();
    loop();
    readyResolve();
  });
})();
