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
    for (const f of want) {
      const a = have.get(f.uid);
      if (a) { a.rec = f; next.push(a); } else { const n = makeActor(f); if (n) next.push(n); }
    }
    actors = next;
    if (P) assignFish();
    updateCount();
  }

  const wrap = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };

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
      a.target = randomPoint(0.16);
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

    const turn = (sw.mode === 'glide' ? 1.2 : 2.4) * (1 + a.burst);
    const want = Math.atan2(a.target.y - fish.y, a.target.x - fish.x);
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
    const col = AGENT_COLOR[st] || '#9ab3ba';
    const plain = st === 'working' || st === 'waiting';
    const fill = plain ? 'rgba(255,255,255,0.95)' : col;
    roundRect(g, bx, by, bw, bh, bh / 2);
    g.fillStyle = fill; g.fill();
    g.lineWidth = 1.5 * S; g.strokeStyle = plain ? (st === 'waiting' ? '#a9cfff' : '#cfe3e6') : 'rgba(255,255,255,0.9)'; g.stroke();
    const px = Math.max(bx + 8 * S, Math.min(bx + bw - 8 * S, f.x));
    g.beginPath();
    if (below) { g.moveTo(px - 4 * S, by + 0.5); g.lineTo(px, by - 4 * S); g.lineTo(px + 4 * S, by + 0.5); }
    else { g.moveTo(px - 4 * S, by + bh - 0.5); g.lineTo(px, by + bh + 4 * S); g.lineTo(px + 4 * S, by + bh - 0.5); }
    g.closePath(); g.fillStyle = fill; g.fill();
    g.fillStyle = plain ? (st === 'waiting' ? '#3d7fd6' : '#4f6f77') : '#ffffff';
    g.textAlign = 'center'; g.textBaseline = 'middle';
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
    g.fillStyle = s.state === 'needs_you' ? 'rgba(255,93,122,0.92)' : s.state === 'done' ? 'rgba(60,201,138,0.92)' : 'rgba(255,255,255,0.88)';
    g.fill();
    g.fillStyle = s.state === 'needs_you' || s.state === 'done' ? '#ffffff' : (s.ag.src === 'codex' ? '#2f8f86' : '#c8633e');
    g.textAlign = 'center'; g.textBaseline = 'middle';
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
    const sorted = actors.slice().sort((p, q) => q.depth - p.depth);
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
    const busy = sessions.size || particles.length || rod || mode === 'fish' || cardFish;
    if (busy || overlayDirty) {
      octx.setTransform(DPR, 0, 0, DPR, 0, 0);
      octx.clearRect(0, 0, W, H);
      drawSessionsOverlay(octx);
      drawRod(octx);
      drawParticles(octx, dt);
      overlayDirty = !!busy;
    }
    if (cardFish) drawCardFish();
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
    $('statusText').textContent = m.active ? (compact ? `干活中${x}` : `${names.join('+')} 干活中${x}`) : (compact ? '休息中' : 'AI 休息中');
    const projects = act.flatMap(([, s]) => (s.list || []).map((it) => it.label)).filter(Boolean);
    pill.title = m.active
      ? `AI 正在干活，你可以安心摸鱼～\n${[...new Set(projects)].map((p) => '· ' + p).join('\n')}\n共 ${m.sessions} 个会话${x ? `，多开加速${x}` : ''}，钓鱼进度在走`
      : '没有检测到 Claude / Codex 在干活，钓鱼进度暂停';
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
    $('count').textContent = `🐟 ${actors.length}/${state.fish.length}`;
    document.querySelector('[data-act="pin"]').classList.toggle('off', !state.settings.alwaysOnTop);
  }

  let bannerTimer = null;
  function showBanner(ev) {
    const sp = FD.SPECIES_MAP[ev.fish.speciesId], tier = FD.TIER_MAP[ev.tier];
    const b = $('banner');
    b.style.setProperty('--c', tier.color);
    const grade = FD.sizeGrade(sp, ev.fish.size);
    const tags = [ev.isNew ? 'NEW' : '', ev.fish.shiny ? '✨闪光' : '', grade].filter(Boolean).map((t) => `<span class="tag">${t}</span>`).join('');
    const rp = ev.replaced && FD.SPECIES_MAP[ev.replaced.speciesId];
    const sub = [ev.pity ? '保底触发！' : '', rp ? `替换了【${FD.TIER_MAP[rp.tier].name}】${rp.name}（放进鱼篓了）` : '', ev.fish.inPond ? '' : '没比塘里的鱼高级，先放进鱼篓'].filter(Boolean).join(' · ');
    b.innerHTML = `🎣 <span class="tier">【${tier.name}】</span>${sp.name} · ${ev.fish.size}cm${tags}${sub ? `<span class="sub">${sub}</span>` : ''}`;
    b.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => b.classList.remove('show'), FD.tierRank(ev.tier) >= 4 ? 7000 : 4500);
  }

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
    for (const el of [$('statusPill'), document.querySelector('.tools'), cardFish ? $('catchCard') : null]) {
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
      tip.innerHTML = `<b style="color:${AGENT_COLOR[ag.state]}">${SRC_NAME[ag.src] || 'AI'} · ${escHtml(ag.project)}</b> ${AGENT_TEXT[ag.state]}<span class="m">${what ? escHtml(what) + ' · ' : ''}${ago(ag.since)}开始 · ${hint}</span>${ss.actor ? `<span class="m">由 ${fishLine(ss.actor)} 代班</span>` : ''}`;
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
    const interactive = hud || insidePond(e.clientX, e.clientY, -0.12) || !!sessionAt(e.clientX, e.clientY);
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
    if (mode === 'fish') {                       // 钓鱼模式：点鱼把它钓上来；点水面下钩，附近的鱼会来咬
      if (!insidePond(x, y, 0.01) || rod) return;
      castAt(x, y, fishAt(x, y));
      return;
    }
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
  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const a = fishAt(e.clientX, e.clientY);
    api.contextMenu({
      x: e.clientX, y: e.clientY, mode, inPond: insidePond(e.clientX, e.clientY, 0.01),
      fish: a ? `【${FD.TIER_MAP[a.sp.tier].name}】${a.sp.name}` : null, uid: a ? a.rec.uid : null,
    });
  });

  let hintTimer = null;
  function setMode(m) {
    mode = m === 'fish' ? 'fish' : 'feed';
    document.body.classList.toggle('fishing', mode === 'fish');
    const b = $('banner');
    b.style.setProperty('--c', mode === 'fish' ? '#3d9cf0' : '#4fc8c0');
    b.innerHTML = mode === 'fish' ? '🎣 钓鱼模式<span class="sub">点一条鱼把它钓上来，点水面下钩等鱼咬 · 右键或 Esc 切回喂鱼</span>' : '🍤 喂鱼模式<span class="sub">点水面撒鱼食</span>';
    b.classList.add('show');
    clearTimeout(hintTimer); hintTimer = setTimeout(() => b.classList.remove('show'), 3000);
    overlayDirty = true;
  }

  function nearestFish(x, y, maxD) {
    let best = null, bd = maxD;
    for (const a of actors) { if (a.hooking) continue; const d = Math.hypot(a.fish.x - x, a.fish.y - y); if (d < bd) { bd = d; best = a; } }
    return best;
  }

  /** 下钩：target 是点中的鱼（直接咬钩），没有的话等附近的鱼游过来 */
  function castAt(x, y, target) {
    if (rod) return;
    rod = { phase: 'cast', t: 0, x, y, sx: Math.max(20, Math.min(W - 20, x + (Math.random() - 0.5) * 60 * S)), sy: 0, target: target || null, direct: !!target };
    if (target) { target.hooking = rod; target.flee = 0; }
  }

  function endRod(putBack) {
    if (!rod) return;
    const a = rod.target;
    if (a) {
      a.hooking = null; a.reelScale = null; a.reelAlpha = null;
      if (putBack && !actors.includes(a)) {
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

  function updateRod(dt) {
    if (!rod) return;
    rod.t += dt;
    const a = rod.target;
    if (rod.phase === 'cast') {
      if (a) { rod.x = a.fish.x; rod.y = a.fish.y; }
      if (rod.t >= 0.4) {
        rod.phase = 'wait'; rod.t = 0;
        ripples.push({ x: rod.x, y: rod.y, r: 2, max: 16 * S, t: 0, life: 0.9 });
      }
    } else if (rod.phase === 'wait') {
      if (!rod.target && rod.t % 0.5 < dt) { const n = nearestFish(rod.x, rod.y, 120 * S); if (n) { rod.target = n; n.hooking = rod; } }
      const b = rod.target;
      if (b && (rod.direct || Math.hypot(b.fish.x - rod.x, b.fish.y - rod.y) < b.fish.L * 0.45)) {
        rod.phase = 'bite'; rod.t = 0; rod.direct = true;
        rod.x = b.fish.x; rod.y = b.fish.y;
        for (let k = 0; k < 2; k++) ripples.push({ x: rod.x, y: rod.y, r: 3, max: 22 * S, t: -k * 0.2, life: 0.9 });
        for (const o of actors) if (o !== b && Math.hypot(o.fish.x - rod.x, o.fish.y - rod.y) < 60 * S) { o.flee = 1; o.target = randomPoint(0.2); }
      } else if (rod.t > 7) {
        if (rod.target) rod.target.hooking = null;
        rod.target = null; rod.phase = 'reel'; rod.t = 0;          // 没鱼咬钩，收线
      }
    } else if (rod.phase === 'bite') {                               // 咬钩挣扎
      if (a) { a.fish.x = rod.x + Math.sin(rod.t * 38) * 1.6 * S; a.fish.y = rod.y; a.fish.angle += Math.sin(rod.t * 24) * 0.12; a.fish.phase += dt * 22; a.fish.wag = 1.8; }
      if (rod.t > 0.9) { rod.phase = 'reel'; rod.t = 0; splash(rod.x, rod.y, null, false); }
    } else if (rod.phase === 'reel') {                               // 拉出水面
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
    }
  }

  function drawRod(g) {
    // 钓鱼模式下，鼠标悬停的鱼画个圈
    if (mode === 'fish' && !rod && mouse.x >= 0) {
      const a = fishAt(mouse.x, mouse.y);
      if (a) {
        g.save(); g.strokeStyle = 'rgba(61,156,240,0.9)'; g.lineWidth = 2 * S; g.setLineDash([4 * S, 3 * S]); g.lineDashOffset = -time * 20;
        g.beginPath(); g.ellipse(a.fish.x, a.fish.y, a.fish.L * 0.75, a.fish.L * 0.55, a.fish.angle, 0, TAU); g.stroke(); g.restore();
      }
    }
    if (!rod || rod.phase === 'show') return;
    let fx = rod.x, fy = rod.y;
    if (rod.phase === 'cast') { const k = Math.min(1, rod.t / 0.4); fx = rod.sx + (rod.x - rod.sx) * k; fy = rod.sy + (rod.y - rod.sy) * k - Math.sin(k * Math.PI) * 30 * S; }
    if (rod.phase === 'reel') { const k = Math.min(1, rod.t / 0.7); fy = rod.y - k * (rod.target ? 34 : 60) * S; }
    // 鱼线
    g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = 1.1 * S;
    g.beginPath(); g.moveTo(rod.sx, 0); g.quadraticCurveTo((rod.sx + fx) / 2, Math.min(fy, 0) + (fy - 0) * 0.55 + 10 * S, fx, fy); g.stroke();
    // 浮漂
    const r = 5.5 * S * (rod.phase === 'bite' ? 0.75 + 0.25 * Math.abs(Math.sin(rod.t * 30)) : 1);
    g.save(); g.beginPath(); g.arc(fx, fy, r, 0, TAU); g.clip();
    g.fillStyle = '#ffffff'; g.fillRect(fx - r, fy - r, r * 2, r * 2);
    g.fillStyle = '#ff5d5d'; g.fillRect(fx - r, fy - r, r * 2, r);
    g.restore();
    g.lineWidth = 1.4 * S; g.strokeStyle = '#8a3d45'; g.beginPath(); g.arc(fx, fy, r, 0, TAU); g.stroke();
    if (rod.phase === 'wait' && (time * 1.5) % 1 < 0.05) ripples.push({ x: rod.x, y: rod.y, r: 2, max: 12 * S, t: 0, life: 1 });
  }

  // ───── 钓上来的鱼：展示卡片 ─────
  let cardFish = null, cardTimer = null, cardCtx = null;
  function showCard(a) {
    cardFish = a;
    const card = $('catchCard'), tier = FD.TIER_MAP[a.sp.tier];
    const grade = FD.sizeGrade(a.sp, a.rec.size);
    card.style.setProperty('--c', tier.color);
    $('ccTitle').innerHTML = `<span style="color:${tier.color}">【${tier.name}】</span>${a.rec.shiny ? '✨' : ''}${escHtml(a.sp.name)}`;
    $('ccMeta').textContent = `${a.rec.size} cm${grade ? ' · ' + grade : ''}${a.session ? ` · 正在替 ${a.session.ag.project} 干活` : ''}`;
    $('ccDesc').textContent = a.sp.desc;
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
    else if (action === 'release') { if (a.session) releaseActor(a.session); api.release(a.rec.uid); endRod(false); }
    else endRod(true);
    assignFish();
  }
  document.querySelectorAll('#catchCard [data-cc]').forEach((b) => b.addEventListener('click', () => closeCard(b.dataset.cc)));

  api.onAction((act) => {
    if (act.type === 'mode') setMode(act.mode);
    else if (act.type === 'feed') dropFood(act.x, act.y);
    else if (act.type === 'hook') { const a = actors.find((x) => x.rec.uid === act.uid); if (a && !rod) { if (mode !== 'fish') setMode('fish'); castAt(a.fish.x, a.fish.y, a); } }
  });

  document.querySelectorAll('.tools button').forEach((btn) => btn.addEventListener('click', () => {
    const act = btn.dataset.act;
    if (act === 'dex') api.openPanel('dex');
    else if (act === 'style') api.openPanel('style');
    else if (act === 'hide') api.hidePond();
    else if (act === 'pin' && state) api.setSettings({ alwaysOnTop: !state.settings.alwaysOnTop });
  }));
  $('statusPill').addEventListener('dblclick', () => api.openPanel('stats'));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (cardFish) closeCard('back'); else if (mode === 'fish') setMode('feed'); return; }
    if (!state || !state.dev) return;
    const tiers = { 1: 'common', 2: 'uncommon', 3: 'rare', 4: 'epic', 5: 'legendary', 6: 'mythic' };
    if (e.key === 'c') api.devCatch();
    else if (tiers[e.key]) api.devCatch(tiers[e.key]);
    else if (e.key === 't') { const i = TH.THEMES.indexOf(theme); api.setSettings({ theme: TH.THEMES[(i + 1) % TH.THEMES.length].id }); }
  });

  // ───────────────────── 主进程事件 ─────────────────────
  api.onProgress((p) => { prog = p; progAt = performance.now(); renderStatus(); renderEta(); });
  api.onState((s) => { state = s; applyTheme(s.settings.theme); syncActors(); syncSessions(); });
  api.onAgents((list) => { agents = list; syncSessions(); });
  api.onCatch((ev) => {
    if (!state || !P) return;
    state.fish.push(ev.fish);
    if (ev.replaced) {   // 被替换的鱼溅起水花游走
      const old = state.fish.find((f) => f.uid === ev.replaced.uid);
      if (old) old.inPond = false;
      const i = actors.findIndex((a) => a.rec.uid === ev.replaced.uid);
      if (i >= 0) { const f = actors[i].fish; splash(f.x, f.y, null, false); actors.splice(i, 1); }
    }
    const at = randomPoint(0.3);
    const big = FD.tierRank(ev.tier) >= 4;
    splash(at.x, at.y, FD.TIER_MAP[ev.tier].color, big);
    if (ev.fish.inPond) { const a = makeActor(ev.fish, { at, splash: true }); if (a) { a.depth = 0; actors.push(a); } }
    updateCount();
    showBanner(ev);
  });
  api.onDebug('hover', () => {
    const a = actors.find((x) => x.sp.tier === 'legendary') || actors[0];
    if (a) { mouse.x = a.fish.x; mouse.y = a.fish.y; updateTip(); }
  });
  api.onDebug('agents', (list) => { agents = list; syncSessions(); });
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
