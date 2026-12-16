/*
 * 鱼塘主题（10 种风格）
 *
 * 每个主题定义：
 *   shape / margin   鱼塘形状与留白
 *   fish             鱼的绘制风格（配色、描边、眼睛、腮红、立体感、发光……）
 *   hud              顶部状态条的配色（CSS 变量）
 *   background(g,P)  静态背景（只画一次）
 *   surface(g,P)     画在鱼上方、水面范围内的静态层（可选）
 *   top(g,P)         画在最上层的静态层（可选，例如玻璃高光）
 *   pads(P)          漂浮物（荷叶、枫叶、小黄鸭……）
 *   under/over(ctx,P,t)  每帧动画（可选，务必保持轻量）
 * P 是鱼塘几何与工具：W H S cx cy rx ry R(th) point(th,d) path ring(off) rnd(seed) sprite(w,h,fn) cache
 */
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;

  // ───────────── 通用小工具 ─────────────
  function lilyPad(P, r, o) {
    o = o || {};
    const pad = 3 * P.S;
    const size = (r + pad) * 2;
    const c = P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2);
      const rot = o.rot || 0, notch = o.notch == null ? 0.22 : o.notch;
      if (o.shadow) { g.shadowColor = o.shadow; g.shadowBlur = 4 * P.S; g.shadowOffsetX = 1.5 * P.S; g.shadowOffsetY = 2.5 * P.S; }
      if (o.blur) g.filter = `blur(${o.blur}px)`;
      g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, r, rot + notch, rot - notch + TAU); g.closePath();
      if (o.gradient) { const rg = g.createRadialGradient(-r * 0.2, -r * 0.2, 0, 0, 0, r); rg.addColorStop(0, o.gradient[0]); rg.addColorStop(1, o.gradient[1]); g.fillStyle = rg; }
      else g.fillStyle = o.fill || '#93d66e';
      g.fill();
      g.shadowColor = 'transparent'; g.filter = 'none';
      if (o.stroke) { g.lineWidth = (o.strokeW || 1.8) * P.S; g.strokeStyle = o.stroke; g.lineJoin = 'round'; g.stroke(); }
      if (o.veins) {
        g.strokeStyle = o.veins; g.lineWidth = 0.9 * P.S; g.beginPath();
        for (let k = 1; k < 8; k++) { const a = rot + notch + (TAU - notch * 2) * k / 8; g.moveTo(0, 0); g.lineTo(Math.cos(a) * r * 0.85, Math.sin(a) * r * 0.85); }
        g.stroke();
      }
      if (o.hl) { g.fillStyle = o.hl; g.beginPath(); g.ellipse(-r * 0.3, -r * 0.35, r * 0.35, r * 0.18, -0.6, 0, TAU); g.fill(); }
      if (o.flower) o.flower(g, r);
    });
    return { c, size };
  }

  function cuteFlower(petal, stroke, center, S) {
    return (g, r) => {
      const fr = r * 0.32;
      g.fillStyle = petal; g.strokeStyle = stroke; g.lineWidth = 1.2 * S;
      for (let k = 0; k < 5; k++) { const t = k / 5 * TAU; g.beginPath(); g.arc(Math.cos(t) * fr * 0.9 + r * 0.1, Math.sin(t) * fr * 0.9, fr * 0.72, 0, TAU); g.fill(); if (stroke) g.stroke(); }
      g.fillStyle = center; g.beginPath(); g.arc(r * 0.1, 0, fr * 0.5, 0, TAU); g.fill();
    };
  }

  function placePads(P, spots, make) {
    const rnd = P.rnd(3);
    return spots.map(([th, d, k], i) => {
      const p = P.point(th, d);
      const { c, size } = make(i, 12 * P.S * k, rnd);
      return { c, size, x: p.x, y: p.y, ph: rnd() * TAU };
    });
  }

  function ringStones(g, P, o) {
    const rnd = P.rnd(o.seed || 11);
    const S = P.S;
    const stones = [];
    let th = rnd() * TAU;
    const end = th + TAU;
    while (th < end) {
      const rs = (o.min + rnd() * (o.max - o.min)) * S;
      const r0 = P.R(th);
      const off = (o.off || 0) * S + (rnd() - 0.3) * 2 * S;
      stones.push({ x: P.cx + Math.cos(th) * (P.rx * r0 + off), y: P.cy + Math.sin(th) * (P.ry * r0 + off), rs, rot: rnd() * TAU, sq: 0.72 + rnd() * 0.28, v: rnd() });
      th += (rs * (o.gap || 1.45)) / Math.hypot(Math.sin(th) * P.rx, Math.cos(th) * P.ry) + (o.sparse ? 0.35 + rnd() * 0.6 : 0);
    }
    stones.sort((a, b) => a.y - b.y);
    for (const s of stones) o.draw(g, s, rnd);
  }

  function grassTufts(g, P, n, color, off, seed) {
    const rnd = P.rnd(seed || 9), S = P.S;
    g.strokeStyle = color; g.lineWidth = 1.6 * S; g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const a = rnd() * TAU, r0 = P.R(a);
      const o = off * S * (0.5 + rnd() * 0.5);
      const x = P.cx + Math.cos(a) * (P.rx * r0 + o), y = P.cy + Math.sin(a) * (P.ry * r0 + o);
      g.beginPath();
      g.moveTo(x - 3 * S, y + 2 * S); g.lineTo(x - 1 * S, y - 2.5 * S);
      g.moveTo(x, y + 2 * S); g.lineTo(x, y - 4 * S);
      g.moveTo(x + 3 * S, y + 2 * S); g.lineTo(x + 1.2 * S, y - 2.5 * S);
      g.stroke();
    }
  }

  function glowDot(P, r, color) {
    return P.sprite(r * 2, r * 2, (g) => {
      const rg = g.createRadialGradient(r, r, 0, r, r, r);
      rg.addColorStop(0, color(1)); rg.addColorStop(0.25, color(0.8)); rg.addColorStop(1, color(0));
      g.fillStyle = rg; g.fillRect(0, 0, r * 2, r * 2);
    });
  }

  const blobShape = (th) => 1 + 0.03 * Math.sin(3 * th + 0.7) + 0.02 * Math.sin(5 * th + 2.1);
  const ellipseShape = () => 1;
  const squircle = (p) => (th) => Math.pow(Math.pow(Math.abs(Math.cos(th)), p) + Math.pow(Math.abs(Math.sin(th)), p), -1 / p);

  // ───────────── 10 个主题 ─────────────
  const THEMES = [
    // 1 ─ 奶油萌系
    {
      id: 'cream', swatch: ['#a8dc7c', '#8fdde6'], name: '奶油萌系', tags: ['2D', '萌'], desc: '草地 + 沙圈 + 浅水，粗描边大眼睛，软萌治愈',
      shape: blobShape, margin: [22, 4, 18],
      fish: { palette: 'cute', outline: 1, eyes: 'cute', blush: true, mouth: true, gloss: true },
      shadow: { color: 'rgba(40,120,130,0.18)', off: 1 }, ripple: '255,255,255',
      hud: { bg: 'rgba(255,255,255,0.92)', border: '#cdeff2', text: '#3d5a63', strong: '#4a8a93', bar: '#e3f3f5' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(5);
        const outer = P.ring(19 * S);
        g.fillStyle = '#a8dc7c'; g.fill(outer);
        g.lineWidth = 2.2 * S; g.strokeStyle = '#7cbf57'; g.stroke(outer);
        g.fillStyle = '#f7e6bd'; g.fill(P.ring(6 * S));
        const rg = g.createRadialGradient(P.cx, P.cy, 10, P.cx, P.cy, Math.max(P.rx, P.ry));
        rg.addColorStop(0, '#79d3dd'); rg.addColorStop(1, '#9fe6ea');
        g.fillStyle = rg; g.fill(P.path);
        g.lineWidth = 2.2 * S; g.strokeStyle = '#6cc6cf'; g.stroke(P.path);
        g.save(); g.clip(P.path);
        g.lineWidth = 7 * S; g.strokeStyle = 'rgba(255,255,255,0.28)'; g.stroke(P.path);
        for (let i = 0; i < 16; i++) {
          const p = P.point(rnd() * TAU, 0.25 + rnd() * 0.65);
          g.fillStyle = ['rgba(90,170,180,0.35)', 'rgba(110,185,190,0.3)', 'rgba(255,255,255,0.18)'][i % 3];
          g.beginPath(); g.ellipse(p.x, p.y, (2 + rnd() * 3) * S, (1.5 + rnd() * 2) * S, rnd() * TAU, 0, TAU); g.fill();
        }
        g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineCap = 'round'; g.lineWidth = 2.2 * S;
        for (const [th, d, len] of [[-2.3, 0.55, 16], [-2.05, 0.42, 9], [0.65, 0.6, 12], [2.5, 0.7, 10]]) {
          const p = P.point(th, d);
          g.beginPath(); g.arc(p.x, p.y + len * S, len * S, -Math.PI * 0.75, -Math.PI * 0.35); g.stroke();
        }
        g.restore();
        ringStones(g, P, {
          min: 4, max: 7.5, off: 3, sparse: true, seed: 21, draw: (g2, s) => {
            g2.fillStyle = ['#e3e1dc', '#d6d9de', '#eadfce', '#cfd8d2'][Math.floor(s.v * 4)];
            g2.beginPath(); g2.ellipse(s.x, s.y, s.rs, s.rs * 0.82, s.rot, 0, TAU); g2.fill();
            g2.lineWidth = 1.5 * S; g2.strokeStyle = '#b8b6ae'; g2.stroke();
            g2.fillStyle = 'rgba(255,255,255,0.6)'; g2.beginPath(); g2.ellipse(s.x - s.rs * 0.3, s.y - s.rs * 0.3, s.rs * 0.3, s.rs * 0.2, -0.5, 0, TAU); g2.fill();
          },
        });
        grassTufts(g, P, 9, '#6fb34c', 14, 9);
        for (let i = 0; i < 5; i++) {
          const a = rnd() * TAU, r0 = P.R(a), o = (12 + rnd() * 5) * S;
          const x = P.cx + Math.cos(a) * (P.rx * r0 + o), y = P.cy + Math.sin(a) * (P.ry * r0 + o);
          g.fillStyle = i % 2 ? '#ffffff' : '#ffc1d3';
          for (let k = 0; k < 5; k++) { const t = k / 5 * TAU; g.beginPath(); g.arc(x + Math.cos(t) * 2.2 * S, y + Math.sin(t) * 2.2 * S, 1.8 * S, 0, TAU); g.fill(); }
          g.fillStyle = '#ffd54f'; g.beginPath(); g.arc(x, y, 1.4 * S, 0, TAU); g.fill();
        }
      },
      pads(P) {
        return placePads(P, [[-2.45, 0.68, 1.25], [-0.45, 0.74, 1], [2.25, 0.7, 0.9], [0.95, 0.76, 1.05]], (i, r, rnd) =>
          lilyPad(P, r, { rot: rnd() * TAU, fill: '#93d66e', stroke: '#5fae46', hl: 'rgba(255,255,255,0.3)', flower: i === 0 ? cuteFlower('#ffb8cc', '#f07f9f', '#ffe17a', P.S) : null }));
      },
    },

    // 2 ─ 极简纯色
    {
      id: 'minimal', swatch: ['#ffffff', '#bfe3e8'], name: '极简纯色', tags: ['2D', '极简'], desc: '白色卡片 + 纯色水面，无描边小圆点眼睛，安静不打扰',
      shape: squircle(3.4), margin: [16, 6, 12],
      fish: { palette: 'flat', outline: 0, eyes: 'dot', blush: false, mouth: false, gloss: false, chub: 0.82 },
      shadow: { color: 'rgba(30,70,80,0.09)', off: 0.8 }, ripple: '255,255,255',
      hud: { bg: 'rgba(255,255,255,0.95)', border: '#eceff1', text: '#5b6b70', strong: '#5b6b70', bar: '#eef2f3' },
      background(g, P) {
        const S = P.S;
        g.save(); g.shadowColor = 'rgba(40,60,70,0.16)'; g.shadowBlur = 14 * S; g.shadowOffsetY = 4 * S;
        g.fillStyle = '#ffffff'; g.fill(P.ring(7 * S)); g.restore();
        const lg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy + P.ry);
        lg.addColorStop(0, '#e3f4f5'); lg.addColorStop(1, '#cbe9ed');
        g.fillStyle = lg; g.fill(P.path);
      },
      pads(P) {
        return placePads(P, [[-2.5, 0.72, 1], [0.7, 0.72, 0.8]], (i, r, rnd) => lilyPad(P, r, { rot: rnd() * TAU, fill: '#bfe3c9' }));
      },
    },

    // 3 ─ 水墨禅意
    {
      id: 'ink', swatch: ['#f4eee0', '#3a3a36'], name: '水墨禅意', tags: ['2D', '国风'], desc: '宣纸底色 + 枯笔池岸 + 墨色荷叶，鱼只留一抹朱红',
      shape: blobShape, margin: [20, 4, 14],
      fish: { palette: 'ink', outline: 0, eyes: 'dot', blush: false, mouth: false, gloss: false, soft: 0.5, chub: 0.85 },
      shadow: { color: 'rgba(60,60,55,0.1)', off: 1 }, ripple: '80,80,75',
      hud: { bg: 'rgba(246,240,226,0.95)', border: '#d8cfbb', text: '#3a3a36', strong: '#b8352c', bar: '#e6dfcf' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(17);
        g.fillStyle = '#f4eee0'; g.fill(P.ring(13 * S));
        const rg = g.createRadialGradient(P.cx, P.cy, 0, P.cx, P.cy, Math.max(P.rx, P.ry));
        rg.addColorStop(0, '#f2ede2'); rg.addColorStop(1, '#dedfd6');
        g.fillStyle = rg; g.fill(P.path);
        g.save(); g.clip(P.path);
        for (let i = 0; i < 7; i++) {
          g.fillStyle = 'rgba(70,80,80,0.05)';
          g.beginPath(); g.ellipse(P.cx + (rnd() - 0.5) * P.rx, P.cy + (rnd() - 0.5) * P.ry * 1.6, P.rx * (0.3 + rnd() * 0.4), 3 * S, 0, 0, TAU); g.fill();
        }
        g.restore();
        // 枯笔池岸
        g.lineCap = 'round';
        for (let i = 0; i < 110; i++) {
          const th0 = rnd() * TAU, len = 0.12 + rnd() * 0.45, off = (rnd() * 9 - 3) * S;
          g.lineWidth = (1 + rnd() * 5.5) * S;
          g.strokeStyle = `rgba(28,28,26,${0.04 + rnd() * 0.22})`;
          g.beginPath();
          for (let k = 0; k <= 8; k++) {
            const th = th0 + len * k / 8, r0 = P.R(th);
            const o = off + Math.sin(k * 0.9 + i) * 1.2 * S;
            const x = P.cx + Math.cos(th) * (P.rx * r0 + o), y = P.cy + Math.sin(th) * (P.ry * r0 + o);
            k ? g.lineTo(x, y) : g.moveTo(x, y);
          }
          g.stroke();
        }
        // 印章
        const sx = P.cx + P.rx * 0.82, sy = P.cy + P.ry * 0.62, sw = 13 * S, sh = 24 * S;
        g.fillStyle = '#c23a2e';
        g.beginPath(); g.roundRect ? g.roundRect(sx, sy, sw, sh, 2 * S) : g.rect(sx, sy, sw, sh); g.fill();
        g.fillStyle = '#f7efe3'; g.font = `bold ${9 * S}px "KaiTi", "STKaiti", serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('摸', sx + sw / 2, sy + sh * 0.29); g.fillText('鱼', sx + sw / 2, sy + sh * 0.72);
      },
      pads(P) {
        return placePads(P, [[-2.4, 0.66, 1.4], [-0.5, 0.72, 1], [2.3, 0.7, 1.15]], (i, r, rnd) =>
          lilyPad(P, r, {
            rot: rnd() * TAU, notch: 0.18, blur: 0.6 * P.S, gradient: ['rgba(80,105,90,0.55)', 'rgba(28,45,38,0.88)'], veins: 'rgba(15,25,20,0.3)',
            flower: i === 0 ? (g, rr) => {
              g.fillStyle = 'rgba(226,118,138,0.55)';
              for (let k = 0; k < 4; k++) { g.beginPath(); g.ellipse(rr * 0.15 + Math.cos(k * 1.6) * rr * 0.12, Math.sin(k * 1.6) * rr * 0.12, rr * 0.32, rr * 0.18, k * 0.8, 0, TAU); g.fill(); }
              g.fillStyle = 'rgba(200,80,100,0.6)'; g.beginPath(); g.arc(rr * 0.15, 0, rr * 0.1, 0, TAU); g.fill();
            } : null,
          }));
      },
    },

    // 4 ─ 日式庭院（微 3D）
    {
      id: 'zen', swatch: ['#5f8f50', '#1b5763'], name: '日式庭院', tags: ['微3D', '写实'], desc: '青苔地 + 立体石岸 + 深色池水，漂着几片红枫',
      shape: blobShape, margin: [24, 4, 20],
      fish: { palette: 'natural', outline: 0.45, eyes: 'small', blush: false, mouth: false, gloss: true, shade3d: true, chub: 0.85 },
      shadow: { color: 'rgba(0,25,30,0.3)', off: 1.7 }, ripple: '220,245,245',
      hud: { bg: 'rgba(247,241,232,0.95)', border: '#cdb99c', text: '#4a3f35', strong: '#8a4b2a', bar: '#e9dfd0' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(23);
        const outer = P.ring(21 * S);
        const mg = g.createRadialGradient(P.cx, P.cy, P.ry, P.cx, P.cy, Math.max(P.rx, P.ry) * 1.25);
        mg.addColorStop(0, '#5f8f50'); mg.addColorStop(1, '#3e6a38');
        g.fillStyle = mg; g.fill(outer);
        for (let i = 0; i < 160; i++) {
          const a = rnd() * TAU, r0 = P.R(a), o = (4 + rnd() * 17) * S;
          g.fillStyle = rnd() < 0.5 ? 'rgba(140,190,100,0.35)' : 'rgba(30,60,30,0.3)';
          g.beginPath(); g.arc(P.cx + Math.cos(a) * (P.rx * r0 + o), P.cy + Math.sin(a) * (P.ry * r0 + o), (0.8 + rnd() * 1.6) * S, 0, TAU); g.fill();
        }
        const wg = g.createRadialGradient(P.cx, P.cy + P.ry * 0.1, 5, P.cx, P.cy, Math.max(P.rx, P.ry));
        wg.addColorStop(0, '#1b5763'); wg.addColorStop(0.7, '#2a7b80'); wg.addColorStop(1, '#3f9a94');
        g.fillStyle = wg; g.fill(P.path);
        g.save(); g.clip(P.path);
        for (let i = 0; i < 40; i++) {
          const p = P.point(rnd() * TAU, 0.6 + rnd() * 0.35);
          g.fillStyle = `rgba(${150 + rnd() * 60},${150 + rnd() * 50},${130 + rnd() * 40},0.25)`;
          g.beginPath(); g.ellipse(p.x, p.y, (1.5 + rnd() * 3) * S, (1 + rnd() * 2) * S, rnd() * TAU, 0, TAU); g.fill();
        }
        g.restore();
        ringStones(g, P, {
          min: 7, max: 12, off: 4, gap: 1.3, seed: 31, draw: (g2, s) => {
            g2.save(); g2.fillStyle = 'rgba(0,0,0,0.3)'; g2.filter = `blur(${2 * S}px)`;
            g2.beginPath(); g2.ellipse(s.x + 2 * S, s.y + 3 * S, s.rs, s.rs * s.sq, s.rot, 0, TAU); g2.fill(); g2.restore();
            const c = 150 + s.v * 50;
            const rg = g2.createRadialGradient(s.x - s.rs * 0.35, s.y - s.rs * 0.4, s.rs * 0.1, s.x, s.y, s.rs * 1.1);
            rg.addColorStop(0, `rgb(${c + 60},${c + 58},${c + 50})`); rg.addColorStop(1, `rgb(${c - 50},${c - 50},${c - 55})`);
            g2.fillStyle = rg; g2.beginPath(); g2.ellipse(s.x, s.y, s.rs, s.rs * s.sq, s.rot, 0, TAU); g2.fill();
            if (s.v < 0.35) { g2.fillStyle = 'rgba(90,140,60,0.55)'; g2.beginPath(); g2.ellipse(s.x - s.rs * 0.1, s.y - s.rs * 0.45, s.rs * 0.55, s.rs * 0.25, s.rot, 0, TAU); g2.fill(); }
          },
        });
      },
      surface(g, P) {
        const S = P.S;
        g.filter = `blur(${6 * S}px)`; g.strokeStyle = 'rgba(0,20,25,0.5)'; g.lineWidth = 16 * S; g.stroke(P.path); g.filter = 'none';
        const rg = g.createRadialGradient(P.cx - P.rx * 0.35, P.cy - P.ry * 0.45, 0, P.cx - P.rx * 0.35, P.cy - P.ry * 0.45, P.rx * 0.7);
        rg.addColorStop(0, 'rgba(255,255,255,0.12)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = rg; g.fillRect(0, 0, P.W, P.H);
      },
      pads(P) {
        const S = P.S;
        const maple = (color, r) => {
          const size = r * 2 + 6 * S;
          return { size, c: P.sprite(size, size, (g) => {
            g.translate(size / 2, size / 2); g.rotate(Math.random() * TAU);
            g.shadowColor = 'rgba(0,0,0,0.35)'; g.shadowBlur = 3 * S; g.shadowOffsetX = 1.5 * S; g.shadowOffsetY = 2 * S;
            g.fillStyle = color; g.beginPath();
            for (let k = 0; k < 5; k++) {
              const a = -Math.PI / 2 + k / 5 * TAU, b = a + TAU / 10;
              const ro = r * (k === 0 ? 1 : k === 1 || k === 4 ? 0.85 : 0.65);
              g.lineTo(Math.cos(a) * ro, Math.sin(a) * ro); g.lineTo(Math.cos(b) * r * 0.32, Math.sin(b) * r * 0.32);
            }
            g.closePath(); g.fill();
            g.shadowColor = 'transparent';
            g.strokeStyle = 'rgba(120,30,10,0.5)'; g.lineWidth = 0.8 * S; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, r * 0.7); g.stroke();
          }) };
        };
        return placePads(P, [[-2.4, 0.66, 1.3], [-0.6, 0.7, 0.55], [2.3, 0.62, 0.5], [0.9, 0.76, 0.45]], (i, r, rnd) =>
          i === 0 ? lilyPad(P, r, { rot: rnd() * TAU, gradient: ['#7cba5c', '#4c8a3a'], stroke: '#3d6f2e', strokeW: 1, veins: 'rgba(40,80,30,0.35)', shadow: 'rgba(0,0,0,0.35)', flower: cuteFlower('#ffd6e0', null, '#ffd54f', S) })
            : maple(['#e0532f', '#f08a2a', '#d23f2a'][i % 3], r * 1.4));
      },
    },

    // 5 ─ 玻璃鱼缸（3D）
    {
      id: 'bowl', swatch: ['#e6f8fc', '#58bfd8'], name: '玻璃鱼缸', tags: ['3D', '鱼缸'], desc: '透明圆鱼缸，能看到缸壁里的水和彩色砂石，还有一只小黄鸭',
      shape: ellipseShape, margin: [20, 8, 46],
      fish: { palette: 'cute', outline: 0.8, eyes: 'cute', blush: true, mouth: true, gloss: true },
      shadow: { color: 'rgba(20,90,110,0.18)', off: 1.2 }, ripple: '255,255,255',
      hud: { bg: 'rgba(255,255,255,0.9)', border: '#cbe7f2', text: '#36627a', strong: '#2f86a8', bar: '#e2f1f7' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(41);
        const depth = 34 * S;
        const body = new Path2D(); body.ellipse(P.cx, P.cy + depth * 0.5, P.rx * 1.03, P.ry + depth * 0.62, 0, 0, TAU);
        g.save(); g.filter = `blur(${8 * S}px)`; g.fillStyle = 'rgba(30,50,60,0.28)';
        g.beginPath(); g.ellipse(P.cx, P.cy + P.ry + depth * 1.08, P.rx * 0.78, 8 * S, 0, 0, TAU); g.fill(); g.restore();
        const bg2 = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy + P.ry + depth * 1.1);
        bg2.addColorStop(0, '#9fe0ee'); bg2.addColorStop(1, '#3d9cbd');
        g.fillStyle = bg2; g.fill(body);
        g.save(); g.clip(body);
        const cols = ['#ffb3c6', '#ffe08a', '#a6e3ff', '#c5b3ff', '#ffffff', '#b8f2a6'];
        for (let i = 0; i < 160; i++) {
          const a = rnd() * Math.PI, rr = 0.85 + rnd() * 0.17;
          const x = P.cx + Math.cos(a) * P.rx * 1.02 * rr, y = P.cy + depth * 0.5 + Math.sin(a) * (P.ry + depth * 0.6) * rr;
          if (y < P.cy + P.ry * 0.55) continue;
          g.fillStyle = cols[i % cols.length]; g.globalAlpha = 0.85;
          g.beginPath(); g.ellipse(x, y, (1.6 + rnd() * 1.8) * S, (1.2 + rnd() * 1.2) * S, rnd() * TAU, 0, TAU); g.fill();
        }
        g.globalAlpha = 1;
        g.restore();
        g.lineWidth = 2.5 * S; g.strokeStyle = 'rgba(255,255,255,0.75)'; g.stroke(body);
        // 水面
        const sg = g.createRadialGradient(P.cx, P.cy, 5, P.cx, P.cy, P.rx);
        sg.addColorStop(0, '#8ad7e8'); sg.addColorStop(1, '#b9edf6');
        g.fillStyle = sg; g.fill(P.path);
        g.save(); g.clip(P.path);
        g.globalAlpha = 0.25;
        for (let i = 0; i < 60; i++) { const p = P.point(rnd() * TAU, rnd() * 0.9); g.fillStyle = cols[i % cols.length]; g.beginPath(); g.arc(p.x, p.y, (1 + rnd() * 1.5) * S, 0, TAU); g.fill(); }
        g.globalAlpha = 1;
        // 水草
        g.strokeStyle = 'rgba(60,160,90,0.45)'; g.lineWidth = 3 * S; g.lineCap = 'round';
        const sx = P.cx - P.rx * 0.55, sy = P.cy + P.ry * 0.3;
        for (let k = 0; k < 4; k++) { g.beginPath(); g.moveTo(sx + k * 4 * S, sy); g.quadraticCurveTo(sx + k * 4 * S + 8 * S, sy - 14 * S, sx + k * 5 * S - 2 * S, sy - (22 + k * 4) * S); g.stroke(); }
        g.restore();
        g.lineWidth = 5 * S; g.strokeStyle = 'rgba(225,246,252,0.85)'; g.stroke(P.ring(2.5 * S));
        g.lineWidth = 1.2 * S; g.strokeStyle = 'rgba(110,180,205,0.9)'; g.stroke(P.ring(5 * S)); g.stroke(P.path);
      },
      top(g, P) {
        const S = P.S, depth = 34 * S;
        g.lineCap = 'round';
        g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 5 * S;
        g.beginPath(); g.ellipse(P.cx, P.cy + depth * 0.5, P.rx * 0.95, P.ry + depth * 0.52, 0, Math.PI * 0.72, Math.PI * 0.95); g.stroke();
        g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 3 * S;
        g.beginPath(); g.ellipse(P.cx, P.cy + depth * 0.5, P.rx * 0.95, P.ry + depth * 0.52, 0, Math.PI * 0.12, Math.PI * 0.2); g.stroke();
        g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 2 * S;
        g.beginPath(); g.ellipse(P.cx, P.cy, P.rx * 0.97, P.ry * 0.94, 0, Math.PI * 1.15, Math.PI * 1.45); g.stroke();
      },
      under(ctx, P, t) {
        const S = P.S, bx = P.cx + P.rx * 0.5, by = P.cy + P.ry * 0.35;
        ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1 * S;
        for (let k = 0; k < 6; k++) {
          const ph = (t * 0.45 + k / 6) % 1;
          ctx.globalAlpha = 1 - ph;
          ctx.beginPath(); ctx.arc(bx + Math.sin(ph * 8 + k) * 3 * S, by - ph * 26 * S, (1 + ph * 2.5) * S, 0, TAU); ctx.stroke();
        }
        ctx.globalAlpha = 1;
      },
      pads(P) {
        const S = P.S;
        return placePads(P, [[-2.2, 0.62, 1]], () => {
          const size = 30 * S;
          return { size, c: P.sprite(size, size, (g) => {
            g.translate(size / 2, size / 2);
            g.fillStyle = 'rgba(0,60,80,0.18)'; g.beginPath(); g.ellipse(2 * S, 3 * S, 10 * S, 8 * S, 0, 0, TAU); g.fill();
            g.fillStyle = '#ffd84d'; g.strokeStyle = '#e0a800'; g.lineWidth = 1.5 * S;
            g.beginPath(); g.ellipse(0, 1 * S, 10 * S, 7.5 * S, 0, 0, TAU); g.fill(); g.stroke();
            g.beginPath(); g.arc(5 * S, -3 * S, 5 * S, 0, TAU); g.fill(); g.stroke();
            g.fillStyle = '#ff8c2a'; g.beginPath(); g.ellipse(10.5 * S, -3 * S, 2.6 * S, 1.6 * S, 0, 0, TAU); g.fill();
            g.fillStyle = '#26262e'; g.beginPath(); g.arc(6.5 * S, -5 * S, 1 * S, 0, TAU); g.fill(); g.beginPath(); g.arc(6.5 * S, -1 * S, 1 * S, 0, TAU); g.fill();
            g.fillStyle = 'rgba(255,255,255,0.6)'; g.beginPath(); g.ellipse(-4 * S, -2 * S, 3.5 * S, 1.5 * S, -0.4, 0, TAU); g.fill();
          }) };
        });
      },
    },

    // 6 ─ 像素复古
    {
      id: 'pixel', swatch: ['#38b764', '#41a6f6'], name: '像素复古', tags: ['2D', '像素'], desc: '低分辨率像素画，复古游戏机配色',
      shape: blobShape, margin: [22, 4, 18], pixel: 2, fishScale: 1.05,
      fish: { palette: 'pixel', outline: 1, outlineColor: '#1a1c2c', eyes: 'dot', blush: false, mouth: false, gloss: false },
      shadow: { color: 'rgba(20,40,80,0.25)', off: 1 }, ripple: '255,255,255',
      hud: { bg: '#f4f4f4', border: '#1a1c2c', text: '#1a1c2c', strong: '#b13e53', bar: '#d0d0d0', font: 'Consolas, "Courier New", monospace', radius: '3px' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(51);
        const outer = P.ring(19 * S);
        g.fillStyle = '#38b764'; g.fill(outer);
        g.save(); g.clip(outer);
        for (let i = 0; i < 260; i++) {
          const a = rnd() * TAU, r0 = P.R(a), o = rnd() * 19 * S;
          g.fillStyle = rnd() < 0.5 ? '#257179' : '#a7f070';
          const x = P.cx + Math.cos(a) * (P.rx * r0 + o), y = P.cy + Math.sin(a) * (P.ry * r0 + o);
          g.fillRect(Math.round(x / 2) * 2, Math.round(y / 2) * 2, 2, 2);
        }
        g.restore();
        g.fillStyle = '#ffcd75'; g.fill(P.ring(6 * S));
        g.fillStyle = '#41a6f6'; g.fill(P.path);
        g.save(); g.clip(P.path);
        g.fillStyle = '#3b8be0'; g.fill(P.ring(-26 * S));
        g.lineWidth = 8 * S; g.strokeStyle = '#73eff7'; g.stroke(P.path);
        g.fillStyle = '#f4f4f4';
        for (const [th, d] of [[-2.3, 0.5], [0.6, 0.55], [2.6, 0.65], [-0.9, 0.35]]) { const p = P.point(th, d); g.fillRect(p.x, p.y, 8, 2); g.fillRect(p.x + 2, p.y - 2, 4, 2); }
        g.restore();
        ringStones(g, P, { min: 4, max: 6, off: 3, sparse: true, seed: 52, draw: (g2, s) => { g2.fillStyle = '#566c86'; g2.fillRect(s.x - s.rs, s.y - s.rs * 0.7 + 2, s.rs * 2, s.rs * 1.4); g2.fillStyle = '#94b0c2'; g2.fillRect(s.x - s.rs, s.y - s.rs * 0.7, s.rs * 2, s.rs * 1.4); g2.fillStyle = '#f4f4f4'; g2.fillRect(s.x - s.rs * 0.7, s.y - s.rs * 0.6, s.rs * 0.7, 2); } });
      },
      pads(P) {
        return placePads(P, [[-2.45, 0.68, 1.2], [-0.45, 0.74, 0.9], [2.25, 0.7, 0.9]], (i, r, rnd) =>
          lilyPad(P, r, { rot: rnd() * TAU, fill: '#38b764', stroke: '#1a1c2c', strokeW: 1.4, flower: i === 0 ? cuteFlower('#ef7d57', null, '#ffcd75', P.S) : null }));
      },
    },

    // 7 ─ 夜光萤火
    {
      id: 'night', swatch: ['#1d3b2e', '#173a5e'], name: '夜光萤火', tags: ['2D', '夜间'], desc: '深夜的池塘，鱼儿微微发光，萤火虫在水面飞舞',
      shape: blobShape, margin: [22, 4, 18],
      fish: { palette: 'neon', outline: 0.5, eyes: 'cute', blush: false, mouth: false, gloss: true, glowAll: true },
      shadow: { color: 'rgba(0,0,0,0.3)', off: 1 }, ripple: '150,220,255',
      hud: { bg: 'rgba(16,30,52,0.9)', border: '#2a4a70', text: '#cfe6ff', strong: '#ffe27a', bar: '#24405f', doneBg: 'rgba(16,52,40,0.94)', needBg: 'rgba(60,18,34,0.94)' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(61);
        const outer = P.ring(19 * S);
        g.fillStyle = '#142a22'; g.fill(outer);
        g.lineWidth = 2 * S; g.strokeStyle = '#0b1813'; g.stroke(outer);
        const wg = g.createRadialGradient(P.cx, P.cy, 5, P.cx, P.cy, Math.max(P.rx, P.ry));
        wg.addColorStop(0, '#0a1830'); wg.addColorStop(1, '#173a5e');
        g.fillStyle = wg; g.fill(P.path);
        g.save(); g.clip(P.path);
        for (let i = 0; i < 45; i++) { const p = P.point(rnd() * TAU, rnd()); g.fillStyle = `rgba(255,255,255,${0.2 + rnd() * 0.6})`; g.beginPath(); g.arc(p.x, p.y, (0.5 + rnd() * 0.8) * S, 0, TAU); g.fill(); }
        const mx = P.cx + P.rx * 0.38, my = P.cy - P.ry * 0.28;
        const mg = g.createRadialGradient(mx, my, 0, mx, my, 26 * S);
        mg.addColorStop(0, 'rgba(255,250,220,0.55)'); mg.addColorStop(0.35, 'rgba(255,250,220,0.18)'); mg.addColorStop(1, 'rgba(255,250,220,0)');
        g.fillStyle = mg; g.fillRect(0, 0, P.W, P.H);
        g.fillStyle = 'rgba(255,250,225,0.85)'; g.beginPath(); g.arc(mx, my, 8 * S, 0, TAU); g.fill();
        g.restore();
        ringStones(g, P, { min: 4, max: 7, off: 3, sparse: true, seed: 62, draw: (g2, s) => {
          g2.fillStyle = '#34404f'; g2.beginPath(); g2.ellipse(s.x, s.y, s.rs, s.rs * 0.8, s.rot, 0, TAU); g2.fill();
          g2.fillStyle = 'rgba(160,190,230,0.25)'; g2.beginPath(); g2.ellipse(s.x - s.rs * 0.3, s.y - s.rs * 0.3, s.rs * 0.4, s.rs * 0.22, -0.5, 0, TAU); g2.fill();
        } });
        grassTufts(g, P, 12, '#24513c', 14, 63);
      },
      under(ctx, P, t) {
        const S = P.S, mx = P.cx + P.rx * 0.38, my = P.cy - P.ry * 0.28;
        ctx.strokeStyle = 'rgba(255,250,220,0.45)'; ctx.lineWidth = 1.2 * S; ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const y = my + (12 + k * 5) * S, w = (14 - k * 2.5) * S, x = mx + Math.sin(t * 1.5 + k) * 3 * S;
          ctx.moveTo(x - w / 2, y); ctx.lineTo(x + w / 2, y);
        }
        ctx.stroke();
      },
      over(ctx, P, t) {
        if (!P.cache.fly) P.cache.fly = glowDot(P, 9 * P.S, (a) => `rgba(230,255,140,${a})`);
        const c = P.cache.fly, sz = 18 * P.S;
        for (let k = 0; k < 9; k++) {
          const x = P.cx + P.rx * 1.02 * Math.sin(t * 0.07 * (k + 2) + k * 1.7);
          const y = P.cy + P.ry * 0.98 * Math.cos(t * 0.06 * (k + 3) + k * 2.3);
          ctx.globalAlpha = 0.35 + 0.65 * Math.max(0, Math.sin(t * 1.6 + k * 1.3));
          ctx.drawImage(c, x - sz / 2, y - sz / 2, sz, sz);
        }
        ctx.globalAlpha = 1;
      },
      pads(P) {
        return placePads(P, [[-2.45, 0.68, 1.25], [-0.45, 0.74, 1], [2.25, 0.7, 0.9]], (i, r, rnd) =>
          lilyPad(P, r, {
            rot: rnd() * TAU, fill: '#1d4a36', stroke: '#2f6e50', strokeW: 1.4, hl: 'rgba(160,230,200,0.12)',
            flower: i === 0 ? (g, rr) => { g.shadowColor = '#ff9ec4'; g.shadowBlur = 8 * P.S; cuteFlower('#ffb3d0', null, '#fff1a8', P.S)(g, rr); g.shadowColor = 'transparent'; } : null,
          }));
      },
    },

    // 8 ─ 糖果甜甜圈
    {
      id: 'candy', swatch: ['#ffa6cb', '#bfe9fb'], name: '糖果甜甜圈', tags: ['2D', '甜系'], desc: '粉色糖霜甜甜圈池岸，彩色糖针 + 马卡龙浮漂',
      shape: blobShape, margin: [22, 4, 18],
      fish: { palette: 'pastel', outline: 0.9, eyes: 'cute', blush: true, mouth: true, gloss: true },
      shadow: { color: 'rgba(150,110,200,0.16)', off: 1 }, ripple: '255,255,255',
      hud: { bg: 'rgba(255,244,249,0.95)', border: '#ffc2dc', text: '#b4507a', strong: '#e2588e', bar: '#ffe1ee' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(71);
        const outer = P.ring(19 * S);
        g.fillStyle = '#fff1df'; g.fill(outer);
        g.lineWidth = 2 * S; g.strokeStyle = '#efc79c'; g.stroke(outer);
        const icing = new Path2D();
        for (let k = 0; k <= 180; k++) {
          const th = k / 180 * TAU, r0 = P.R(th), o = (13 + Math.sin(th * 13) * 2.2 + Math.sin(th * 5 + 1) * 1.2) * S;
          const x = P.cx + Math.cos(th) * (P.rx * r0 + o), y = P.cy + Math.sin(th) * (P.ry * r0 + o);
          k ? icing.lineTo(x, y) : icing.moveTo(x, y);
        }
        icing.closePath();
        g.fillStyle = '#ffa6cb'; g.fill(icing);
        g.lineWidth = 1.5 * S; g.strokeStyle = '#f27fae'; g.stroke(icing);
        const cols = ['#ffffff', '#ffd166', '#7bdff2', '#b8f2a6', '#c3a6ff', '#ff6f91'];
        g.lineCap = 'round'; g.lineWidth = 2.2 * S;
        for (let i = 0; i < 60; i++) {
          const a = rnd() * TAU, r0 = P.R(a), o = (3 + rnd() * 8) * S;
          const x = P.cx + Math.cos(a) * (P.rx * r0 + o), y = P.cy + Math.sin(a) * (P.ry * r0 + o), ang = rnd() * TAU;
          g.strokeStyle = cols[i % cols.length];
          g.beginPath(); g.moveTo(x - Math.cos(ang) * 2.4 * S, y - Math.sin(ang) * 2.4 * S); g.lineTo(x + Math.cos(ang) * 2.4 * S, y + Math.sin(ang) * 2.4 * S); g.stroke();
        }
        const wg = g.createRadialGradient(P.cx, P.cy, 5, P.cx, P.cy, Math.max(P.rx, P.ry));
        wg.addColorStop(0, '#bfe9fb'); wg.addColorStop(1, '#d9f3fd');
        g.fillStyle = wg; g.fill(P.path);
        g.lineWidth = 2 * S; g.strokeStyle = '#f9c5dc'; g.stroke(P.path);
        g.save(); g.clip(P.path); g.fillStyle = 'rgba(255,255,255,0.45)';
        for (let y = P.cy - P.ry, row = 0; y < P.cy + P.ry; y += 22 * S, row++) for (let x = P.cx - P.rx + (row % 2) * 11 * S; x < P.cx + P.rx; x += 22 * S) { g.beginPath(); g.arc(x, y, 2.4 * S, 0, TAU); g.fill(); }
        g.restore();
      },
      pads(P) {
        const S = P.S;
        const macaron = (c1, c2, r) => {
          const size = r * 2 + 6 * S;
          return { size, c: P.sprite(size, size, (g) => {
            g.translate(size / 2, size / 2);
            g.fillStyle = 'rgba(150,110,200,0.18)'; g.beginPath(); g.arc(1.5 * S, 2.5 * S, r, 0, TAU); g.fill();
            g.fillStyle = c2; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
            g.fillStyle = c1; g.beginPath(); g.arc(0, -0.5 * S, r * 0.86, 0, TAU); g.fill();
            g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 1.4 * S; g.beginPath(); g.arc(0, 0, r * 0.93, 0, TAU); g.stroke();
            g.fillStyle = 'rgba(255,255,255,0.55)'; g.beginPath(); g.ellipse(-r * 0.3, -r * 0.35, r * 0.3, r * 0.16, -0.6, 0, TAU); g.fill();
          }) };
        };
        const cs = [['#b8f0d8', '#8edcbc'], ['#dcc6ff', '#c3a6ff'], ['#ffd3b5', '#ffb98c']];
        return placePads(P, [[-2.45, 0.68, 0.95], [-0.45, 0.74, 0.8], [2.25, 0.7, 0.85]], (i, r) => macaron(cs[i][0], cs[i][1], r));
      },
    },

    // 9 ─ 纸艺叠层（微 3D）
    {
      id: 'paper', swatch: ['#ead9b8', '#58aad3'], name: '纸艺叠层', tags: ['微3D', '纸艺'], desc: '一层层剪纸叠出来的池塘，投影营造纵深',
      shape: blobShape, margin: [20, 4, 16],
      fish: { palette: 'paper', outline: 0, eyes: 'dot', eyeColor: '#2f3a40', blush: false, mouth: false, gloss: false, chub: 0.9 },
      shadow: { color: 'rgba(20,50,70,0.32)', off: 1.7 }, ripple: '255,255,255',
      hud: { bg: 'rgba(248,242,230,0.96)', border: '#d9c7a3', text: '#6b5a3e', strong: '#3f8fb5', bar: '#ece2cc' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(81);
        g.save(); g.shadowColor = 'rgba(60,40,20,0.3)'; g.shadowBlur = 6 * S; g.shadowOffsetY = 3 * S;
        g.fillStyle = '#ead9b8'; g.fill(P.ring(15 * S)); g.restore();
        g.save(); g.shadowColor = 'rgba(60,40,20,0.25)'; g.shadowBlur = 4 * S; g.shadowOffsetY = 2 * S;
        g.fillStyle = '#a9d68e'; g.fill(P.ring(8 * S)); g.restore();
        const cols = ['#b7e2f0', '#94d1e8', '#73bedf', '#58aad3'];
        cols.forEach((c, i) => {
          g.save(); g.shadowColor = 'rgba(20,50,70,0.32)'; g.shadowBlur = 5 * S; g.shadowOffsetX = 1.5 * S; g.shadowOffsetY = 3 * S;
          g.fillStyle = c; g.fill(P.ring(-i * 8 * S)); g.restore();
        });
        g.fillStyle = 'rgba(255,255,255,0.05)';
        for (let i = 0; i < 400; i++) g.fillRect(rnd() * P.W, rnd() * P.H, 1, 1);
      },
      pads(P) {
        const S = P.S;
        return placePads(P, [[-2.45, 0.7, 1.25], [-0.45, 0.76, 1], [2.25, 0.72, 0.95]], (i, r, rnd) =>
          lilyPad(P, r, {
            rot: rnd() * TAU, fill: '#8ccf72', shadow: 'rgba(20,50,30,0.35)', veins: 'rgba(255,255,255,0.35)',
            flower: i === 0 ? (g, rr) => { g.shadowColor = 'rgba(0,0,0,0.25)'; g.shadowBlur = 2 * S; g.shadowOffsetY = 1 * S; cuteFlower('#ffffff', null, '#ffcf5a', S)(g, rr); g.shadowColor = 'transparent'; } : null,
          }));
      },
    },

    // 10 ─ 2.5D 木平台
    {
      id: 'deck', swatch: ['#d6a067', '#3e9fb2'], name: '2.5D 木平台', tags: ['2.5D', '木台'], desc: '木板平台围着方形水池，能看到池壁的厚度，角落摆着盆栽',
      shape: squircle(4), margin: [32, 16, 30],
      fish: { palette: 'cute', outline: 0.7, eyes: 'small', blush: true, mouth: false, gloss: true, shade3d: true },
      shadow: { color: 'rgba(0,40,50,0.24)', off: 1.3 }, ripple: '255,255,255',
      hud: { bg: 'rgba(253,246,236,0.95)', border: '#d9b48a', text: '#7a4f28', strong: '#2f8fa0', bar: '#f0e2cf' },
      clip(P) { const p = new Path2D(); p.addPath(P.path, new DOMMatrix().translate(0, 6 * P.S)); return p; },
      background(g, P) {
        const S = P.S, rnd = P.rnd(91);
        const deck = P.ring(20 * S);
        g.save(); g.translate(0, 8 * S); g.fillStyle = '#7d4f27'; g.fill(deck); g.restore();
        g.save(); g.filter = `blur(${5 * S}px)`; g.translate(0, 14 * S); g.fillStyle = 'rgba(0,0,0,0.18)'; g.fill(deck); g.restore();
        g.save(); g.translate(0, 8 * S); g.fillStyle = '#7d4f27'; g.fill(deck); g.restore();
        g.fillStyle = '#d6a067'; g.fill(deck);
        g.save(); g.clip(deck);
        const top = P.cy - P.ry - 24 * S, bottom = P.cy + P.ry + 24 * S, bh = 11 * S;
        for (let y = top, row = 0; y < bottom; y += bh, row++) {
          g.fillStyle = ['#d9a46b', '#cf985e', '#dcaa72', '#d39d63'][row % 4]; g.fillRect(0, y, P.W, bh);
          g.strokeStyle = 'rgba(140,85,40,0.28)'; g.lineWidth = 0.8 * S;          // 木纹
          for (let k = 0; k < 3; k++) { const yy = y + bh * (0.25 + k * 0.25) + (rnd() - 0.5) * 1.5 * S; g.beginPath(); g.moveTo(0, yy); g.bezierCurveTo(P.W * 0.3, yy + 1.5 * S, P.W * 0.6, yy - 1.5 * S, P.W, yy + 0.5 * S); g.stroke(); }
          g.strokeStyle = '#9b6532'; g.lineWidth = 1.4 * S;
          g.beginPath(); g.moveTo(0, y); g.lineTo(P.W, y); g.stroke();
          const x = (row % 2 ? 0.3 : 0.72) * P.W + (rnd() - 0.5) * 40 * S;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + bh); g.stroke();
          g.fillStyle = '#8a5a2e'; for (const xx of [x - 4 * S, x + 4 * S]) { g.beginPath(); g.arc(xx, y + bh / 2, 0.9 * S, 0, TAU); g.fill(); }
        }
        g.restore();
        g.lineWidth = 1.6 * S; g.strokeStyle = '#7a4a22'; g.stroke(deck);
        // 池壁 + 水面（水面比平台低一点，能看到上方池壁）
        g.fillStyle = '#8c8478'; g.fill(P.path);
        g.save(); g.clip(P.path);
        g.strokeStyle = 'rgba(0,0,0,0.15)'; g.lineWidth = 1 * S;
        for (let x = P.cx - P.rx; x < P.cx + P.rx; x += 12 * S) { g.beginPath(); g.moveTo(x, P.cy - P.ry); g.lineTo(x, P.cy - P.ry + 10 * S); g.stroke(); }
        g.translate(0, 6 * S);
        const wg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy + P.ry);
        wg.addColorStop(0, '#3e9fb2'); wg.addColorStop(1, '#5cc2cf');
        g.fillStyle = wg; g.fill(P.path);
        g.restore();
        g.lineWidth = 2 * S; g.strokeStyle = '#6a5a48'; g.stroke(P.path);
        // 盆栽
        const pot = (x, y, k) => {
          g.fillStyle = 'rgba(0,0,0,0.2)'; g.beginPath(); g.ellipse(x + 2 * S, y + 9 * S * k, 10 * S * k, 3.5 * S * k, 0, 0, TAU); g.fill();
          g.fillStyle = '#c2643a'; g.beginPath(); g.moveTo(x - 7 * S * k, y); g.lineTo(x + 7 * S * k, y); g.lineTo(x + 5 * S * k, y + 9 * S * k); g.lineTo(x - 5 * S * k, y + 9 * S * k); g.closePath(); g.fill();
          for (const [dx, dy, r, c] of [[-4, -4, 6, '#4f9a45'], [4, -5, 6, '#5fb04f'], [0, -9, 6.5, '#6cc35a']]) { g.fillStyle = c; g.beginPath(); g.arc(x + dx * S * k, y + dy * S * k, r * S * k, 0, TAU); g.fill(); }
        };
        pot(P.cx - P.rx - 6 * S, P.cy - P.ry - 2 * S, 1);
        pot(P.cx + P.rx + 8 * S, P.cy + P.ry - 6 * S, 0.85);
      },
      surface(g, P) {
        const rg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy - P.ry + 26 * P.S);
        rg.addColorStop(0, 'rgba(0,30,40,0.35)'); rg.addColorStop(1, 'rgba(0,30,40,0)');
        g.fillStyle = rg; g.fillRect(0, 0, P.W, P.H);
      },
      pads(P) {
        return placePads(P, [[-2.5, 0.72, 1.1], [0.6, 0.74, 0.9]], (i, r, rnd) =>
          lilyPad(P, r, { rot: rnd() * TAU, fill: '#86cc66', stroke: '#4f9a40', strokeW: 1.2, hl: 'rgba(255,255,255,0.3)', shadow: 'rgba(0,40,50,0.3)', flower: i === 0 ? cuteFlower('#ffd0dc', '#ee8aa6', '#ffe17a', P.S) : null }));
      },
    },
  ];

  for (const t of THEMES) t.fish = Object.assign({ id: t.id, outline: 1, eyes: 'cute', blush: false, mouth: false, gloss: false, shade3d: false, glowAll: false, soft: 0, chub: 1 }, t.fish);
  const MAP = Object.fromEntries(THEMES.map((t) => [t.id, t]));
  const getTheme = (id) => MAP[id] || THEMES[0];

  root.PondThemes = { THEMES, getTheme };
})(typeof self !== 'undefined' ? self : this);
