/*
 * 程序化画鱼 · 可爱简约风（俯视角）
 *
 * 每条鱼预渲染成两张小贴图：身体（含花纹、眼睛、腮红、描边）+ 尾巴。
 * 每帧只需要：两片胸鳍 → 旋转摆动的尾巴贴图 → 身体贴图，开销很小，适合常驻桌面。
 */
(function (root) {
  'use strict';
  const FD = root.FishData;
  const TAU = Math.PI * 2;

  // 各体型的"可爱"半宽（相对体长）、最宽处位置、尾柄宽度
  const SHAPES = {
    carp:     { hw: 0.30, xm: 0.25, tb: 0.30 },
    slim:     { hw: 0.23, xm: 0.25, tb: 0.32 },
    eel:      { hw: 0.14, xm: 0.10, tb: 0.55 },
    round:    { hw: 0.42, xm: 0.10, tb: 0.28 },
    disc:     { hw: 0.40, xm: 0.05, tb: 0.26 },
    koi:      { hw: 0.29, xm: 0.25, tb: 0.28 },
    long:     { hw: 0.21, xm: 0.15, tb: 0.42 },
    shark:    { hw: 0.22, xm: 0.20, tb: 0.30 },
    catfish:  { hw: 0.28, xm: 0.45, tb: 0.32 },
    puffer:   { hw: 0.42, xm: 0.05, tb: 0.26 },
    sturgeon: { hw: 0.19, xm: 0.05, tb: 0.38 },
    ray:      { hw: 0.62, xm: 0.00, tb: 0.20 },
  };

  // ───────────────────────── 工具 ─────────────────────────
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash3(a, b, c) {
    let h = (a * 374761393 + b * 668265263 + c * 2246822519) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const v = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(r, g, b) { return '#' + [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join(''); }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0; const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h /= 6;
    }
    return [h * 360, s, l];
  }
  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    const f = (p, q, t) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
    if (s === 0) return rgbToHex(l * 255, l * 255, l * 255);
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    return rgbToHex(f(p, q, h + 1 / 3) * 255, f(p, q, h) * 255, f(p, q, h - 1 / 3) * 255);
  }
  function rgba(hex, a) { const [r, g, b] = hexToRgb(hex); return `rgba(${r},${g},${b},${a})`; }
  const isHex = (c) => typeof c === 'string' && c[0] === '#';
  function shiftHue(hex, deg) {
    if (!isHex(hex)) return hex;
    let [h, s, l] = rgbToHsl(...hexToRgb(hex));
    if (s < 0.12 && (l > 0.86 || l < 0.12)) return hex;
    if (s < 0.25) { s = 0.45; h = 40 + deg * 0.3; }
    return hslToHex(h + deg, Math.min(1, s * 1.1), l);
  }
  // 把写实配色"可爱化"：更亮、更饱和一点，黑色变成柔和的深灰
  function cute(hex) {
    if (!isHex(hex)) return hex;
    let [h, s, l] = rgbToHsl(...hexToRgb(hex));
    if (s < 0.12) l = l + (0.8 - l) * 0.22;
    else { s = Math.min(1, s * 1.12 + 0.1); l = l + (0.64 - l) * 0.3; }
    return hslToHex(h, s, l);
  }
  function shade(hex, k) { const [h, s, l] = rgbToHsl(...hexToRgb(hex)); return hslToHex(h, Math.min(1, s * 1.05 + 0.05), Math.max(0.08, l * k)); }

  // 各风格的配色变换
  const hsl = (hex) => rgbToHsl(...hexToRgb(hex));
  const PALETTES = {
    cute,
    natural: (hex) => { if (!isHex(hex)) return hex; const [h, s, l] = hsl(hex); return hslToHex(h, Math.min(1, s * 1.08), l + (0.55 - l) * 0.1); },
    flat: (hex) => { if (!isHex(hex)) return hex; const [h, s, l] = hsl(hex); return hslToHex(h, s * 0.7 + 0.04, l + (0.72 - l) * 0.38); },
    ink: (hex) => {
      if (!isHex(hex)) return hex;
      const [h, s, l] = hsl(hex);
      if ((h < 22 || h > 335) && s > 0.45 && l > 0.25 && l < 0.8) return hslToHex(h, 0.72, 0.5);   // 只保留朱红
      const [r, g, b] = hexToRgb(hex); const y = (0.3 * r + 0.59 * g + 0.11 * b) / 255;
      return hslToHex(40, 0.06, 0.12 + y * 0.8);
    },
    neon: (hex) => { if (!isHex(hex)) return hex; const [h, s, l] = hsl(hex); if (s < 0.12) return l > 0.5 ? '#e6fbff' : '#5a6f9a'; return hslToHex(h, 1, Math.min(0.7, Math.max(0.55, l))); },
    pastel: (hex) => { if (!isHex(hex)) return hex; const [h, s, l] = hsl(hex); if (s < 0.12) return hslToHex(h, s, 0.7 + l * 0.25); return hslToHex(h, Math.min(0.85, s * 0.8 + 0.2), 0.74 + (l - 0.5) * 0.18); },
    paper: (hex) => { if (!isHex(hex)) return hex; const [h, s, l] = hsl(hex); return hslToHex(h, s * 0.82, l + (0.62 - l) * 0.32); },
    pixel: (hex) => { const c = hexToRgb(cute(hex)); return rgbToHex(...c.map((v) => Math.round(v / 48) * 48)); },
  };

  /** 鱼的绘制风格（由鱼塘主题决定） */
  const DEFAULT_STYLE = { id: 'cream', palette: 'cute', outline: 1, outlineColor: null, eyes: 'cute', blush: true, mouth: true, gloss: true, shade3d: false, glowAll: false, soft: 0, chub: 1 };

  // ───────────────────────── 外观解析 ─────────────────────────
  const lookCache = new Map();
  function resolveLook(sp, shiny, style) {
    style = style || DEFAULT_STYLE;
    const key = sp.id + (shiny ? '*' : '') + '|' + style.id;
    const pal = PALETTES[style.palette] || cute;
    if (lookCache.has(key)) return lookCache.get(key);
    const L = Object.assign({ finA: 0.75, tailLen: 0.28, pec: 0.14, pecType: 'normal', pattern: [], extras: {}, fx: {} }, JSON.parse(JSON.stringify(sp.look)));
    if (shiny) {
      const deg = 120 + (hashStr(sp.id) % 120);
      const f = (c) => shiftHue(c, deg);
      for (const k of ['body', 'back', 'fin', 'fin2', 'tailColor']) if (L[k]) L[k] = f(L[k]);
      L.pattern = L.pattern.map((p) => Object.assign({}, p, p.color ? { color: f(p.color) } : {}, p.colors ? { colors: p.colors.map(f) } : {}));
      if (L.tailPattern && L.tailPattern.spots) L.tailPattern.spots = f(L.tailPattern.spots);
      L.fx = Object.assign({}, L.fx, { sparkle: L.fx.sparkle ? f(L.fx.sparkle) : '#fff6c8' });
      if (L.fx.glow) L.fx.glow = f(L.fx.glow);
    }
    for (const k of ['body', 'back', 'fin', 'fin2', 'tailColor', 'edge']) if (L[k]) L[k] = pal(L[k]);
    L.pattern = L.pattern.map((p) => Object.assign({}, p, p.color ? { color: pal(p.color) } : {}, p.colors ? { colors: p.colors.map(pal) } : {}));
    if (L.tailPattern && L.tailPattern.spots) L.tailPattern.spots = pal(L.tailPattern.spots);
    if (L.fx.glow && style.palette === 'ink') L.fx = Object.assign({}, L.fx, { glow: null });
    L.pal = pal;
    const sh = SHAPES[L.shape] || SHAPES.carp;
    L.hw = sh.hw * (L.shape === 'ray' ? 1 : (style.chub || 1)); L.xm = sh.xm; L.tb = sh.tb;
    L.outline = style.outlineColor || shade(L.body, 0.55);
    L.finOutline = style.outlineColor || shade(L.tailColor || L.fin, 0.6);
    if (style.glowAll && !L.fx.glow) L.fx = Object.assign({}, L.fx, { glow: L.body, glowSoft: true });
    L.finAlpha = Math.max(0.72, L.finA);
    lookCache.set(key, L);
    return L;
  }

  /** 体长 cm → 鱼塘里的像素体长（不含尾巴） */
  function lengthPx(sp, sizeCm, scale) {
    scale = scale || 1;
    if (sp.look.displayPx) return sp.look.displayPx * 0.5 * scale;
    let px = 11.5 + 6.2 * Math.log(Math.max(1, sizeCm));
    if (sp.look.shape === 'ray') px *= 0.8;
    if (sp.look.shape === 'eel') px *= 1.1;
    return Math.max(15, Math.min(42, px)) * scale;
  }

  // ───────────────────────── 鱼实例 ─────────────────────────
  function createFish(rec, len, style) {
    const sp = FD.SPECIES_MAP[rec.speciesId] || FD.AGENT_SPECIES[rec.speciesId];
    style = style || DEFAULT_STYLE;
    return {
      uid: rec.uid, rec, sp, style, look: resolveLook(sp, !!rec.shiny, style), shiny: !!rec.shiny, seed: rec.seed || 1,
      L: len, x: 0, y: 0, angle: 0, phase: ((rec.seed || 1) % 1000) / 100, wag: 1, puff: 0, turn: 0,
      spr: null,
    };
  }
  function setLength(fish, len) { if (Math.abs(fish.L - len) > 0.01) { fish.L = len; fish.spr = null; } }

  // ───────────────────────── 贴图（只在创建时画一次） ─────────────────────────
  function bodyPath(g, look, a, W) {
    const xm = a * look.xm, tb = W * look.tb;
    g.beginPath();
    if (look.shape === 'ray') {
      g.moveTo(a * 0.9, -W * 0.18);
      g.quadraticCurveTo(a * 0.75, -W * 0.85, a * 0.05, -W);
      g.quadraticCurveTo(-a * 0.15, -W * 0.98, -a * 0.35, -W * 0.7);
      g.quadraticCurveTo(-a * 0.75, -W * 0.25, -a, 0);
      g.quadraticCurveTo(-a * 0.75, W * 0.25, -a * 0.35, W * 0.7);
      g.quadraticCurveTo(-a * 0.15, W * 0.98, a * 0.05, W);
      g.quadraticCurveTo(a * 0.75, W * 0.85, a * 0.9, W * 0.18);
      g.quadraticCurveTo(a * 1.12, W * 0.2, a * 1.05, W * 0.04);   // 两只小角
      g.quadraticCurveTo(a * 0.95, 0, a * 1.05, -W * 0.04);
      g.quadraticCurveTo(a * 1.12, -W * 0.2, a * 0.9, -W * 0.18);
      g.closePath();
      return;
    }
    g.moveTo(a, 0);
    g.bezierCurveTo(a, -W * 0.66, xm + (a - xm) * 0.5, -W, xm, -W);
    g.bezierCurveTo(xm - (xm + a) * 0.45, -W, -a * 0.8, -tb * 1.15, -a, -tb);
    g.quadraticCurveTo(-a * 1.03, 0, -a, tb);
    g.bezierCurveTo(-a * 0.8, tb * 1.15, xm - (xm + a) * 0.45, W, xm, W);
    g.bezierCurveTo(xm + (a - xm) * 0.5, W, a, W * 0.66, a, 0);
    g.closePath();
  }

  function patternData(fish, idx, p) {
    const rnd = mulberry32(((fish.seed ^ (idx * 2654435761)) >>> 0) || 1);
    const out = [];
    if (p.type === 'spots') {
      const n = Math.max(2, Math.round((p.n || 10) * 0.55));
      const [r0, r1] = p.r || [0.1, 0.2];
      for (let i = 0; i < n; i++) out.push({ s: 0.14 + rnd() * 0.78, t: (rnd() * 2 - 1) * 0.7, r: (r0 + rnd() * (r1 - r0)) * 1.25 });
    } else if (p.type === 'patches') {
      const [r0, r1] = p.r || [0.5, 0.9];
      const n = Math.max(1, Math.round((p.n || 3) * (0.7 + rnd() * 0.5)));
      for (let i = 0; i < n; i++) {
        const s = 0.08 + (i + 0.2 + rnd() * 0.6) / n * 0.82, t = (rnd() * 2 - 1) * 0.45, r = r0 + rnd() * (r1 - r0);
        const blobs = [];
        for (let j = 0; j < 3; j++) blobs.push({ ds: (rnd() - 0.5) * 0.12, dt: (rnd() - 0.5) * 0.6, r: r * (0.6 + rnd() * 0.4), c: p.colors[Math.floor(rnd() * p.colors.length)] });
        out.push({ s, t, blobs });
      }
    } else if (p.type === 'stars') {
      for (let i = 0; i < 18; i++) out.push({ s: 0.05 + rnd() * 0.9, t: (rnd() * 2 - 1) * 0.75, r: 0.05 + rnd() * 0.07, c: rnd() < 0.3 ? '#bcd0ff' : rnd() < 0.5 ? '#ffe8c0' : '#ffffff' });
    }
    return out;
  }

  function drawPatterns(g, fish, look, a, W) {
    const X = (s) => a - s * 2 * a;            // s: 0 头 → 1 尾
    look.pattern.forEach((p, idx) => {
      const al = p.alpha == null ? 1 : Math.max(0.6, p.alpha);
      switch (p.type) {
        case 'spots':
          g.fillStyle = rgba(p.color, al);
          for (const d of patternData(fish, idx, p)) { g.beginPath(); g.arc(X(d.s), d.t * W, Math.max(0.8, d.r * W), 0, TAU); g.fill(); }
          break;
        case 'patches':
          g.globalAlpha = al;
          for (const d of patternData(fish, idx, p)) for (const b of d.blobs) {
            g.fillStyle = b.c; g.beginPath(); g.arc(X(d.s + b.ds), (d.t + b.dt) * W, b.r * W, 0, TAU); g.fill();
          }
          g.globalAlpha = 1;
          break;
        case 'bands':
          g.fillStyle = rgba(p.color, Math.max(al, 0.85));
          for (const [s0, s1] of p.at) {
            const x0 = X(s0), x1 = X(s1), bulge = (x1 - x0) * 0.6;
            g.beginPath();
            g.moveTo(x0, -W * 1.3); g.quadraticCurveTo(x0 + bulge, 0, x0, W * 1.3);
            g.lineTo(x1, W * 1.3); g.quadraticCurveTo(x1 + bulge, 0, x1, -W * 1.3);
            g.closePath(); g.fill();
            if (p.edge) { g.strokeStyle = p.edge; g.lineWidth = Math.max(1, W * 0.08); g.stroke(); }
          }
          break;
        case 'stripe': {
          const [s0, s1] = p.s || [0, 1];
          g.strokeStyle = rgba(p.color, Math.max(al, 0.8)); g.lineCap = 'round';
          g.lineWidth = Math.max(1, (p.width || 0.3) * W * 0.9);
          const t = (p.t || 0) * W * 0.8;
          g.beginPath(); g.moveTo(X(s0), t); g.lineTo(X(s1), t * 0.7); g.stroke();
          break;
        }
        case 'wavy':
          g.strokeStyle = rgba(p.color, al); g.lineWidth = Math.max(1, W * 0.1); g.lineCap = 'round';
          for (let j = 0; j < 3; j++) {
            const t0 = -0.5 + j * 0.5;
            g.beginPath();
            for (let k = 0; k <= 10; k++) { const x = X(0.08 + 0.84 * k / 10), y = (t0 + Math.sin(k * 1.4 + j) * 0.1) * W; k ? g.lineTo(x, y) : g.moveTo(x, y); }
            g.stroke();
          }
          break;
        case 'head': {
          g.fillStyle = p.color;
          const xh = X(p.s || 0.2);
          g.beginPath(); g.ellipse(a * 1.05, 0, a * 1.05 - xh, W * 1.25, 0, 0, TAU); g.fill();
          g.fillStyle = 'rgba(255,255,255,0.25)';
          for (let k = 0; k < 3; k++) { g.beginPath(); g.arc(a * 0.75 - k * a * 0.08, (k - 1) * W * 0.35, W * 0.13, 0, TAU); g.fill(); }
          break;
        }
        case 'scales': {
          if (!p.big) break;
          g.strokeStyle = rgba(p.color, Math.max(0.45, p.alpha || 0.5)); g.lineWidth = Math.max(0.8, W * 0.06);
          const step = a * 0.24;
          for (let x = a * 0.35; x > -a * 0.8; x -= step) for (const y of [-W * 0.45, 0, W * 0.45]) {
            g.beginPath(); g.arc(x, y, step * 0.5, Math.PI / 2 + 0.3, Math.PI * 1.5 - 0.3); g.stroke();
          }
          break;
        }
        case 'gradient': {
          const gr = g.createLinearGradient(a, 0, -a, 0);
          p.colors.forEach((c, i) => gr.addColorStop(p.stops ? p.stops[i] : i / (p.colors.length - 1), c));
          g.fillStyle = gr; g.fillRect(-a * 1.2, -W * 1.5, a * 2.4, W * 3);
          break;
        }
        case 'rainbow': {
          const gr = g.createLinearGradient(a, 0, -a, 0);
          for (let k = 0; k <= 6; k++) gr.addColorStop(k / 6, look.pal(hslToHex(k * 52, 0.85, 0.72)));
          g.fillStyle = gr; g.fillRect(-a * 1.2, -W * 1.5, a * 2.4, W * 3);
          break;
        }
        case 'stars': {
          const gr = g.createLinearGradient(a, 0, -a, 0);
          gr.addColorStop(0, look.pal('#3a4fa8')); gr.addColorStop(0.5, look.pal('#2a2470')); gr.addColorStop(1, look.pal('#5a2a8a'));
          g.fillStyle = gr; g.fillRect(-a * 1.2, -W * 1.5, a * 2.4, W * 3);
          for (const d of patternData(fish, idx, p)) { g.fillStyle = d.c; g.beginPath(); g.arc(X(d.s), d.t * W, Math.max(0.7, d.r * W), 0, TAU); g.fill(); }
          break;
        }
        case 'circuit':
          g.strokeStyle = rgba(p.color, 0.85); g.lineWidth = Math.max(1, W * 0.08); g.lineJoin = 'round'; g.lineCap = 'round';
          for (const t0 of [-0.45, 0.45]) {
            g.beginPath(); g.moveTo(X(0.15), t0 * W); g.lineTo(X(0.4), t0 * W); g.lineTo(X(0.5), t0 * W * 0.3); g.lineTo(X(0.85), t0 * W * 0.3); g.stroke();
            g.fillStyle = p.color; g.beginPath(); g.arc(X(0.15), t0 * W, W * 0.1, 0, TAU); g.fill();
          }
          break;
        case 'scutes':
          g.fillStyle = rgba(p.color, 0.9);
          for (let x = a * 0.6; x > -a * 0.85; x -= a * 0.2) { const r = W * 0.16; g.beginPath(); g.moveTo(x - r, 0); g.lineTo(x, -r); g.lineTo(x + r, 0); g.lineTo(x, r); g.closePath(); g.fill(); }
          break;
      }
    });
  }

  function drawHeadExtrasUnder(g, look, a, W, L, outlineW) {
    const ex = look.extras || {};
    g.lineWidth = outlineW; g.strokeStyle = look.outline; g.lineJoin = 'round';
    if (ex.hammer) {
      g.fillStyle = look.body;
      g.beginPath(); g.ellipse(a * 0.82, 0, L * 0.09, W * 1.75, 0, 0, TAU); g.fill(); g.stroke();
    }
    if (ex.bill) {
      g.fillStyle = look.back || look.body;
      const bl = ex.bill * L * 0.85;
      g.beginPath(); g.moveTo(a * 0.85, -W * 0.16); g.lineTo(a + bl, 0); g.lineTo(a * 0.85, W * 0.16); g.closePath(); g.fill(); g.stroke();
    }
    if (ex.snout) {
      g.fillStyle = look.body;
      const sl = ex.snout * L;
      g.beginPath(); g.moveTo(a * 0.8, -W * 0.45); g.quadraticCurveTo(a + sl * 0.7, -W * 0.25, a + sl, 0); g.quadraticCurveTo(a + sl * 0.7, W * 0.25, a * 0.8, W * 0.45); g.closePath(); g.fill(); g.stroke();
    }
  }

  function drawFace(g, look, a, W, L, style) {
    const ex = look.extras || {};
    const isRay = look.shape === 'ray';
    const eyes = style.eyes || 'cute';
    if (ex.whiskers) {
      g.strokeStyle = look.outline; g.lineWidth = Math.max(1, L * 0.025); g.lineCap = 'round';
      const wl = Math.min(ex.whiskers, 0.25) * L;
      for (const sd of [1, -1]) {
        g.beginPath(); g.moveTo(a * 0.9, sd * W * 0.35);
        g.quadraticCurveTo(a * 0.95 + wl * 0.3, sd * (W * 0.35 + wl * 0.7), a * 0.7, sd * (W * 0.45 + wl * 0.8));
        g.stroke();
      }
    }
    if (ex.antennae) {
      g.strokeStyle = '#3a4a2a'; g.lineWidth = Math.max(1, L * 0.03); g.lineCap = 'round';
      const al = ex.antennae * L;
      for (const sd of [1, -1]) {
        const ex2 = a + al * 0.55, ey2 = sd * (W * 0.25 + al * 0.55);
        g.beginPath(); g.moveTo(a * 0.85, sd * W * 0.3); g.quadraticCurveTo(a + al * 0.5, sd * W * 0.25, ex2, ey2); g.stroke();
        g.fillStyle = '#ff7aa8'; g.beginPath(); g.arc(ex2, ey2, Math.max(1.5, L * 0.05), 0, TAU); g.fill();
      }
    }
    // 腮红
    if (style.blush && !isRay && !ex.deadEyes) {
      g.fillStyle = 'rgba(255,120,150,0.42)';
      for (const sd of [1, -1]) { g.beginPath(); g.ellipse(a * 0.32, sd * W * 0.62, W * 0.2, W * 0.12, sd * 0.3, 0, TAU); g.fill(); }
    }
    // 大眼睛
    if (eyes === 'none') return;
    const er = Math.max(1.4, Math.min(W * 0.27, L * 0.085)) * (eyes === 'small' ? 0.78 : eyes === 'dot' ? 0.62 : 1);
    const ex0 = isRay ? a * 0.72 : ex.hammer ? a * 0.82 : a * 0.58;
    const ey0 = isRay ? W * 0.22 : ex.hammer ? W * 1.6 : W * 0.68;
    for (const sd of [1, -1]) {
      const x = ex0, y = sd * ey0;
      if (ex.deadEyes) {
        g.strokeStyle = '#4a4038'; g.lineWidth = Math.max(1, er * 0.45); g.lineCap = 'round';
        g.beginPath(); g.moveTo(x - er * 0.8, y - er * 0.8); g.lineTo(x + er * 0.8, y + er * 0.8); g.moveTo(x + er * 0.8, y - er * 0.8); g.lineTo(x - er * 0.8, y + er * 0.8); g.stroke();
        continue;
      }
      if (eyes === 'dot') {
        g.fillStyle = style.eyeColor || '#26262e'; g.beginPath(); g.arc(x, y, er, 0, TAU); g.fill();
        continue;
      }
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(x, y, er * 1.18, 0, TAU); g.fill();
      g.fillStyle = '#26262e'; g.beginPath(); g.arc(x + er * 0.1, y, er, 0, TAU); g.fill();
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(x + er * 0.4, y - er * 0.35, er * 0.38, 0, TAU); g.fill();
      if (eyes === 'cute') { g.beginPath(); g.arc(x - er * 0.3, y + er * 0.35, er * 0.16, 0, TAU); g.fill(); }
    }
    // 小嘴
    if (style.mouth && !isRay) {
      g.strokeStyle = shade(look.body, 0.4); g.lineWidth = Math.max(0.9, L * 0.022); g.lineCap = 'round';
      g.beginPath();
      if (ex.mouth) g.arc(a * 0.93, 0, W * 0.14, 0, TAU);
      else { g.moveTo(a * 0.9, -W * 0.13); g.quadraticCurveTo(a * 0.99, 0, a * 0.9, W * 0.13); }
      g.stroke();
    }
  }

  function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); return c; }

  function buildSprites(fish, res, silhouette) {
    const { look } = fish;
    const style = fish.style || DEFAULT_STYLE;
    const L = fish.L, a = L / 2, W = L * look.hw;
    const ex = look.extras || {};
    const outlineW = style.outline ? Math.max(1.1, L * 0.045) * style.outline : 0;
    const glow = !silhouette && look.fx.glow ? Math.max(4, L * (look.fx.glowSoft ? 0.16 : 0.22)) : 0;
    const front = a + Math.max(ex.bill ? ex.bill * L * 0.85 : 0, ex.snout ? ex.snout * L : 0, ex.antennae ? ex.antennae * L * 0.7 : 0, L * 0.06) + 3 + glow;
    const back = a + 3 + glow;
    const half = Math.max(W * 1.15, ex.hammer ? W * 1.9 : 0, ex.whiskers ? W * 0.5 + Math.min(ex.whiskers, 0.25) * L * 0.9 : 0, ex.antennae ? W * 0.3 + ex.antennae * L * 0.65 : 0) + 3 + glow;

    const body = makeCanvas((front + back) * res, half * 2 * res);
    const g = body.getContext('2d');
    g.scale(res, res); g.translate(back, half);
    if (silhouette) {
      g.fillStyle = silhouette; g.strokeStyle = silhouette; g.lineWidth = outlineW;
      drawHeadExtrasUnder(g, Object.assign({}, look, { body: silhouette, back: silhouette, outline: silhouette }), a, W, L, outlineW);
      bodyPath(g, look, a, W); g.fill(); g.stroke();
    } else {
      if (glow) {
        g.save(); g.shadowColor = look.fx.glow; g.shadowBlur = glow * res * 0.9;
        g.fillStyle = rgba(look.fx.glow, look.fx.glowSoft ? 0.6 : 0.9); bodyPath(g, look, a, W); g.fill(); g.restore();
      }
      if (style.soft) g.filter = `blur(${style.soft * res}px)`;
      drawHeadExtrasUnder(g, look, a, W, L, outlineW);
      bodyPath(g, look, a, W);
      g.fillStyle = look.body; g.fill();
      g.save(); g.clip();
      drawPatterns(g, fish, look, a, W);
      if (style.shade3d) {   // 微立体：中间亮、边缘暗
        const rg = g.createRadialGradient(a * 0.15, -W * 0.25, W * 0.2, 0, 0, a * 1.05);
        rg.addColorStop(0, 'rgba(255,255,255,0.18)'); rg.addColorStop(0.55, 'rgba(0,0,0,0)'); rg.addColorStop(1, 'rgba(0,0,0,0.32)');
        g.fillStyle = rg; g.fillRect(-a * 1.2, -W * 1.5, a * 2.4, W * 3);
      }
      if (style.gloss) {
        g.fillStyle = 'rgba(255,255,255,0.28)';   // 光泽
        g.beginPath(); g.ellipse(a * 0.15, -W * 0.38, a * 0.5, W * 0.22, -0.08, 0, TAU); g.fill();
      }
      g.restore();
      g.filter = 'none';
      if (outlineW) {
        bodyPath(g, look, a, W);
        g.lineWidth = outlineW; g.strokeStyle = look.outline; g.lineJoin = 'round'; g.stroke();
      }
      if (look.shape === 'ray') {
        g.fillStyle = rgba(look.edge || '#ffffff', 0.35);
        for (const sd of [1, -1]) { g.beginPath(); g.ellipse(-a * 0.05, sd * W * 0.45, a * 0.32, W * 0.16, sd * 0.4, 0, TAU); g.fill(); }
      }
      drawFace(g, look, a, W, L, style);
    }
    const tail = buildTail(fish, res, silhouette, W, L, outlineW, style);
    return { body, bx: back, by: half, tail, res, L, W, a, outlineW };
  }

  function buildTail(fish, res, silhouette, W, L, outlineW, style) {
    const { look } = fish;
    const type = look.tail;
    if (type === 'none') return null;
    const veil = type === 'veil';
    const T = L * Math.min(0.62, look.tailLen) * (veil ? 1.05 : 0.95);
    const tb = W * look.tb;
    const spread = veil ? T * 0.75 : type === 'double' ? T * 0.8 : type === 'lunate' ? T * 0.85 : type === 'round' ? T * 0.42 : T * 0.62;
    const pad = 3 + outlineW;
    const c = makeCanvas((T * 1.2 + pad * 2) * res, (spread * 2 + pad * 2 + tb) * res);
    const g = c.getContext('2d');
    const ox = T * 1.2 + pad, oy = spread + pad + tb / 2;
    g.scale(res, res); g.translate(ox, oy);
    const fill = silhouette || rgba(look.tailColor || look.fin, look.tailColor ? 1 : look.finAlpha);
    const stroke = silhouette || look.finOutline;

    if (type === 'whip') {
      g.strokeStyle = silhouette || look.outline; g.lineWidth = Math.max(1.2, L * 0.035); g.lineCap = 'round';
      g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(-T * 0.5, T * 0.08, -T * 1.1, 0); g.stroke();
      return { c, ox, oy };
    }
    const parts = [];
    const lobe = (ang, len, wid) => parts.push((p) => {
      p.save(); p.rotate(ang); p.beginPath();
      p.moveTo(0, -tb * 0.7);
      p.bezierCurveTo(-len * 0.4, -wid * 1.1, -len * 1.05, -wid * 1.0, -len, 0);
      p.bezierCurveTo(-len * 1.05, wid * 1.0, -len * 0.4, wid * 1.1, 0, tb * 0.7);
      p.closePath(); p.restore();
    });
    if (type === 'fork' || type === 'shark') {
      const ang = type === 'shark' ? 0.32 : 0.48;
      lobe(ang, T, T * 0.2); lobe(-ang, T * (type === 'shark' ? 0.8 : 1), T * 0.2);
    } else if (type === 'double') {
      lobe(0.42, T, T * 0.32); lobe(-0.42, T, T * 0.32);
    } else if (type === 'lunate') {
      lobe(0.85, T * 0.95, T * 0.15); lobe(-0.85, T * 0.95, T * 0.15);
    } else if (type === 'diamond') {
      lobe(0, T * 0.85, T * 0.42); lobe(0, T * 1.12, T * 0.14);
    } else if (veil) {
      parts.push((p) => {
        p.beginPath(); p.moveTo(0, -tb * 0.7);
        p.bezierCurveTo(-T * 0.3, -spread * 1.0, -T * 0.9, -spread * 1.05, -T * 1.05, -spread * 0.55);
        p.quadraticCurveTo(-T * 0.92, -spread * 0.28, -T * 1.1, 0);
        p.quadraticCurveTo(-T * 0.92, spread * 0.28, -T * 1.05, spread * 0.55);
        p.bezierCurveTo(-T * 0.9, spread * 1.05, -T * 0.3, spread * 1.0, 0, tb * 0.7);
        p.closePath();
      });
    } else {
      lobe(0, T, type === 'round' ? T * 0.36 : T * 0.52);
    }
    // 先描边再填充，重叠部分自然融合成一个轮廓
    if (style && style.soft) g.filter = `blur(${style.soft * res}px)`;
    if (outlineW) {
      g.lineJoin = 'round'; g.strokeStyle = stroke; g.lineWidth = outlineW * 2;
      for (const f of parts) { f(g); g.stroke(); }
    }
    g.fillStyle = fill;
    for (const f of parts) { f(g); g.fill(); }
    if (!silhouette) {
      if (look.fin2) {
        g.globalCompositeOperation = 'source-atop';
        const gr = g.createLinearGradient(0, 0, -T, 0);
        gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, rgba(look.fin2, 0.85));
        g.fillStyle = gr; g.fillRect(-T * 1.3, -spread * 1.3, T * 1.4, spread * 2.6);
        g.globalCompositeOperation = 'source-over';
      }
      if (veil || type === 'fan' || type === 'double') {
        g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = Math.max(0.8, L * 0.02); g.lineCap = 'round';
        g.beginPath();
        for (const k of [-0.5, 0, 0.5]) { g.moveTo(-T * 0.15, k * tb * 0.5); g.lineTo(-T * 0.75, k * spread * 0.75); }
        g.stroke();
      }
      if (look.tailPattern && look.tailPattern.spots) {
        g.fillStyle = look.tailPattern.spots;
        const rnd = mulberry32(fish.seed + 7);
        for (let k = 0; k < 5; k++) { g.beginPath(); g.arc(-T * (0.35 + rnd() * 0.5), (rnd() - 0.5) * spread * 1.1, Math.max(1, T * 0.08), 0, TAU); g.fill(); }
      }
    }
    g.filter = 'none';
    return { c, ox, oy };
  }

  function ensureSprites(fish, res, silhouette) {
    const key = res + '|' + (silhouette || '') + '|' + (fish.style ? fish.style.id : '');
    if (!fish.spr || fish.sprKey !== key || fish.spr.L !== fish.L) {
      fish.spr = buildSprites(fish, res, silhouette);
      fish.sprKey = key;
    }
    return fish.spr;
  }

  // ───────────────────────── 每帧绘制 ─────────────────────────
  function drawShadow(ctx, fish, ox, oy) {
    const a = fish.L / 2, W = fish.L * fish.look.hw;
    ctx.save();
    ctx.translate(fish.x + ox, fish.y + oy);
    ctx.rotate(fish.angle);
    ctx.beginPath(); ctx.ellipse(-a * 0.15, 0, a * 1.1, W * 0.85, 0, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function drawPecs(ctx, fish, spr) {
    const { look } = fish;
    if (!look.pec || look.shape === 'ray') return;
    const a = spr.a, W = spr.W, L = fish.L;
    const len = Math.max(L * 0.14, look.pec * L * (look.pecType === 'veil' ? 1.25 : 0.9));
    const wid = len * (look.pecType === 'veil' ? 0.42 : look.pecType === 'wing' ? 0.32 : 0.5);
    const flap = Math.sin(fish.phase * 0.9) * 0.3;
    ctx.fillStyle = rgba(look.fin, look.finAlpha);
    ctx.strokeStyle = look.finOutline; ctx.lineWidth = spr.outlineW * 0.8;
    const stroke = spr.outlineW > 0;
    for (const sd of [1, -1]) {
      ctx.save();
      ctx.translate(a * (look.pecType === 'wing' ? -0.05 : 0.15), sd * W * 0.8);
      ctx.rotate(sd * (2.4 + (look.pecType === 'wing' ? 0.2 : 0) + flap));
      if (look.pecType === 'spiky') {
        ctx.beginPath();
        for (let k = -2; k <= 2; k++) { ctx.moveTo(0, 0); ctx.lineTo(Math.cos(k * 0.22) * len * 1.3, Math.sin(k * 0.22) * len * 1.3); }
        ctx.strokeStyle = look.fin; ctx.lineWidth = Math.max(1, L * 0.03); ctx.lineCap = 'round'; ctx.stroke();
        ctx.strokeStyle = look.finOutline; ctx.lineWidth = spr.outlineW * 0.8;
      } else {
        ctx.beginPath(); ctx.ellipse(len * 0.5, 0, len * 0.55, wid, 0, 0, TAU); ctx.fill(); if (stroke) ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawSparkles(ctx, fish, time, color) {
    const a = fish.L / 2, W = fish.L * fish.look.hw;
    const n = fish.sp.tier === 'mythic' ? 4 : 3;
    ctx.fillStyle = color;
    const base = ctx.globalAlpha;
    for (let k = 0; k < n; k++) {
      const cyc = time * 0.8 + k / n, idx = Math.floor(cyc), ph = cyc - idx;
      const x = (hash3(fish.seed, k, idx) * 2 - 1) * a * 1.1;
      const y = (hash3(fish.seed, k + 17, idx) * 2 - 1) * W * 1.8;
      const s = Math.sin(ph * Math.PI);
      const r = Math.max(1.6, fish.L * 0.08) * s;
      ctx.globalAlpha = base * s;
      ctx.beginPath();
      ctx.moveTo(x, y - r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.quadraticCurveTo(x, y, x, y + r);
      ctx.quadraticCurveTo(x, y, x - r, y); ctx.quadraticCurveTo(x, y, x, y - r); ctx.fill();
    }
    ctx.globalAlpha = base;
  }

  /**
   * 画一条鱼（使用 fish.x / fish.y / fish.angle / fish.phase / fish.wag）
   * opt: { alpha, res, silhouette, noFx, scale }
   */
  function drawFish(ctx, fish, time, opt) {
    opt = opt || {};
    const spr = ensureSprites(fish, opt.res || 2, opt.silhouette || null);
    const { look } = fish;
    const wag = fish.wag;
    const yaw = Math.sin(fish.phase) * 0.08 * wag;
    ctx.save();
    ctx.translate(fish.x, fish.y);
    ctx.rotate(fish.angle + yaw);
    if (opt.scale && opt.scale !== 1) ctx.scale(opt.scale, opt.scale);
    if (opt.alpha != null && opt.alpha < 1) ctx.globalAlpha = opt.alpha;

    let glitch = 0;
    if (look.fx.glitch && !opt.noFx) {
      const gph = (time * 0.4 + (fish.seed % 97) / 97) % 1;
      if (gph < 0.06) glitch = (hash3(fish.seed, Math.floor(time * 24), 3) - 0.5) * fish.L * 0.15;
    }

    if (!opt.silhouette) drawPecs(ctx, fish, spr);

    if (spr.tail) {
      const sw = Math.sin(fish.phase - 1.1) * 0.42 * wag - yaw;
      ctx.save();
      ctx.translate(-spr.a + spr.outlineW * 0.5, 0);
      ctx.rotate(sw);
      if (look.tail === 'veil') ctx.scale(1, 1 + Math.sin(fish.phase * 0.6) * 0.08);
      ctx.drawImage(spr.tail.c, -spr.tail.ox, -spr.tail.oy, spr.tail.c.width / spr.res, spr.tail.c.height / spr.res);
      ctx.restore();
    }

    let sx = 1, sy = 1;
    if (look.extras && look.extras.puff) { sx = 1 + 0.18 * fish.puff; sy = 1 + 0.45 * fish.puff; }
    if (look.shape === 'ray') sy = 0.78 + 0.22 * Math.cos(fish.phase * 0.45);
    const bw = spr.body.width / spr.res, bh = spr.body.height / spr.res;
    ctx.save();
    if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
    if (look.fx.glow && !opt.noFx && !opt.silhouette) ctx.globalAlpha *= 0.9 + 0.1 * Math.sin(time * 2 + fish.seed);
    ctx.drawImage(spr.body, -spr.bx, -spr.by, bw, bh);
    if (glitch) { ctx.globalAlpha *= 0.45; ctx.drawImage(spr.body, -spr.bx + glitch, -spr.by - glitch * 0.3, bw, bh); }
    ctx.restore();

    if (look.extras && look.extras.puff && fish.puff > 0.3 && !opt.silhouette) {
      ctx.strokeStyle = look.outline; ctx.lineWidth = spr.outlineW * 0.8; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let k = 0; k < 14; k++) {
        const t = k / 14 * TAU, ex = Math.cos(t) * spr.a * sx * 0.95, ey = Math.sin(t) * spr.W * sy * 0.95;
        ctx.moveTo(ex, ey); ctx.lineTo(ex * (1 + 0.2 * fish.puff), ey * (1 + 0.25 * fish.puff));
      }
      ctx.stroke();
    }
    if (!opt.noFx && !opt.silhouette && look.fx.sparkle) drawSparkles(ctx, fish, time, look.fx.sparkle);
    ctx.restore();
  }

  /** 在矩形里画一条原地游动的展示鱼（头朝左） */
  function drawDisplayFish(ctx, fish, time, box, opt) {
    opt = opt || {};
    const { look } = fish;
    const ex = look.extras || {};
    const front = Math.max(ex.bill ? ex.bill * 0.85 : 0, ex.snout || 0, ex.antennae ? ex.antennae * 0.7 : 0) + 0.06;
    const back = look.tail === 'none' ? 0.03 : Math.min(0.62, look.tailLen) * 1.05;
    const totalLen = 1 + front + back;
    const halfW = look.shape === 'ray' ? look.hw * 0.95 : Math.max(look.hw * 1.15, ex.hammer ? look.hw * 1.9 : 0,
      look.tail === 'veil' || look.tail === 'double' ? Math.min(0.62, look.tailLen) * 0.8 : 0,
      (look.pec || 0) * (look.pecType === 'veil' ? 1.1 : 0.8) + look.hw * 0.8);
    const len = Math.min(box.w * 0.84 / totalLen, box.h * 0.84 / (2 * halfW));
    setLength(fish, Math.round(len * 2) / 2);
    fish.x = box.x + box.w / 2 - fish.L * (back - front) / 2;
    fish.y = box.y + box.h / 2 + Math.sin(time * 1.3 + fish.seed) * box.h * 0.02;
    fish.angle = Math.PI;
    fish.phase = time * 4.5 * ((fish.sp.swim && fish.sp.swim.speed) || 1) + (fish.seed % 10);
    fish.wag = 0.8;
    drawFish(ctx, fish, time, Object.assign({ res: (window.devicePixelRatio || 1) * 1.2 }, opt));
  }

  /** 命中测试：点是否落在鱼身上 */
  function hitTest(fish, px, py, pad) {
    const dx = px - fish.x, dy = py - fish.y;
    const c = Math.cos(-fish.angle), s = Math.sin(-fish.angle);
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    const a = fish.L / 2 + (pad || 0), W = fish.L * fish.look.hw + (pad || 0);
    return (lx / a) ** 2 + (ly / W) ** 2 < 1;
  }

  /** 切换风格：重新解析配色并丢弃旧贴图 */
  function setStyle(fish, style) {
    if (fish.style === style) return;
    fish.style = style || DEFAULT_STYLE;
    fish.look = resolveLook(fish.sp, fish.shiny, fish.style);
    fish.spr = null;
  }

  root.FishRender = { DEFAULT_STYLE, setStyle, createFish, setLength, drawFish, drawShadow, drawDisplayFish, lengthPx, resolveLook, hitTest, rgba, hslToHex, cute, shade };
})(typeof self !== 'undefined' ? self : this);
