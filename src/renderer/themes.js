/*
 * 鱼塘主题（8 种风格，全部是 3D 透视：看得到池沿的厚度、外壁和水深）
 *
 * 每个主题定义：
 *   shape / margin   鱼塘（水面）形状与留白 [左右, 上, 下]，单位是随窗口缩放的像素（× S）
 *   swatch           右键菜单里的两色色块 [池沿, 水]
 *   fish             鱼的绘制风格（配色、描边、眼睛、立体感……）
 *   hud              顶部状态条的配色（CSS 变量）
 *   clip(P)          鱼和水面特效的裁剪区域（可选，默认就是水面轮廓 P.path）
 *   background(g,P)  静态背景（只画一次）
 *   surface(g,P)     画在鱼上方、水面范围内的静态层（可选：水面反光、池沿投在水里的影子）
 *   top(g,P)         画在最上层的静态层（可选：压在水边的石头、玻璃高光、石灯笼）
 *   pads(P)          漂浮物（睡莲、鸡蛋花、柚子、浮蜡烛……）
 *   under/over(ctx,P,t)  每帧动画（可选，务必保持轻量）
 * P 是鱼塘几何与工具：W H S RD cx cy rx ry R(th) point(th,d) path ring(off) rnd(seed) sprite(w,h,fn) cache
 *
 * 光照约定（写实主题共用）：主光在左后上方，补光在左前上方，观察者在正前上方。
 * 所以池沿左边亮、右边暗，投影落在右下方——和鱼的影子方向一致。
 */
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;

  // ───────────── 数学 / 颜色 ─────────────
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function rgbOf(hex) { let h = hex.replace('#', ''); if (h.length === 3) h = h.replace(/./g, (c) => c + c); const n = parseInt(h, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const css = (c, a) => (a == null ? `rgb(${c.map((v) => Math.round(clamp(v, 0, 255))).join(',')})` : `rgba(${c.map((v) => Math.round(clamp(v, 0, 255))).join(',')},${a})`);
  const mixc = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
  const rgba = (hex, a) => css(rgbOf(hex), a);
  const WHITE = [255, 255, 255], BLACK = [0, 0, 0];

  // 世界坐标：x 向右、y 向后（屏幕上方）、z 向上
  const KEY = norm([-0.5, 0.32, 0.8]);     // 主光：左后上
  const FILL = norm([-0.35, -0.6, 0.72]);  // 补光：左前上（柔光箱）
  const VIEW = norm([0, -0.55, 0.84]);
  const H1 = norm([KEY[0] + VIEW[0], KEY[1] + VIEW[1], KEY[2] + VIEW[2]]);
  const H2 = norm([FILL[0] + VIEW[0], FILL[1] + VIEW[1], FILL[2] + VIEW[2]]);
  /** 法线 n 处的亮度（漫反射倍率）和高光（0~1） */
  function shadeAt(n, m) {
    m = m || {};
    const d = Math.max(0, dot(n, KEY)) + 0.45 * Math.max(0, dot(n, FILL));
    const sh = m.shin || 24;
    const s = Math.pow(Math.max(0, dot(n, H1)), sh) + 0.7 * Math.pow(Math.max(0, dot(n, H2)), sh);
    return [(m.amb == null ? 0.5 : m.amb) + (m.dif == null ? 0.6 : m.dif) * d, (m.spec || 0) * s];
  }

  const SY = 0.72;                                    // 透视：池沿等"水平"宽度在前后方向上看起来更窄
  const dpx = (P, v) => v * P.S * (P.RD || 1);       // 阴影/滤镜的模糊半径不受变换影响，要换算成画布像素

  // ───────────── 几何 ─────────────
  /**
   * 鱼塘形状向外偏移 off（像素，可以是 th => 像素）后的轮廓。
   * o.k 以中心缩放（收口用），o.dx/o.dy 平移，o.f(th) 额外的竖向偏移，o.sy 竖向偏移的透视系数
   */
  function contour(P, off, o) {
    o = o || {};
    const k = o.k || 1, dx = o.dx || 0, dy = o.dy || 0, f = o.f, n = o.n || 180, sy = o.sy == null ? SY : o.sy;
    const path = new Path2D();
    for (let i = 0; i <= n; i++) {
      const th = i / n * TAU, r = P.R(th), of = typeof off === 'function' ? off(th) : off;
      const x = P.cx + Math.cos(th) * (P.rx * r + of) * k + dx;
      const y = P.cy + Math.sin(th) * (P.ry * r + of * sy) * k + dy + (f ? f(th) : 0);
      i ? path.lineTo(x, y) : path.moveTo(x, y);
    }
    path.closePath();
    return path;
  }
  /** 轮廓上 th 处、向外偏移 off 的点 */
  function rim(P, th, off) { const r = P.R(th); return { x: P.cx + Math.cos(th) * (P.rx * r + off), y: P.cy + Math.sin(th) * (P.ry * r + off * SY) }; }
  /** 两条轮廓夹出来的环带（用 evenodd 填充） */
  function band(P, a, b, o) { const p = new Path2D(); p.addPath(contour(P, a, o)); p.addPath(contour(P, b, o)); return p; }
  /** 水面比池沿低 drop：远侧（上方）会露出一圈内壁 */
  const waterPath = (P, drop) => (drop ? contour(P, 0, { f: (th) => drop * Math.pow(Math.max(0, -Math.sin(th)), 0.75) }) : P.path);
  /** 收口后，让外壁底边仍然往下挪 depth */
  const footDy = (P, off, k, depth) => depth + (1 - k) * (P.ry + off * SY);

  const ellipseShape = () => 1;
  const squircle = (p) => (th) => Math.pow(Math.pow(Math.abs(Math.cos(th)), p) + Math.pow(Math.abs(Math.sin(th)), p), -1 / p);
  const organic = (th) => 1 + 0.045 * Math.sin(2 * th + 0.4) + 0.03 * Math.sin(3 * th + 2.2) + 0.015 * Math.sin(5 * th + 0.9);

  // ───────────── 通用绘制 ─────────────
  function speckle(g, rnd, n, box, cols, r0, r1) {
    for (const col of cols) {
      g.fillStyle = col; g.beginPath();
      for (let i = 0; i < n / cols.length; i++) {
        const x = box[0] + rnd() * (box[2] - box[0]), y = box[1] + rnd() * (box[3] - box[1]), r = r0 + rnd() * (r1 - r0);
        g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU);
      }
      g.fill();
    }
  }
  const pondBox = (P, m) => [P.cx - P.rx - m, P.cy - P.ry - m, P.cx + P.rx + m, P.cy + P.ry + m];

  /** 路径内侧的柔和阴影（池壁/石头挡住光线，水的边缘更暗） */
  function innerShadow(g, P, path, o) {
    g.save(); g.clip(path);
    g.shadowColor = o.color; g.shadowBlur = dpx(P, o.blur); g.shadowOffsetX = dpx(P, o.dx || 0); g.shadowOffsetY = dpx(P, o.dy || 0);
    const hole = new Path2D(); hole.rect(-P.W, -P.H, P.W * 3, P.H * 3); hole.addPath(path);
    g.fillStyle = '#000'; g.fill(hole, 'evenodd');
    g.restore();
  }

  /** 容器落在桌面上的影子：大片柔影 + 贴地的接触阴影 */
  function groundShadow(g, P, o) {
    const S = P.S, k = o.k || 1, a = o.alpha == null ? 0.3 : o.alpha, rgb = o.rgb || '18,26,34';
    const fy = footDy(P, typeof o.off === 'number' ? o.off : 20 * S, k, o.depth);
    g.save();
    g.filter = `blur(${dpx(P, o.blur || 11)}px)`; g.fillStyle = `rgba(${rgb},${a})`;
    g.fill(contour(P, o.off, { k: k * 0.98, dx: (o.dx == null ? 5 : o.dx) * S, dy: fy + (o.dy == null ? 6 : o.dy) * S }));
    g.filter = `blur(${dpx(P, 2.5)}px)`; g.fillStyle = `rgba(${rgb},${Math.min(0.6, a * 1.5)})`;
    g.fill(contour(P, o.off, { k, dx: 1 * S, dy: fy + 1.5 * S }));
    g.restore();
  }

  /**
   * 容器外壁：把 off 处的轮廓往下挤出 depth（taper 收口）。逐层叠片，越往下越暗，
   * 暗部会贴着轮廓走；再按方位角叠光照（左亮右暗、正面略暗、轮廓边缘压暗），纹理画在光照之前。
   */
  function wall(g, P, o) {
    const S = P.S, steps = Math.max(12, Math.round(o.depth / S * 1.4));
    const base = rgbOf(o.color), dark = rgbOf(o.dark || '#000000');
    const off = o.off, offN = typeof off === 'number' ? off : 20 * S;
    const c = P.sprite(P.W, P.H, (w) => {
      for (let i = steps; i >= 0; i--) {
        const t = i / steps, k = 1 - (o.taper || 0) * Math.pow(t, o.taperPow || 1.6);
        w.fillStyle = css(mixc(base, dark, (o.ao == null ? 0.4 : o.ao) * Math.pow(t, 1.3)));
        w.fill(contour(P, off, { k, dy: footDy(P, offN, k, o.depth * t) }));
      }
      w.globalCompositeOperation = 'source-atop';
      if (o.tex) o.tex(w);
      if (o.mat !== false) {
        const x0 = P.cx - P.rx - offN, x1 = P.cx + P.rx + offN;
        const lg = w.createLinearGradient(x0, 0, x1, 0);
        for (let i = 0; i <= 28; i++) {
          const f = i / 28, th = Math.acos(clamp(2 * f - 1, -1, 1));
          const n = norm([Math.cos(th), -Math.sin(th), o.tilt || 0]);
          let [v, s] = shadeAt(n, o.mat);
          const e = Math.abs(2 * f - 1);
          v *= 1 - (o.rimDark == null ? 0.35 : o.rimDark) * clamp((e - 0.86) / 0.14, 0, 1);
          const b = v + s;
          lg.addColorStop(f, b < 1 ? `rgba(0,0,0,${(1 - b).toFixed(3)})` : `rgba(255,255,255,${Math.min(0.6, b - 1).toFixed(3)})`);
        }
        w.fillStyle = lg; w.fillRect(0, 0, P.W, P.H);
      }
      for (const [pos, wid, a] of o.streak || []) {     // 釉面/抛光面上竖直的反光带
        const xa = lerp(P.cx - P.rx, P.cx + P.rx, pos);
        const sg = w.createLinearGradient(xa - wid * P.rx, 0, xa + wid * P.rx, 0);
        sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(0.5, `rgba(255,255,255,${a})`); sg.addColorStop(1, 'rgba(255,255,255,0)');
        w.fillStyle = sg; w.fillRect(0, 0, P.W, P.H);
      }
      if (o.after) o.after(w);
    });
    g.drawImage(c, 0, 0, P.W, P.H);
  }

  /**
   * 圆润的池沿/缸口：一圈圈描边，每圈用锥形渐变按方位角计算光照（漫反射 + 高光）。
   * o: { outer, inner（像素偏移）, color, phi(t) 截面法线角（0 朝外 → π/2 朝上 → π 朝内）, mat, steps }
   */
  function roundRim(g, P, o) {
    const steps = o.steps || 30, base = rgbOf(o.color), mat = o.mat || {};
    const phiOf = o.phi || ((t) => t * Math.PI);
    const lw = Math.abs(o.outer - o.inner) / steps * 2;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, off = lerp(o.outer, o.inner, t), phi = phiOf(t);
      const cg = g.createConicGradient(0, P.cx, P.cy);
      for (let k = 0; k <= 36; k++) {
        const a = k / 36 * TAU;                                    // 屏幕方位角
        const th = Math.atan2(Math.sin(a) * P.rx, Math.cos(a) * P.ry); // 对应到俯视的圆上的角度
        const n = [Math.cos(phi) * Math.cos(th), -Math.cos(phi) * Math.sin(th), Math.sin(phi)];
        const [v, s] = shadeAt(n, mat);
        cg.addColorStop(k / 36, css(base.map((c) => c * v + s * 255)));
      }
      g.strokeStyle = cg; g.lineWidth = Math.max(lw, 0.8 * P.S); g.stroke(contour(P, off));
    }
  }
  /** 平顶 + 两侧圆角的截面（牛鼻边） */
  const bullnose = (a, b) => (t) => (t < a ? (t / a) * Math.PI / 2 : t > 1 - b ? Math.PI / 2 + ((t - (1 - b)) / b) * Math.PI / 2 : Math.PI / 2);

  /**
   * 焦散：两层扭曲的 Voronoi 网格，取到相邻格子的距离差做亮线。低分辨率算一次再放大（自带柔化）。
   */
  function caustics(P, o) {
    o = o || {};
    const sc = 3, w = Math.ceil(P.W / sc), h = Math.ceil(P.H / sc);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    const img = g.createImageData(w, h), d = img.data;
    const rnd = P.rnd(o.seed || 5);
    const layers = (o.cells || [24, 13]).map((cs, li) => {
      const cell = cs * P.S, gw = Math.ceil(P.W / cell) + 3, gh = Math.ceil(P.H / 0.7 / cell) + 3;
      const pts = new Float32Array(gw * gh * 2);
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        pts[(j * gw + i) * 2] = (i - 1 + 0.12 + rnd() * 0.76) * cell;
        pts[(j * gw + i) * 2 + 1] = (j - 1 + 0.12 + rnd() * 0.76) * cell;
      }
      return { cell, gw, gh, pts, wt: li ? 0.5 : 1, ph: rnd() * 10 };
    });
    const [cr, cg, cb] = o.rgb || [255, 255, 255];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = x * sc, Y = y * sc;
      let I = 0;
      for (const L of layers) {
        const u = X + Math.sin(Y / L.cell * 1.7 + L.ph) * L.cell * 0.22;
        const v = Y / 0.7 + Math.sin(X / L.cell * 1.3 + L.ph) * L.cell * 0.22;
        const ci = Math.floor(u / L.cell) + 1, cj = Math.floor(v / L.cell) + 1;
        let f1 = 1e12, f2 = 1e12;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = ci + di, jj = cj + dj;
          if (ii < 0 || jj < 0 || ii >= L.gw || jj >= L.gh) continue;
          const k = (jj * L.gw + ii) * 2, ddx = L.pts[k] - u, ddy = L.pts[k + 1] - v, dd = ddx * ddx + ddy * ddy;
          if (dd < f1) { f2 = f1; f1 = dd; } else if (dd < f2) f2 = dd;
        }
        const e = (Math.sqrt(f2) - Math.sqrt(f1)) / L.cell;
        I += L.wt * Math.pow(clamp(1 - e / 0.14, 0, 1), 2);
      }
      const patch = 0.65 + 0.35 * Math.sin(X * 0.021 + 1) * Math.sin(Y * 0.027 + 2);   // 光斑有明有暗
      const p = (y * w + x) * 4;
      d[p] = cr; d[p + 1] = cg; d[p + 2] = cb; d[p + 3] = clamp(I * patch, 0, 1) * 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /**
   * 一池水（画在 water 路径里）：池底 → 焦散 → 水色（中央深、边缘浅，远处再深一点） → 池壁的内阴影
   */
  function fillWater(g, P, water, o) {
    g.save(); g.clip(water);
    if (o.floor) o.floor(g);
    const drawCaustic = () => {
      const c = caustics(P, o.caustic);
      g.save(); g.globalAlpha = o.caustic.alpha == null ? 0.5 : o.caustic.alpha; g.globalCompositeOperation = 'screen';
      g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, P.W, P.H); g.restore();
    };
    if (o.caustic && !o.caustic.after) drawCaustic();
    const rg = g.createRadialGradient(P.cx, P.cy + P.ry * 0.12, 0, P.cx, P.cy, Math.max(P.rx, P.ry) * 1.02);
    rg.addColorStop(0, rgba(o.deep, o.aDeep)); rg.addColorStop(0.6, rgba(o.mid || o.deep, (o.aDeep + o.aShallow) / 2)); rg.addColorStop(1, rgba(o.shallow, o.aShallow));
    g.save(); g.scale(1, P.ry / Math.max(P.rx, P.ry)); g.translate(0, P.cy * (Math.max(P.rx, P.ry) / P.ry - 1));
    g.fillStyle = rg; g.fillRect(-P.W, -P.H * 2, P.W * 3, P.H * 5); g.restore();
    const lg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy + P.ry * 0.3);
    lg.addColorStop(0, rgba(o.deep, o.far == null ? 0.3 : o.far)); lg.addColorStop(1, rgba(o.deep, 0));
    g.fillStyle = lg; g.fillRect(0, 0, P.W, P.H);
    if (o.caustic && o.caustic.after) drawCaustic();      // 浅色池底上，焦散画在水色之后才看得出来
    if (o.shadow !== false) innerShadow(g, P, water, Object.assign({ color: 'rgba(0,18,24,0.5)', blur: 12, dx: 5, dy: 7 }, o.shadow));
    g.restore();
  }

  /** 水面（画在鱼上方）：远处反射更多天光 + 池沿压在水面上的影子 + 一抹柔和的天光 */
  function waterSurface(g, P, water, o) {
    o = o || {};
    g.save(); g.clip(water);
    if (o.tint) { g.fillStyle = o.tint; g.fillRect(0, 0, P.W, P.H); }
    const sky = o.sky || '255,255,255';
    const fg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy + P.ry * 0.25);
    fg.addColorStop(0, `rgba(${sky},${o.fresnel == null ? 0.2 : o.fresnel})`); fg.addColorStop(1, `rgba(${sky},0)`);
    g.fillStyle = fg; g.fillRect(0, 0, P.W, P.H);
    if (o.rimShadow !== false) innerShadow(g, P, water, Object.assign({ color: 'rgba(0,22,28,0.38)', blur: 5, dx: 2.5, dy: 3.5 }, o.rimShadow));
    if (o.glint !== false) {
      const gx = P.cx - P.rx * 0.42, gy = P.cy - P.ry * 0.5;
      g.save(); g.translate(gx, gy); g.scale(1, 0.38);
      const gg = g.createRadialGradient(0, 0, 0, 0, 0, P.rx * 0.42);
      gg.addColorStop(0, `rgba(${sky},${o.glint || 0.14})`); gg.addColorStop(1, `rgba(${sky},0)`);
      g.fillStyle = gg; g.beginPath(); g.arc(0, 0, P.rx * 0.42, 0, TAU); g.fill(); g.restore();
    }
    g.restore();
  }

  /** P.path 与水面之间露出来的远侧内壁 */
  function innerWall(g, P, water, o) {
    g.save(); g.clip(P.path);
    const lg = g.createLinearGradient(0, P.cy - P.ry, 0, P.cy - P.ry + o.drop * 2.2);
    lg.addColorStop(0, o.top); lg.addColorStop(1, o.bottom);
    g.fillStyle = lg; g.fillRect(0, 0, P.W, P.H);
    if (o.tex) o.tex(g);
    // 内壁朝向和外壁相反：右侧内壁面朝左后方的主光，更亮
    const hg = g.createLinearGradient(P.cx - P.rx, 0, P.cx + P.rx, 0);
    hg.addColorStop(0, 'rgba(0,0,0,0.3)'); hg.addColorStop(0.5, 'rgba(0,0,0,0.05)'); hg.addColorStop(1, 'rgba(255,255,255,0.12)');
    g.fillStyle = hg; g.fillRect(0, 0, P.W, P.H);
    g.restore();
    // 水线：一道湿润的亮边
    g.save(); g.clip(P.path); g.beginPath(); g.rect(0, 0, P.W, P.cy); g.clip();
    g.strokeStyle = o.wet || 'rgba(255,255,255,0.28)'; g.lineWidth = 1 * P.S; g.stroke(water);
    g.restore();
  }

  /** 沿着整圈轮廓的高光/暗边：左上亮、右下暗 */
  function bevel(g, P, path, o) {
    const lg = g.createLinearGradient(P.cx - P.rx * 0.7, P.cy - P.ry * 1.3, P.cx + P.rx * 0.7, P.cy + P.ry * 1.3);
    lg.addColorStop(0, o.hi); lg.addColorStop(0.5, o.mid || 'rgba(255,255,255,0)'); lg.addColorStop(1, o.lo || 'rgba(0,0,0,0)');
    g.strokeStyle = lg; g.lineWidth = o.w * P.S; g.stroke(path);
  }

  /** 金属描边（金线/黄铜）：横向多段明暗交替，看起来像反光的金属 */
  function metalStroke(g, P, path, w, cols) {
    const lg = g.createLinearGradient(P.cx - P.rx * 1.1, 0, P.cx + P.rx * 1.1, 0);
    const c = cols || ['#7a5a26', '#f4dc98', '#b38b45', '#fff0c2', '#a07a38', '#e9cc84', '#6e5020'];
    c.forEach((col, i) => lg.addColorStop(i / (c.length - 1), col));
    g.strokeStyle = lg; g.lineWidth = w * P.S; g.stroke(path);
  }

  /** 大理石纹：雾状底纹 + 带分叉的随机游走纹路（每条先画一道模糊的晕，再画细芯） */
  function marbleVeins(g, P, rnd, o) {
    const S = P.S, box = o.box;
    g.save(); g.filter = `blur(${dpx(P, 7)}px)`;
    for (let i = 0; i < (o.clouds || 22); i++) {
      g.fillStyle = `rgba(${o.cloud || '140,136,130'},${0.03 + rnd() * 0.06})`;
      g.beginPath(); g.ellipse(lerp(box[0], box[2], rnd()), lerp(box[1], box[3], rnd()), (18 + rnd() * 60) * S, (5 + rnd() * 16) * S, -0.45 + rnd() * 0.3, 0, TAU); g.fill();
    }
    g.restore();
    g.lineCap = 'round'; g.lineJoin = 'round';
    const vein = (x, y, a, len, w, col, depth) => {
      const pts = [[x, y]];
      for (let k = 0; k < len; k++) { a += (rnd() - 0.5) * 0.55; x += Math.cos(a) * 3.5 * S; y += Math.sin(a) * 3.5 * S * 0.75; pts.push([x, y]); }
      const path = new Path2D(); pts.forEach(([px, py], i) => (i ? path.lineTo(px, py) : path.moveTo(px, py)));
      g.save(); g.filter = `blur(${dpx(P, 1.4)}px)`; g.strokeStyle = col(0.16); g.lineWidth = w * 4; g.stroke(path); g.restore();
      g.strokeStyle = col(0.42); g.lineWidth = w; g.stroke(path);
      if (depth < 2) for (let b = 0; b < 2; b++) if (rnd() < 0.65) { const p = pts[Math.floor(rnd() * pts.length)]; vein(p[0], p[1], a + (rnd() - 0.5) * 2, Math.floor(len * 0.4), w * 0.55, col, depth + 1); }
    };
    for (let i = 0; i < o.n; i++) {
      const gold = rnd() < (o.gold || 0);
      const col = gold ? (al) => `rgba(${o.goldRgb || '178,140,78'},${al * 1.2})` : (al) => `rgba(${o.vein || '96,94,92'},${al})`;
      vein(lerp(box[0], box[2], rnd()), lerp(box[1], box[3], rnd()), -0.55 + (rnd() - 0.5) * 0.9 + (rnd() < 0.5 ? Math.PI : 0), 14 + Math.floor(rnd() * 34), (0.45 + rnd() * 1.1) * S, col, 0);
    }
  }

  /** 冰裂纹（开片）：随机折线织成的网，浅一层深一层 */
  function crackle(g, P, rnd, o) {
    const S = P.S, box = o.box;
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const [n, col, w] of [[o.n, o.c1, 0.55], [Math.round(o.n * 0.45), o.c2, 0.8]]) {
      g.strokeStyle = col; g.lineWidth = w * S; g.beginPath();
      for (let i = 0; i < n; i++) {
        let x = lerp(box[0], box[2], rnd()), y = lerp(box[1], box[3], rnd()), a = rnd() * TAU;
        g.moveTo(x, y);
        for (let k = 0, m = 3 + Math.floor(rnd() * 6); k < m; k++) { a += (rnd() - 0.5) * 1.6; x += Math.cos(a) * (3 + rnd() * 6) * S; y += Math.sin(a) * (3 + rnd() * 6) * S * 0.75; g.lineTo(x, y); }
      }
      g.stroke();
    }
  }

  /** 卵石池底：每颗卵石一个小径向渐变 + 一点投影 */
  function pebbleFloor(g, P, rnd, o) {
    const S = P.S;
    g.fillStyle = o.base; g.fillRect(0, 0, P.W, P.H);
    const cols = o.cols.map(rgbOf);
    for (let i = 0; i < o.n; i++) {
      const x = P.cx + (rnd() * 2 - 1) * P.rx * 1.05, y = P.cy + (rnd() * 2 - 1) * P.ry * 1.08;
      const r = (o.r0 + rnd() * (o.r1 - o.r0)) * S, col = cols[Math.floor(rnd() * cols.length)];
      const rot = (rnd() - 0.5) * 0.8, sq = 0.55 + rnd() * 0.22;
      g.fillStyle = 'rgba(0,0,0,0.28)'; g.beginPath(); g.ellipse(x + 0.5 * S, y + 0.8 * S, r, r * sq, rot, 0, TAU); g.fill();
      const rg = g.createRadialGradient(x - r * 0.35, y - r * 0.35 * sq, 0, x, y, r);
      rg.addColorStop(0, css(mixc(col, WHITE, 0.35))); rg.addColorStop(0.6, css(col)); rg.addColorStop(1, css(mixc(col, BLACK, 0.3)));
      g.fillStyle = rg; g.beginPath(); g.ellipse(x, y, r, r * sq, rot, 0, TAU); g.fill();
    }
  }

  // ───────────── 漂浮物 ─────────────
  function placePads(P, spots, make) {
    const rnd = P.rnd(3);
    return spots.map(([th, d, k], i) => {
      const p = P.point(th, d);
      const { c, size } = make(i, 12 * P.S * k, rnd);
      return { c, size, x: p.x, y: p.y, ph: rnd() * TAU };
    });
  }

  /** 写实睡莲叶：透视压扁、放射叶脉、翘起的亮边、背光侧偏暗、水面投影、小水珠 */
  function lilyLeaf(P, r, o) {
    const S = P.S, pad = 5 * S, size = (r + pad) * 2;
    const c = P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2);
      const rot = o.rot || 0, notch = o.notch || 0.17, sq = o.sq || 0.78, ph = o.ph || 0;
      const leaf = new Path2D();
      leaf.moveTo(r * 0.06 * Math.cos(rot), r * 0.06 * Math.sin(rot) * sq);
      for (let k = 0; k <= 64; k++) {
        const a = rot + notch + (TAU - 2 * notch) * k / 64;
        const rr = r * (1 + 0.025 * Math.sin(a * 6 + ph) + 0.015 * Math.sin(a * 13 + ph * 2));
        leaf.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * sq);
      }
      leaf.closePath();
      g.save(); g.filter = `blur(${dpx(P, 1.5)}px)`; g.translate(1.8 * S, 2.6 * S); g.fillStyle = o.shadow || 'rgba(0,22,18,0.5)'; g.fill(leaf); g.restore();
      const rg = g.createRadialGradient(-r * 0.15, -r * 0.2 * sq, r * 0.04, 0, 0, r * 1.05);
      rg.addColorStop(0, o.c1); rg.addColorStop(0.62, o.c2); rg.addColorStop(1, o.c3);
      g.fillStyle = rg; g.fill(leaf);
      g.save(); g.clip(leaf);
      g.strokeStyle = o.vein || 'rgba(225,255,190,0.17)'; g.lineWidth = 0.55 * S; g.beginPath();
      for (let k = 0; k < 20; k++) { const a = rot + notch + (TAU - 2 * notch) * (k + 0.5) / 20; g.moveTo(0, 0); g.quadraticCurveTo(Math.cos(a + 0.06) * r * 0.5, Math.sin(a + 0.06) * r * 0.5 * sq, Math.cos(a) * r, Math.sin(a) * r * sq); }
      g.stroke();
      const sg = g.createLinearGradient(-r, -r * sq, r, r * sq);
      sg.addColorStop(0, 'rgba(255,255,240,0.14)'); sg.addColorStop(0.5, 'rgba(0,0,0,0)'); sg.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = sg; g.fill(leaf);
      g.lineWidth = 2.6 * S; g.strokeStyle = o.rim || 'rgba(200,235,150,0.4)'; g.stroke(leaf);
      g.restore();
      g.lineWidth = 0.6 * S; g.strokeStyle = o.edge || 'rgba(8,35,18,0.55)'; g.stroke(leaf);
      const rd = P.rnd(Math.round((o.ph || 1) * 1000));
      for (let k = 0; k < (o.drops || 0); k++) {
        const a = rd() * TAU, d = r * (0.25 + rd() * 0.5), x = Math.cos(a) * d, y = Math.sin(a) * d * sq, dr = (0.8 + rd() * 0.9) * S;
        g.fillStyle = 'rgba(0,40,20,0.3)'; g.beginPath(); g.arc(x + dr * 0.3, y + dr * 0.35, dr, 0, TAU); g.fill();
        g.fillStyle = 'rgba(230,255,235,0.35)'; g.beginPath(); g.arc(x, y, dr, 0, TAU); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.9)'; g.beginPath(); g.arc(x - dr * 0.35, y - dr * 0.35, dr * 0.32, 0, TAU); g.fill();
      }
      if (o.flower) o.flower(g);
    });
    return { c, size };
  }

  /** 睡莲（俯视）：三层花瓣，每片花瓣都在下层上投一点影，中间一圈花蕊 */
  function lilyFlower(g, P, R, o) {
    const S = P.S;
    g.save();
    if (o.at) g.translate(o.at[0], o.at[1]);
    g.scale(1, o.sq || 0.82);
    g.save(); g.filter = `blur(${dpx(P, 2)}px)`; g.fillStyle = 'rgba(0,20,15,0.35)'; g.beginPath(); g.arc(1.5 * S, 3 * S, R * 0.95, 0, TAU); g.fill(); g.restore();
    const shade = o.shade || 'rgba(110,40,60,0.32)';
    const petal = (len, wid, ang) => {
      g.save(); g.rotate(ang);
      g.shadowColor = shade; g.shadowBlur = dpx(P, 1.6); g.shadowOffsetY = dpx(P, 0.6);
      g.beginPath(); g.moveTo(0, 0);
      g.bezierCurveTo(len * 0.25, -wid, len * 0.72, -wid * 0.95, len, 0);
      g.bezierCurveTo(len * 0.72, wid * 0.95, len * 0.25, wid, 0, 0); g.closePath();
      const pg = g.createLinearGradient(0, 0, len, 0);
      pg.addColorStop(0, o.base); pg.addColorStop(0.55, o.mid || o.base); pg.addColorStop(1, o.tip);
      g.fillStyle = pg; g.fill();
      g.shadowColor = 'transparent';
      g.strokeStyle = o.line || 'rgba(170,70,100,0.22)'; g.lineWidth = 0.4 * S; g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.beginPath(); g.moveTo(len * 0.12, 0); g.lineTo(len * 0.86, 0); g.stroke();
      g.restore();
    };
    const n0 = o.n || 10, rot = o.rot || 0;
    for (let k = 0; k < n0; k++) petal(R, R * 0.27, rot + k / n0 * TAU);
    for (let k = 0; k < n0 - 2; k++) petal(R * 0.76, R * 0.25, rot + (k + 0.5) / (n0 - 2) * TAU + 0.1);
    for (let k = 0; k < 6; k++) petal(R * 0.5, R * 0.22, rot + (k + 0.3) / 6 * TAU);
    for (let k = 0; k < 16; k++) { const a = k / 16 * TAU; g.fillStyle = k % 2 ? '#ffd24a' : '#f5b81f'; g.beginPath(); g.ellipse(Math.cos(a) * R * 0.17, Math.sin(a) * R * 0.17, R * 0.07, R * 0.04, a, 0, TAU); g.fill(); }
    const cg = g.createRadialGradient(-R * 0.03, -R * 0.03, 0, 0, 0, R * 0.13);
    cg.addColorStop(0, '#fff2a8'); cg.addColorStop(1, o.center || '#e0a51c');
    g.fillStyle = cg; g.beginPath(); g.arc(0, 0, R * 0.13, 0, TAU); g.fill();
    g.restore();
  }

  /** 鸡蛋花：五片旋叠的花瓣，中心渐变成黄色 */
  function plumeria(P, R, rot) {
    const S = P.S, size = R * 2.6 + 8 * S;
    return { size, c: P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2); g.scale(1, 0.82);
      const shape = (k) => {
        const p = new Path2D(), q = new Path2D();
        q.moveTo(0, 0);
        q.bezierCurveTo(R * 0.12, -R * 0.3, R * 0.7, -R * 0.62, R * 0.98, -R * 0.22);
        q.bezierCurveTo(R * 1.1, R * 0.12, R * 0.72, R * 0.34, R * 0.42, R * 0.22);
        q.bezierCurveTo(R * 0.22, R * 0.14, R * 0.06, R * 0.05, 0, 0);
        p.addPath(q, new DOMMatrix().rotate((rot + k * TAU / 5) * 180 / Math.PI));
        return p;
      };
      g.save(); g.filter = `blur(${dpx(P, 2)}px)`; g.fillStyle = 'rgba(0,40,50,0.32)'; g.translate(2 * S, 3.2 * S);
      for (let k = 0; k < 5; k++) g.fill(shape(k));
      g.restore();
      const pg = g.createRadialGradient(0, 0, 0, 0, 0, R);
      pg.addColorStop(0, '#f2a91d'); pg.addColorStop(0.28, '#f9d978'); pg.addColorStop(0.5, '#fff6e2'); pg.addColorStop(1, '#ffffff');
      for (let k = 0; k < 5; k++) {
        g.save(); g.shadowColor = 'rgba(120,95,50,0.38)'; g.shadowBlur = dpx(P, 1.6); g.shadowOffsetX = dpx(P, 0.5); g.shadowOffsetY = dpx(P, 0.7);
        g.fillStyle = pg; g.fill(shape(k)); g.restore();
        g.strokeStyle = 'rgba(190,170,130,0.35)'; g.lineWidth = 0.45 * S; g.stroke(shape(k));
      }
      g.fillStyle = 'rgba(214,140,20,0.8)'; g.beginPath(); g.arc(0, 0, R * 0.07, 0, TAU); g.fill();
    }) };
  }

  /** 柚子：半浮在水里，下半截被水染色，果皮上细小的油胞 */
  function yuzu(P, r, seed, water) {
    const S = P.S, size = r * 2.8 + 8 * S;
    return { size, c: P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2);
      const rd = P.rnd(seed);
      g.save(); g.filter = `blur(${dpx(P, 2.2)}px)`; g.fillStyle = 'rgba(30,40,20,0.35)'; g.beginPath(); g.ellipse(r * 0.45, r * 0.75, r * 1.05, r * 0.5, 0, 0, TAU); g.fill(); g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.3)'; g.lineWidth = 0.9 * S; g.beginPath(); g.ellipse(0, r * 0.42, r * 1.3, r * 0.46, 0, 0, TAU); g.stroke();
      const body = new Path2D(); body.arc(0, 0, r, 0, TAU);
      const rg = g.createRadialGradient(-r * 0.35, -r * 0.42, r * 0.05, 0, 0, r);
      rg.addColorStop(0, '#fff3a8'); rg.addColorStop(0.35, '#f8c935'); rg.addColorStop(0.8, '#e49b16'); rg.addColorStop(1, '#b56c0b');
      g.fillStyle = rg; g.fill(body);
      g.save(); g.clip(body);
      speckle(g, rd, 160, [-r, -r, r, r], ['rgba(150,90,0,0.2)', 'rgba(255,250,210,0.22)'], 0.25 * S, 0.5 * S);
      const lg = g.createLinearGradient(0, r * 0.1, 0, r);
      lg.addColorStop(0, rgba(water, 0)); lg.addColorStop(0.35, rgba(water, 0.45)); lg.addColorStop(1, rgba(water, 0.7));
      g.fillStyle = lg; g.fillRect(-r, -r, r * 2, r * 2);
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 0.8 * S; g.beginPath(); g.ellipse(0, r * 0.32, r * 0.95, r * 0.28, 0, 0.1, Math.PI - 0.1); g.stroke();
      g.save(); g.filter = `blur(${dpx(P, 0.6)}px)`; g.fillStyle = 'rgba(255,255,255,0.78)'; g.beginPath(); g.ellipse(-r * 0.38, -r * 0.45, r * 0.24, r * 0.13, -0.6, 0, TAU); g.fill(); g.restore();
      g.fillStyle = '#5b6b23'; g.beginPath(); g.arc(r * 0.12, -r * 0.6, r * 0.1, 0, TAU); g.fill();
      g.fillStyle = '#5f8f2e'; g.beginPath(); g.ellipse(r * 0.42, -r * 0.78, r * 0.36, r * 0.14, -0.5, 0, TAU); g.fill();
      g.strokeStyle = 'rgba(30,60,10,0.5)'; g.lineWidth = 0.5 * S; g.beginPath(); g.moveTo(r * 0.14, -r * 0.62); g.lineTo(r * 0.7, -r * 0.92); g.stroke();
    }) };
  }

  /** 浮蜡烛：铝杯 + 奶白蜡面 + 小火苗 + 水面上的暖光 */
  function floatCandle(P, r) {
    const S = P.S, size = r * 7;
    return { size, c: P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2 + r * 0.6);
      const glow = g.createRadialGradient(0, 0, 0, 0, 0, r * 3.3);
      glow.addColorStop(0, 'rgba(255,190,100,0.45)'); glow.addColorStop(0.4, 'rgba(255,160,70,0.14)'); glow.addColorStop(1, 'rgba(255,150,60,0)');
      g.save(); g.scale(1, 0.62); g.fillStyle = glow; g.beginPath(); g.arc(0, 0, r * 3.3, 0, TAU); g.fill(); g.restore();
      const h = r * 0.38, sq = 0.55;
      const cup = g.createLinearGradient(-r, 0, r, 0);
      cup.addColorStop(0, '#6d6d70'); cup.addColorStop(0.3, '#e9e9ea'); cup.addColorStop(0.55, '#a9a9ad'); cup.addColorStop(1, '#4a4a4e');
      g.fillStyle = cup; g.beginPath(); g.ellipse(0, h, r, r * sq, 0, 0, Math.PI); g.lineTo(-r, 0); g.ellipse(0, 0, r, r * sq, 0, Math.PI, 0, true); g.closePath(); g.fill();
      g.fillStyle = '#c9c9cc'; g.beginPath(); g.ellipse(0, 0, r, r * sq, 0, 0, TAU); g.fill();
      const wax = g.createRadialGradient(-r * 0.2, -r * 0.1, 0, 0, 0, r * 0.92);
      wax.addColorStop(0, '#fffaf0'); wax.addColorStop(0.7, '#f3ead6'); wax.addColorStop(1, '#d9cdb2');
      g.fillStyle = wax; g.beginPath(); g.ellipse(0, r * 0.04, r * 0.88, r * sq * 0.86, 0, 0, TAU); g.fill();
      g.fillStyle = 'rgba(255,200,120,0.35)'; g.beginPath(); g.ellipse(0, r * 0.02, r * 0.4, r * 0.2, 0, 0, TAU); g.fill();
      g.strokeStyle = '#2b2420'; g.lineWidth = 0.7 * S; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -r * 0.2); g.stroke();
      g.save(); g.shadowColor = 'rgba(255,170,60,0.9)'; g.shadowBlur = dpx(P, 5);
      const fl = g.createRadialGradient(0, -r * 0.42, 0, 0, -r * 0.42, r * 0.6);
      fl.addColorStop(0, '#ffffff'); fl.addColorStop(0.35, '#fff0b0'); fl.addColorStop(0.75, '#ffb347'); fl.addColorStop(1, 'rgba(255,120,30,0.6)');
      g.fillStyle = fl; g.beginPath(); g.moveTo(0, -r * 1.15);
      g.bezierCurveTo(r * 0.3, -r * 0.6, r * 0.26, -r * 0.16, 0, -r * 0.14);
      g.bezierCurveTo(-r * 0.26, -r * 0.16, -r * 0.3, -r * 0.6, 0, -r * 1.15); g.fill();
      g.restore();
    }) };
  }

  /** 荷叶：大、偏蓝绿、边缘起伏，中间下凹，叶面上滚着水珠 */
  function lotusLeaf(P, r, o) {
    const S = P.S, size = r * 2 + 10 * S;
    return { size, c: P.sprite(size, size, (g) => {
      g.translate(size / 2, size / 2);
      const sq = 0.74, ph = o.ph || 0;
      const leaf = new Path2D();
      for (let k = 0; k <= 72; k++) { const a = k / 72 * TAU, rr = r * (1 + 0.05 * Math.sin(a * 7 + ph) + 0.025 * Math.sin(a * 15 + ph)); k ? leaf.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * sq) : leaf.moveTo(Math.cos(a) * rr, Math.sin(a) * rr * sq); }
      leaf.closePath();
      g.save(); g.filter = `blur(${dpx(P, 2.2)}px)`; g.translate(2.4 * S, 3.4 * S); g.fillStyle = 'rgba(0,15,10,0.55)'; g.fill(leaf); g.restore();
      const rg = g.createRadialGradient(0, 0, 0, 0, 0, r);
      rg.addColorStop(0, '#9fbf6a'); rg.addColorStop(0.18, '#5f9150'); rg.addColorStop(0.7, '#3f7a4f'); rg.addColorStop(1, '#2f6448');
      g.fillStyle = rg; g.fill(leaf);
      g.save(); g.clip(leaf);
      g.strokeStyle = 'rgba(210,235,170,0.28)'; g.lineWidth = 0.7 * S; g.beginPath();
      for (let k = 0; k < 18; k++) { const a = k / 18 * TAU + ph; g.moveTo(0, 0); g.lineTo(Math.cos(a) * r, Math.sin(a) * r * sq); }
      g.stroke();
      const cup = g.createRadialGradient(0, 0, r * 0.1, 0, 0, r);
      cup.addColorStop(0, 'rgba(0,30,10,0.25)'); cup.addColorStop(0.6, 'rgba(0,0,0,0)'); cup.addColorStop(0.92, 'rgba(220,240,200,0.18)'); cup.addColorStop(1, 'rgba(0,0,0,0.25)');
      g.fillStyle = cup; g.fill(leaf);
      const sg = g.createLinearGradient(-r, -r * sq, r, r * sq);
      sg.addColorStop(0, 'rgba(230,245,255,0.22)'); sg.addColorStop(0.45, 'rgba(0,0,0,0)'); sg.addColorStop(1, 'rgba(0,10,5,0.3)');
      g.fillStyle = sg; g.fill(leaf);
      g.restore();
      g.strokeStyle = 'rgba(20,50,30,0.6)'; g.lineWidth = 0.6 * S; g.stroke(leaf);
      g.fillStyle = '#b5c98a'; g.beginPath(); g.ellipse(0, 0, r * 0.07, r * 0.05, 0, 0, TAU); g.fill();
      const rd = P.rnd(Math.round(ph * 997) + 3);
      for (let k = 0; k < (o.drops || 0); k++) {
        const a = rd() * TAU, d = r * (0.15 + rd() * 0.45), x = Math.cos(a) * d, y = Math.sin(a) * d * sq, dr = (1 + rd() * 1.3) * S;
        g.fillStyle = 'rgba(10,40,25,0.35)'; g.beginPath(); g.ellipse(x + dr * 0.3, y + dr * 0.4, dr, dr * 0.9, 0, 0, TAU); g.fill();
        const dg = g.createRadialGradient(x - dr * 0.3, y - dr * 0.3, 0, x, y, dr);
        dg.addColorStop(0, 'rgba(255,255,255,0.95)'); dg.addColorStop(0.35, 'rgba(225,245,235,0.45)'); dg.addColorStop(1, 'rgba(180,220,200,0.25)');
        g.fillStyle = dg; g.beginPath(); g.ellipse(x, y, dr, dr * 0.9, 0, 0, TAU); g.fill();
      }
    }) };
  }

  /** 光点精灵（萤火虫、烛光闪烁） */
  function glowDot(P, r, color) {
    return P.sprite(r * 2, r * 2, (g) => {
      const rg = g.createRadialGradient(r, r, 0, r, r, r);
      rg.addColorStop(0, color(1)); rg.addColorStop(0.22, color(0.75)); rg.addColorStop(1, color(0));
      g.fillStyle = rg; g.fillRect(0, 0, r * 2, r * 2);
    });
  }

  // ───────────── 庭院水池（锦鲤石池 / 月夜石灯共用） ─────────────
  const groundOff = (S) => (th) => (24 + 3 * Math.sin(th * 5 + 1) + 2 * Math.sin(th * 9 + 2.3)) * S;

  /** 一整块草皮托起的水池：草地顶面 + 侧面的土层（像从院子里挖出来的一块） */
  function gardenGround(g, P, rnd, o) {
    const S = P.S, off = groundOff(S), depth = o.depth * S;
    groundShadow(g, P, { off: 24 * S, depth, alpha: o.night ? 0.45 : 0.32, blur: 12 });
    wall(g, P, {
      off, depth, color: o.soil[0], dark: o.soil[1], ao: 0.55, mat: { amb: 0.6, dif: 0.55 }, rimDark: 0.25,
      tex: (w) => {
        for (const [t, col, lw] of [[0.16, 'rgba(25,15,5,0.45)', 2.5], [0.42, 'rgba(150,115,80,0.22)', 4], [0.7, 'rgba(20,12,5,0.3)', 2]]) {
          w.strokeStyle = col; w.lineWidth = lw * S; w.stroke(contour(P, off, { dy: depth * t }));
        }
        for (let i = 0; i < 190; i++) {
          const th = 0.03 * Math.PI + rnd() * 0.94 * Math.PI, p = rim(P, th, off(th)), y = p.y + depth * (0.2 + rnd() * 0.75), r = (0.6 + rnd() * 1.8) * S;
          const v = 90 + rnd() * 90;
          w.fillStyle = `rgba(${v},${v * 0.92},${v * 0.85},0.85)`; w.beginPath(); w.ellipse(p.x + (rnd() - 0.5) * 3 * S, y, r, r * 0.7, 0, 0, TAU); w.fill();
          w.fillStyle = 'rgba(255,255,255,0.2)'; w.beginPath(); w.arc(p.x - r * 0.3, y - r * 0.3, r * 0.35, 0, TAU); w.fill();
        }
        w.strokeStyle = o.grass[2]; w.lineWidth = 3 * S; w.stroke(contour(P, off, { dy: 1.5 * S }));   // 草根和草皮层
      },
    });
    const top = contour(P, off);
    const box = pondBox(P, 30 * S);
    const gg = g.createLinearGradient(box[0], box[1], box[2], box[3]);
    gg.addColorStop(0, o.grass[0]); gg.addColorStop(1, o.grass[1]);
    g.fillStyle = gg; g.fill(top);
    g.save(); g.clip(top);
    const cols = o.blades;
    g.lineCap = 'round'; g.lineWidth = 0.9 * S;
    for (let c = 0; c < cols.length; c++) {
      g.strokeStyle = cols[c]; g.beginPath();
      for (let i = 0; i < 520; i++) {
        const x = lerp(box[0], box[2], rnd()), y = lerp(box[1], box[3], rnd()), l = (1.5 + rnd() * 2.5) * S, a = -Math.PI / 2 + (rnd() - 0.5) * 1.2;
        g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      }
      g.stroke();
    }
    g.restore();
    // 前沿垂下来的草叶 + 背后翘起的草尖
    g.lineWidth = 0.9 * S; g.lineCap = 'round';
    for (let c = 0; c < cols.length; c++) {
      g.strokeStyle = cols[c]; g.beginPath();
      for (let i = 0; i < 70; i++) {
        const th = rnd() * TAU, p = rim(P, th, off(th) - 0.6 * S), front = Math.sin(th) > 0.05;
        const l = (2 + rnd() * 3.5) * S, bend = (rnd() - 0.5) * 2 * S;
        g.moveTo(p.x, p.y);
        if (front) g.quadraticCurveTo(p.x + bend, p.y + l * 0.4, p.x + bend * 1.5, p.y + l);
        else g.quadraticCurveTo(p.x + bend, p.y - l * 0.5, p.x + bend * 1.6, p.y - l);
      }
      g.stroke();
    }
  }

  /** 沿水边摆一圈天然石块（按 y 排序，后排先画） */
  function makeStones(P, seed, o) {
    const S = P.S, rnd = P.rnd(seed), stones = [];
    for (const row of o.rows) {
      let th = rnd() * TAU; const end = th + TAU;
      while (th < end) {
        const r = (row.min + rnd() * (row.max - row.min)) * S;
        const p = rim(P, th, (row.off + (rnd() - 0.5) * row.jit) * S);
        if (rnd() > (row.skip || 0)) stones.push({ x: p.x, y: p.y, r, sq: 0.6 + rnd() * 0.16, h: r * (0.3 + rnd() * 0.25), v: rnd(), seed: Math.floor(rnd() * 1e6), rot: (rnd() - 0.5) * 0.4 });
        th += (r * (row.gap || 1.55)) / Math.hypot(Math.sin(th) * P.rx, Math.cos(th) * P.ry * SY);
      }
    }
    return stones.sort((a, b) => a.y - b.y);
  }
  function stonePath(s, dy, rnd) {
    const p = new Path2D(), a1 = 0.08 + rnd() * 0.1, a2 = 0.04 + rnd() * 0.06, p1 = rnd() * TAU, p2 = rnd() * TAU;
    const c = Math.cos(s.rot), sn = Math.sin(s.rot);
    for (let k = 0; k <= 40; k++) {
      const t = k / 40 * TAU, rr = s.r * (1 + a1 * Math.sin(2 * t + p1) + a2 * Math.sin(3 * t + p2));
      const px = Math.cos(t) * rr, py = Math.sin(t) * rr * s.sq;
      const x = s.x + px * c - py * sn, y = s.y + dy + px * sn + py * c;
      k ? p.lineTo(x, y) : p.moveTo(x, y);
    }
    p.closePath();
    return p;
  }
  function drawStones(g, P, stones, pal) {
    const S = P.S;
    g.save(); g.filter = `blur(${dpx(P, 3)}px)`; g.fillStyle = pal.shadow || 'rgba(0,10,5,0.42)';   // 投影
    for (const s of stones) { g.save(); g.translate(3.2 * S, 3.6 * S + s.h * 0.5); g.fill(stonePath(s, 0, P.rnd(s.seed))); g.restore(); }
    g.restore();
    const side = rgbOf(pal.side), lo = rgbOf(pal.lo);
    for (const s of stones) {
      const steps = Math.max(3, Math.round(s.h / S));
      for (let i = steps; i >= 1; i--) { g.fillStyle = css(mixc(side, BLACK, 0.45 * i / steps)); g.fill(stonePath(s, s.h * i / steps, P.rnd(s.seed))); }
      const top = stonePath(s, 0, P.rnd(s.seed));
      const base = rgbOf(pal.tones[Math.floor(s.v * pal.tones.length)]);
      const rg = g.createRadialGradient(s.x - s.r * 0.38, s.y - s.r * s.sq * 0.55, s.r * 0.05, s.x, s.y, s.r * 1.15);
      rg.addColorStop(0, css(mixc(base, WHITE, 0.32))); rg.addColorStop(0.5, css(base)); rg.addColorStop(1, css(mixc(lo, base, 0.25)));
      g.fillStyle = rg; g.fill(top);
      g.save(); g.clip(top);
      const rd = P.rnd(s.seed + 7);
      speckle(g, rd, Math.min(220, s.r * s.r / S / S * 1.4), [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r], ['rgba(255,255,255,0.22)', 'rgba(0,0,0,0.22)', pal.fleck || 'rgba(120,100,80,0.25)'], 0.25 * S, 0.65 * S);
      if (s.v < (pal.mossy || 0.45)) {
        g.filter = `blur(${dpx(P, 1)}px)`;
        for (let k = 0; k < 4; k++) { g.fillStyle = pal.moss[k % pal.moss.length]; g.beginPath(); g.ellipse(s.x - s.r * (0.3 - rd() * 0.6), s.y - s.r * s.sq * (0.45 + rd() * 0.3), s.r * (0.25 + rd() * 0.3), s.r * s.sq * (0.15 + rd() * 0.15), 0, 0, TAU); g.fill(); }
        g.filter = 'none';
        speckle(g, rd, 30, [s.x - s.r * 0.7, s.y - s.r * s.sq, s.x + s.r * 0.5, s.y], [pal.moss[1]], 0.3 * S, 0.7 * S);
      }
      const dg = g.createLinearGradient(s.x - s.r, s.y - s.r * s.sq, s.x + s.r, s.y + s.r * s.sq);   // 背光的右下部压暗，石头更立体
      dg.addColorStop(0, 'rgba(0,0,0,0)'); dg.addColorStop(0.6, 'rgba(0,0,0,0.05)'); dg.addColorStop(1, 'rgba(0,0,0,0.35)');
      g.fillStyle = dg; g.fill(top);
      g.restore();
      const hg = g.createLinearGradient(s.x - s.r, s.y - s.r * s.sq, s.x + s.r * 0.2, s.y + s.r * s.sq * 0.2);
      hg.addColorStop(0, pal.rimLight || 'rgba(255,255,245,0.45)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
      g.strokeStyle = hg; g.lineWidth = 0.9 * S; g.stroke(top);
    }
  }

  /** 石头缝里的一丛丛草（画在石头之后） */
  function grassClumps(g, P, rnd, n, cols, off) {
    const S = P.S;
    g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const th = rnd() * TAU, p = rim(P, th, (off + rnd() * 6) * S);
      for (let c = 0; c < cols.length; c++) {
        g.strokeStyle = cols[c]; g.lineWidth = (0.8 + rnd() * 0.5) * S; g.beginPath();
        for (let k = 0; k < 5; k++) {
          const a = -Math.PI / 2 + (rnd() - 0.5) * 1.5, l = (4 + rnd() * 6) * S;
          g.moveTo(p.x + (rnd() - 0.5) * 3 * S, p.y); g.quadraticCurveTo(p.x + Math.cos(a) * l * 0.5, p.y + Math.sin(a) * l * 0.6, p.x + Math.cos(a) * l, p.y + Math.sin(a) * l);
        }
        g.stroke();
      }
    }
  }

  /** 石灯笼（春日形，简化）：基座 → 竿 → 中台 → 火袋（透出暖光） → 笠 → 宝珠 */
  function stoneLantern(g, P, x, y, h) {
    const u = h / 60;
    const stone = (x0, x1) => { const lg = g.createLinearGradient(x0, 0, x1, 0); lg.addColorStop(0, '#8b9098'); lg.addColorStop(0.35, '#a6abb2'); lg.addColorStop(0.7, '#5e636b'); lg.addColorStop(1, '#3c4047'); return lg; };
    const block = (cx, yTop, w, hh, topCol) => {
      g.fillStyle = stone(cx - w / 2, cx + w / 2); g.fillRect(cx - w / 2, yTop + w * 0.12, w, hh);
      g.fillStyle = topCol || '#b4b8be'; g.beginPath(); g.ellipse(cx, yTop + w * 0.12, w / 2, w * 0.14, 0, 0, TAU); g.fill();
    };
    g.save(); g.filter = `blur(${dpx(P, 3)}px)`; g.fillStyle = 'rgba(0,0,0,0.5)'; g.beginPath(); g.ellipse(x + 8 * u, y + 2 * u, 16 * u, 4.5 * u, 0, 0, TAU); g.fill(); g.restore();
    block(x, y - 7 * u, 22 * u, 5 * u);
    block(x, y - 26 * u, 7 * u, 18 * u);
    g.fillStyle = stone(x - 10 * u, x + 10 * u);                                     // 中台（上宽下窄）
    g.beginPath(); g.moveTo(x - 6 * u, y - 25 * u); g.lineTo(x + 6 * u, y - 25 * u); g.lineTo(x + 10 * u, y - 30 * u); g.lineTo(x - 10 * u, y - 30 * u); g.closePath(); g.fill();
    g.fillStyle = '#b0b4ba'; g.beginPath(); g.ellipse(x, y - 30 * u, 10 * u, 2.2 * u, 0, 0, TAU); g.fill();
    g.fillStyle = stone(x - 7 * u, x + 7 * u); g.fillRect(x - 7 * u, y - 42 * u, 14 * u, 12 * u);   // 火袋
    const win = g.createRadialGradient(x, y - 36 * u, 0, x, y - 36 * u, 6 * u);
    win.addColorStop(0, '#fff6d0'); win.addColorStop(0.5, '#ffc766'); win.addColorStop(1, '#e07a1f');
    g.fillStyle = win; g.fillRect(x - 4 * u, y - 40 * u, 8 * u, 8 * u);
    g.strokeStyle = 'rgba(60,40,20,0.6)'; g.lineWidth = 0.7 * u; g.beginPath(); g.moveTo(x, y - 40 * u); g.lineTo(x, y - 32 * u); g.stroke();
    g.fillStyle = stone(x - 15 * u, x + 15 * u);                                     // 笠
    g.beginPath(); g.moveTo(x - 16 * u, y - 41 * u); g.quadraticCurveTo(x - 9 * u, y - 44 * u, x - 4 * u, y - 50 * u); g.lineTo(x + 4 * u, y - 50 * u); g.quadraticCurveTo(x + 9 * u, y - 44 * u, x + 16 * u, y - 41 * u);
    g.quadraticCurveTo(x, y - 43.5 * u, x - 16 * u, y - 41 * u); g.closePath(); g.fill();
    g.fillStyle = 'rgba(80,120,70,0.55)'; g.beginPath(); g.ellipse(x - 6 * u, y - 46 * u, 5 * u, 1.6 * u, -0.5, 0, TAU); g.fill();
    g.fillStyle = stone(x - 3 * u, x + 3 * u); g.beginPath(); g.arc(x, y - 52.5 * u, 3 * u, 0, TAU); g.fill();   // 宝珠
    g.beginPath(); g.moveTo(x - 1.5 * u, y - 54.5 * u); g.quadraticCurveTo(x, y - 59 * u, x + 1.5 * u, y - 54.5 * u); g.fill();
    g.save(); g.globalCompositeOperation = 'lighter';                                 // 暖光晕
    const gl = g.createRadialGradient(x, y - 36 * u, 0, x, y - 36 * u, 34 * u);
    gl.addColorStop(0, 'rgba(255,190,100,0.45)'); gl.addColorStop(0.3, 'rgba(255,160,70,0.14)'); gl.addColorStop(1, 'rgba(255,150,60,0)');
    g.fillStyle = gl; g.fillRect(x - 40 * u, y - 75 * u, 80 * u, 80 * u);
    g.restore();
  }

  // ───────────── 珊瑚礁（俯视池底 + 正面剖面） ─────────────
  const CORAL = ['#3ff0c8', '#b072ff', '#a8f25a', '#ff7ab6', '#ffb347', '#5f8cff'];

  /** 俯视的一株珊瑚（以 (0,0) 为中心、半径 R） */
  function coralTop(w, P, rc, kind, R) {
    const S = P.S;
    w.shadowColor = 'rgba(0,10,30,0.45)'; w.shadowBlur = dpx(P, 2); w.shadowOffsetX = dpx(P, 0.8); w.shadowOffsetY = dpx(P, 1.4);
    if (kind === 0) {              // 桌面鹿角珊瑚：一张带放射纹的盘子
      const col = rgbOf(CORAL[Math.floor(rc() * 3)]);
      const tg = w.createRadialGradient(0, 0, 0, 0, 0, R);
      tg.addColorStop(0, css(mixc(col, BLACK, 0.35))); tg.addColorStop(0.8, css(col)); tg.addColorStop(1, css(mixc(col, WHITE, 0.55)));
      w.fillStyle = tg; w.beginPath();
      for (let k = 0; k <= 36; k++) { const a = k / 36 * TAU, rr = R * (0.88 + rc() * 0.14); k ? w.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : w.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); }
      w.fill(); w.shadowColor = 'transparent';
      w.strokeStyle = 'rgba(255,255,255,0.3)'; w.lineWidth = 0.45 * S; w.beginPath();
      for (let k = 0; k < 30; k++) { const a = k / 30 * TAU; w.moveTo(Math.cos(a) * R * 0.15, Math.sin(a) * R * 0.15); w.lineTo(Math.cos(a) * R * 0.95, Math.sin(a) * R * 0.95); }
      w.stroke();
    } else if (kind === 1) {       // 脑珊瑚
      const bg = w.createRadialGradient(-R * 0.3, -R * 0.3, 0, 0, 0, R * 0.8); bg.addColorStop(0, '#c8f08a'); bg.addColorStop(1, '#4f8a3a');
      w.fillStyle = bg; w.beginPath(); w.arc(0, 0, R * 0.72, 0, TAU); w.fill(); w.shadowColor = 'transparent';
      w.strokeStyle = 'rgba(20,50,20,0.6)'; w.lineWidth = 0.55 * S;
      for (let k = 1; k < 5; k++) { w.beginPath(); for (let j = 0; j <= 40; j++) { const a = j / 40 * TAU, rr = R * 0.72 * k / 5 * (1 + 0.14 * Math.sin(a * (5 + k) + k)); j ? w.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : w.moveTo(Math.cos(a) * rr, Math.sin(a) * rr); } w.stroke(); }
    } else if (kind === 2) {       // 纽扣珊瑚：一片小圆盘，橙边绿心
      w.shadowColor = 'transparent';
      for (let k = 0; k < 18; k++) {
        const a = rc() * TAU, d = Math.sqrt(rc()) * R * 0.85, x2 = Math.cos(a) * d, y2 = Math.sin(a) * d, r2 = (1.2 + rc() * 0.8) * S;
        w.fillStyle = '#ff8a2a'; w.beginPath(); w.arc(x2, y2, r2, 0, TAU); w.fill();
        w.fillStyle = '#6dff9a'; w.beginPath(); w.arc(x2, y2, r2 * 0.5, 0, TAU); w.fill();
      }
    } else if (kind === 3) {       // 海葵
      w.shadowColor = 'transparent'; w.lineCap = 'round';
      for (let k = 0; k < 40; k++) {
        const a = k / 40 * TAU + rc() * 0.1, l = R * (0.75 + rc() * 0.3);
        const tg = w.createLinearGradient(0, 0, Math.cos(a) * l, Math.sin(a) * l); tg.addColorStop(0, '#f6d2b0'); tg.addColorStop(1, '#ff6fa8');
        w.strokeStyle = tg; w.lineWidth = 1.25 * S; w.beginPath(); w.moveTo(0, 0); w.quadraticCurveTo(Math.cos(a + 0.35) * l * 0.6, Math.sin(a + 0.35) * l * 0.6, Math.cos(a) * l, Math.sin(a) * l); w.stroke();
      }
      w.fillStyle = '#e99a7a'; w.beginPath(); w.arc(0, 0, R * 0.16, 0, TAU); w.fill();
    } else if (kind === 4) {       // 香菇珊瑚：几片带斑点的圆盘
      for (let k = 0; k < 4; k++) {
        const a = rc() * TAU, d = rc() * R * 0.5, x2 = Math.cos(a) * d, y2 = Math.sin(a) * d, r2 = R * (0.35 + rc() * 0.2);
        const col = rgbOf(['#5f8cff', '#ff5fa2', '#8b6bff'][k % 3]);
        const mg = w.createRadialGradient(x2, y2, 0, x2, y2, r2); mg.addColorStop(0, css(mixc(col, WHITE, 0.4))); mg.addColorStop(1, css(mixc(col, BLACK, 0.25)));
        w.fillStyle = mg; w.beginPath(); w.arc(x2, y2, r2, 0, TAU); w.fill();
        w.save(); w.shadowColor = 'transparent'; w.fillStyle = 'rgba(255,255,255,0.35)';
        for (let j = 0; j < 7; j++) { const b = rc() * TAU, e = rc() * r2 * 0.8; w.beginPath(); w.arc(x2 + Math.cos(b) * e, y2 + Math.sin(b) * e, 0.5 * S, 0, TAU); w.fill(); }
        w.restore();
      }
    } else {                       // 鹿角珊瑚的枝头（俯视是一簇亮点）
      w.shadowColor = 'transparent';
      const col = CORAL[Math.floor(rc() * CORAL.length)];
      for (let k = 0; k < 26; k++) {
        const a = rc() * TAU, d = Math.sqrt(rc()) * R * 0.9, x2 = Math.cos(a) * d, y2 = Math.sin(a) * d;
        w.fillStyle = 'rgba(30,20,40,0.5)'; w.beginPath(); w.arc(x2 + 0.4 * S, y2 + 0.6 * S, 1.3 * S, 0, TAU); w.fill();
        w.fillStyle = col; w.beginPath(); w.arc(x2, y2, 1.2 * S, 0, TAU); w.fill();
        w.fillStyle = 'rgba(255,255,255,0.6)'; w.beginPath(); w.arc(x2 - 0.3 * S, y2 - 0.3 * S, 0.45 * S, 0, TAU); w.fill();
      }
    }
    w.shadowColor = 'transparent';
  }

  /** 俯视池底：蓝光下发白的沙 + 两大片活石，石头上长满荧光珊瑚 */
  function reefFloor(w, P, rnd) {
    const S = P.S;
    w.fillStyle = '#e3ecf2'; w.fillRect(0, 0, P.W, P.H);
    speckle(w, rnd, 1800, pondBox(P, 0), ['rgba(130,145,170,0.35)', 'rgba(255,255,255,0.6)', 'rgba(170,160,150,0.3)'], 0.35 * S, 0.95 * S);
    const rocks = [];
    for (const [cx, cy, n, sx, sy] of [[-0.5, 0.02, 24, 0.36, 0.66], [0.46, -0.08, 21, 0.33, 0.6], [0.04, 0.56, 6, 0.2, 0.22]]) {
      for (let i = 0; i < n; i++) {
        const a = rnd() * TAU, d = Math.sqrt(rnd());
        rocks.push({ x: P.cx + (cx + Math.cos(a) * d * sx) * P.rx, y: P.cy + (cy + Math.sin(a) * d * sy) * P.ry, r: (6 + rnd() * 7) * S, sq: 0.72 + rnd() * 0.15, h: 3.5 * S, v: rnd(), seed: Math.floor(rnd() * 1e6), rot: (rnd() - 0.5) * 0.6 });
      }
    }
    rocks.sort((a, b) => a.y - b.y);
    drawStones(w, P, rocks, { tones: ['#9a8696', '#a8929e', '#8a7a8e', '#b49ea8'], side: '#56485e', lo: '#3a3044', moss: ['rgba(200,90,170,0.7)', 'rgba(150,90,220,0.65)'], mossy: 0.75, fleck: 'rgba(40,20,50,0.45)', rimLight: 'rgba(220,230,255,0.3)', shadow: 'rgba(10,20,50,0.4)' });
    const rc = P.rnd(603);
    for (const rk of rocks) {
      for (let j = 0; j < 2; j++) {
        w.save(); w.translate(rk.x + (rc() - 0.5) * rk.r * 0.8, rk.y - rk.r * rk.sq * (0.1 + rc() * 0.3)); w.scale(1, 0.82);
        coralTop(w, P, rc, Math.floor(rc() * 6), rk.r * (0.6 + rc() * 0.45));
        w.restore();
      }
    }
    w.save(); w.globalCompositeOperation = 'multiply';       // 礁缸灯的蓝光
    const mg = w.createRadialGradient(P.cx, P.cy, 0, P.cx, P.cy, Math.max(P.rx, P.ry));
    mg.addColorStop(0, '#abc9ff'); mg.addColorStop(1, '#d2e4ff');
    w.fillStyle = mg; w.fillRect(0, 0, P.W, P.H);
    w.restore();
  }

  /** 正面玻璃里看到的剖面：蓝色水体、斜射的光柱、礁岩堆和长在上面的珊瑚、沙床 */
  function reefSide(w, P, yb, depth) {
    const S = P.S, rr = P.rnd(602), top = P.cy + P.ry - 4 * S;
    const lg = w.createLinearGradient(0, top, 0, yb);
    lg.addColorStop(0, '#4fb4ec'); lg.addColorStop(0.5, '#1f78c8'); lg.addColorStop(1, '#0a3f86');
    w.fillStyle = lg; w.fillRect(0, P.cy, P.W, P.H);
    w.save(); w.filter = `blur(${dpx(P, 3)}px)`; w.fillStyle = 'rgba(220,240,255,0.09)';   // 光柱
    for (let i = 0; i < 6; i++) { const x = P.cx + (i / 5 - 0.5) * P.rx * 1.7 + (rr() - 0.5) * 20 * S; w.beginPath(); w.moveTo(x - 4 * S, top); w.lineTo(x + 6 * S, top); w.lineTo(x + 18 * S, yb); w.lineTo(x + 2 * S, yb); w.closePath(); w.fill(); }
    w.restore();
    const rocks = [];                                                                      // 礁岩堆（两大堆 + 零散几块）
    for (const [cx, n, sp, hgt] of [[-0.45, 13, 0.32, 0.62], [0.45, 12, 0.3, 0.55], [0, 4, 0.12, 0.25]]) {
      for (let i = 0; i < n; i++) {
        const u = (rr() - 0.5) * 2, x = P.cx + (cx + u * sp) * P.rx, hh = (1 - u * u) * hgt * depth;
        rocks.push({ x, y: yb - 7 * S - rr() * hh, r: (5 + rr() * 8) * S, sq: 0.62 + rr() * 0.2, h: 0, v: rr(), seed: Math.floor(rr() * 1e6), rot: (rr() - 0.5) * 0.8 });
      }
    }
    rocks.sort((a, b) => b.r - a.r);
    for (const s of rocks) {
      const p = stonePath(s, 0, P.rnd(s.seed));
      const rg = w.createRadialGradient(s.x - s.r * 0.2, s.y - s.r * 0.6, 0, s.x, s.y, s.r * 1.1);
      rg.addColorStop(0, '#9c87a0'); rg.addColorStop(0.55, '#5e4d68'); rg.addColorStop(1, '#2a2036');
      w.fillStyle = rg; w.fill(p);
      w.save(); w.clip(p);
      speckle(w, P.rnd(s.seed + 1), 30, [s.x - s.r, s.y - s.r, s.x + s.r, s.y + s.r], ['rgba(20,10,30,0.5)', 'rgba(220,140,200,0.35)'], 0.3 * S, 0.9 * S);
      w.fillStyle = ['rgba(220,110,180,0.55)', 'rgba(160,100,230,0.5)', 'rgba(255,140,120,0.4)'][Math.floor(s.v * 3)];
      w.beginPath(); w.ellipse(s.x - s.r * 0.15, s.y - s.r * s.sq * 0.75, s.r * 0.5, s.r * s.sq * 0.3, 0, 0, TAU); w.fill();
      w.restore();
    }
    w.lineCap = 'round';                                                                   // 珊瑚
    const tops = rocks.slice().sort((a, b) => a.y - b.y).slice(0, 18);
    tops.forEach((s, i) => {
      const x = s.x + (rr() - 0.5) * s.r, y = s.y - s.r * s.sq * 0.7, col = CORAL[i % CORAL.length];
      const kind = i % 3;
      if (kind === 0) {           // 枝状
        w.strokeStyle = col; w.lineWidth = 1.5 * S;
        const branch = (bx, by, a, l, d) => { const ex = bx + Math.cos(a) * l, ey = by + Math.sin(a) * l; w.beginPath(); w.moveTo(bx, by); w.lineTo(ex, ey); w.stroke(); if (d < 3) { branch(ex, ey, a - 0.42, l * 0.72, d + 1); branch(ex, ey, a + 0.42, l * 0.72, d + 1); } };
        branch(x, y, -Math.PI / 2 + (rr() - 0.5) * 0.4, (3.5 + rr() * 3) * S, 0);
      } else if (kind === 1) {    // 香菇 / 桌面珊瑚（侧看是一张薄盘）
        const c = rgbOf(col), r = (4 + rr() * 4) * S;
        w.fillStyle = css(mixc(c, BLACK, 0.3)); w.beginPath(); w.ellipse(x, y + 0.8 * S, r, r * 0.3, 0, 0, TAU); w.fill();
        w.fillStyle = css(mixc(c, WHITE, 0.2)); w.beginPath(); w.ellipse(x, y, r, r * 0.26, 0, 0, TAU); w.fill();
        w.strokeStyle = css(mixc(c, BLACK, 0.4)); w.lineWidth = 1.2 * S; w.beginPath(); w.moveTo(x, y + 1 * S); w.lineTo(x, y + 4 * S); w.stroke();
      } else {                    // 软珊瑚：一簇摇曳的触手
        w.strokeStyle = col; w.lineWidth = 1.1 * S;
        for (let k = 0; k < 7; k++) { const a = -Math.PI / 2 + (k / 6 - 0.5) * 1.6, l = (4 + rr() * 3) * S; w.beginPath(); w.moveTo(x, y); w.quadraticCurveTo(x + Math.cos(a) * l * 0.6 + 1.5 * S, y + Math.sin(a) * l * 0.6, x + Math.cos(a) * l, y + Math.sin(a) * l); w.stroke(); w.fillStyle = 'rgba(255,255,255,0.7)'; w.beginPath(); w.arc(x + Math.cos(a) * l, y + Math.sin(a) * l, 0.7 * S, 0, TAU); w.fill(); }
      }
    });
    const sand = new Path2D(); sand.moveTo(0, P.H);                                        // 沙床
    for (let x = 0; x <= P.W; x += 4 * S) sand.lineTo(x, yb - 7 * S - Math.sin(x * 0.03 / S) * 1.5 * S - Math.sin(x * 0.011 / S + 1) * 2 * S);
    sand.lineTo(P.W, P.H); sand.closePath();
    const sg = w.createLinearGradient(0, yb - 11 * S, 0, yb); sg.addColorStop(0, '#e6eef4'); sg.addColorStop(1, '#a9b6c4');
    w.fillStyle = sg; w.fill(sand);
    w.save(); w.clip(sand); speckle(w, rr, 400, [0, yb - 14 * S, P.W, yb], ['rgba(110,120,150,0.5)', 'rgba(255,255,255,0.7)'], 0.3 * S, 0.8 * S); w.restore();
    const rf = w.createLinearGradient(P.cx - P.rx * 0.6, P.cy + P.ry, P.cx - P.rx * 0.2, yb);  // 玻璃上斜着的一道反光
    rf.addColorStop(0, 'rgba(255,255,255,0)'); rf.addColorStop(0.45, 'rgba(255,255,255,0.12)'); rf.addColorStop(0.55, 'rgba(255,255,255,0.12)'); rf.addColorStop(1, 'rgba(255,255,255,0)');
    w.fillStyle = rf; w.fillRect(0, 0, P.W, P.H);
  }

  // ───────────── 鱼的风格 ─────────────
  const REAL = { palette: 'natural', outline: 0.32, eyes: 'small', blush: false, mouth: false, gloss: true, shade3d: true, chub: 0.86 };
  const DARK_HUD = { bg: 'rgba(20,23,28,0.9)', border: '#3b3a36', text: '#e6e1d6', strong: '#d8b46a', bar: '#30333a', doneBg: 'rgba(22,48,38,0.94)', needBg: 'rgba(66,24,34,0.94)' };

  // ───────────── 8 个主题 ─────────────
  const THEMES = [
    // 1 ─ 白玉理石池
    {
      id: 'marble', swatch: ['#f3f1ec', '#1fa5b8'], name: '白玉理石池', tags: ['3D', '高级'], desc: '雪白大理石池沿嵌一圈金线，水底焦散粼粼，漂着几朵鸡蛋花',
      shape: squircle(2.5), margin: [26, 16, 50],
      fish: REAL,
      shadow: { color: 'rgba(0,55,65,0.2)', off: 2.2 }, ripple: '255,255,255',
      hud: { bg: 'rgba(255,255,255,0.94)', border: '#e5dccb', text: '#5a5246', strong: '#a8823f', bar: '#f1ece2' },
      clip(P) { return waterPath(P, 7 * P.S); },
      background(g, P) {
        const S = P.S, rnd = P.rnd(101), RIM = 17 * S, DEPTH = 26 * S, water = waterPath(P, 7 * S);
        groundShadow(g, P, { off: RIM, depth: DEPTH, alpha: 0.3, blur: 12 });
        wall(g, P, {
          off: RIM, depth: DEPTH, color: '#eeebe5', dark: '#7c7870', ao: 0.3, mat: { amb: 0.66, dif: 0.48 },
          tex: (w) => marbleVeins(w, P, rnd, { box: [P.cx - P.rx - RIM, P.cy, P.cx + P.rx + RIM, P.cy + P.ry + RIM + DEPTH], n: 16, gold: 0.25, clouds: 10 }),
          after: (w) => { w.strokeStyle = 'rgba(255,255,255,0.55)'; w.lineWidth = 1 * S; w.stroke(contour(P, RIM, { dy: 0.8 * S })); },
        });
        roundRim(g, P, { outer: RIM, inner: 0, color: '#f3f1ec', phi: bullnose(0.22, 0.12), mat: { amb: 0.72, dif: 0.36, spec: 0.22, shin: 30 } });
        g.save(); g.clip(band(P, RIM, 0), 'evenodd');
        marbleVeins(g, P, rnd, { box: pondBox(P, RIM), n: 30, gold: 0.3 });
        g.restore();
        metalStroke(g, P, contour(P, 4.5 * S), 1.5);
        innerWall(g, P, water, { drop: 7 * S, top: '#d6d2ca', bottom: '#a29d94' });
        fillWater(g, P, water, {
          floor: (w) => {
            w.fillStyle = '#e8efec'; w.fillRect(0, 0, P.W, P.H);
            marbleVeins(w, P, rnd, { box: pondBox(P, 0), n: 6, clouds: 10, vein: '150,150,148' });
          },
          caustic: { alpha: 0.42, seed: 9, cells: [21, 11], rgb: [225, 255, 255], after: true },
          deep: '#008fa8', mid: '#0ea6ba', shallow: '#2cc2cc', aDeep: 0.72, aShallow: 0.46, far: 0.3,
          shadow: { color: 'rgba(0,40,50,0.55)', blur: 12, dx: 5, dy: 7 },
        });
      },
      surface(g, P) { waterSurface(g, P, waterPath(P, 7 * P.S), { fresnel: 0.16, glint: 0.1 }); },
      pads(P) {
        return placePads(P, [[-2.55, 0.62, 1.3], [0.55, 0.7, 1.1], [2.35, 0.64, 0.95]], (i, r) => plumeria(P, r, [0.3, 1.4, 2.6][i]));
      },
    },

    // 2 ─ 锦鲤石池
    {
      id: 'koi', swatch: ['#6f9a48', '#1a4d40'], name: '锦鲤石池', tags: ['3D', '写实'], desc: '一整块草皮托起的庭院水池，天然石块围岸，卵石池底清晰可见，睡莲静静开着',
      shape: organic, margin: [32, 20, 44],
      fish: REAL,
      shadow: { color: 'rgba(0,25,20,0.3)', off: 2 }, ripple: '225,245,240',
      hud: { bg: 'rgba(250,248,240,0.94)', border: '#cfd8bf', text: '#3f4a38', strong: '#5c8a3c', bar: '#e6ebdc' },
      background(g, P) {
        const rnd = P.rnd(201);
        gardenGround(g, P, rnd, { depth: 15, soil: ['#6b4a2f', '#2a1a0e'], grass: ['#7fae4e', '#3f6e2c', '#2f5222'], blades: ['rgba(150,200,90,0.55)', 'rgba(60,110,40,0.5)', 'rgba(200,230,120,0.35)', 'rgba(40,80,30,0.45)'] });
        g.fillStyle = '#1d3a2e'; g.fill(contour(P, 4 * P.S));
        fillWater(g, P, P.path, {
          floor: (w) => pebbleFloor(w, P, rnd, { base: '#6d6a58', n: 700, r0: 1.6, r1: 4.2, cols: ['#a39a86', '#8b8473', '#b8ae98', '#6f6a5c', '#9a8f78', '#c4b9a3'] }),
          caustic: { alpha: 0.32, seed: 21, rgb: [235, 255, 230] },
          deep: '#0b3430', mid: '#184a3e', shallow: '#3f7a5c', aDeep: 0.9, aShallow: 0.34, far: 0.35,
          shadow: { color: 'rgba(0,15,10,0.6)', blur: 12, dx: 5, dy: 7 },
        });
      },
      surface(g, P) { waterSurface(g, P, P.path, { fresnel: 0.2, sky: '225,240,250', rimShadow: { color: 'rgba(0,15,10,0.45)', blur: 6, dx: 3, dy: 4 } }); },
      top(g, P) {
        const stones = makeStones(P, 202, { rows: [{ off: 14, jit: 4, min: 7, max: 11, gap: 1.5, skip: 0.15 }, { off: 3, jit: 3, min: 8, max: 14, gap: 1.6 }] });
        drawStones(g, P, stones, { tones: ['#9d9a90', '#8b8a84', '#a8a294', '#7d7b74', '#b3ada0'], side: '#5d5a52', lo: '#3c3a35', moss: ['rgba(96,140,60,0.75)', 'rgba(140,180,80,0.7)'], mossy: 0.4 });
        grassClumps(g, P, P.rnd(203), 9, ['#4f8a35', '#7fb84f', '#2f5f25'], 10);
      },
      pads(P) {
        return placePads(P, [[-2.5, 0.6, 1.75], [-0.4, 0.66, 1.35], [2.2, 0.6, 1.2], [0.95, 0.68, 0.95]], (i, r, rnd) =>
          lilyLeaf(P, r, {
            rot: rnd() * TAU, ph: rnd() * 10, c1: '#7fae4c', c2: '#4f8a39', c3: '#2f6427', drops: i === 1 ? 3 : 1,
            flower: i === 0 ? (g) => lilyFlower(g, P, r * 0.62, { at: [r * 0.12, -r * 0.08], base: '#fff6f8', mid: '#ffd0dc', tip: '#f07ca0' }) : null,
          }));
      },
    },

    // 3 ─ 青瓷荷花缸
    {
      id: 'celadon', swatch: ['#b3d3c0', '#1c3d31'], name: '青瓷荷花缸', tags: ['3D', '国风'], desc: '粉青釉大缸，釉面开片温润如玉，缸里养着荷叶，还有一枝出水的粉荷',
      shape: ellipseShape, margin: [24, 16, 54],
      fish: REAL,
      shadow: { color: 'rgba(0,20,15,0.3)', off: 1.6 }, ripple: '225,240,232',
      hud: { bg: 'rgba(246,249,245,0.95)', border: '#bcd3c4', text: '#3c544a', strong: '#4f8a72', bar: '#e2ece5' },
      clip(P) { return waterPath(P, 10 * P.S); },
      background(g, P) {
        const S = P.S, rnd = P.rnd(301), RIM = 15 * S, DEPTH = 36 * S, water = waterPath(P, 10 * S);
        const box = pondBox(P, RIM + 4 * S); box[3] += DEPTH;
        groundShadow(g, P, { off: RIM, depth: DEPTH, k: 0.86, alpha: 0.34, blur: 12 });
        wall(g, P, {
          off: RIM, depth: DEPTH, taper: 0.14, color: '#a9c9b6', dark: '#3d5c4d', ao: 0.45, mat: { amb: 0.6, dif: 0.55 },
          streak: [[0.2, 0.06, 0.3], [0.26, 0.015, 0.35], [0.8, 0.05, 0.08]],
          tex: (w) => {
            crackle(w, P, rnd, { box, n: 120, c1: 'rgba(60,90,75,0.22)', c2: 'rgba(120,95,60,0.18)' });
            w.save(); w.filter = `blur(${dpx(P, 3)}px)`; w.strokeStyle = 'rgba(20,40,30,0.55)'; w.lineWidth = 4 * S; w.stroke(contour(P, RIM - 1 * S, { dy: 3 * S })); w.restore();
          },
        });
        roundRim(g, P, { outer: RIM, inner: 0, color: '#b3d3c0', mat: { amb: 0.55, dif: 0.55, spec: 0.85, shin: 40 }, steps: 34 });
        g.save(); g.clip(band(P, RIM, 0), 'evenodd');
        crackle(g, P, rnd, { box: pondBox(P, RIM), n: 70, c1: 'rgba(60,90,75,0.2)', c2: 'rgba(120,95,60,0.15)' });
        g.restore();
        innerWall(g, P, water, { drop: 10 * S, top: '#9dbfab', bottom: '#4d6e5d', wet: 'rgba(230,255,240,0.25)', tex: (w) => crackle(w, P, rnd, { box: pondBox(P, 0), n: 40, c1: 'rgba(40,70,55,0.18)', c2: 'rgba(90,75,50,0.12)' }) });
        fillWater(g, P, water, {
          floor: (w) => { w.fillStyle = '#4c6b58'; w.fillRect(0, 0, P.W, P.H); },
          caustic: { alpha: 0.12, seed: 31, rgb: [220, 255, 230] },
          deep: '#0f2a22', mid: '#1c3d31', shallow: '#355c4a', aDeep: 0.88, aShallow: 0.55, far: 0.3,
          shadow: { color: 'rgba(0,12,8,0.65)', blur: 14, dx: 5, dy: 8 },
        });
      },
      surface(g, P) { waterSurface(g, P, waterPath(P, 10 * P.S), { fresnel: 0.2, sky: '225,240,235', tint: 'rgba(20,60,40,0.08)', rimShadow: { color: 'rgba(0,15,10,0.45)', blur: 7, dx: 3, dy: 5 } }); },
      top(g, P) {
        // 一枝出水的粉荷（茎从水里伸出来，花朵高出水面）
        const S = P.S, p = P.point(-0.72, 0.66), x = p.x, y = p.y;
        g.save(); g.filter = `blur(${dpx(P, 3)}px)`; g.fillStyle = 'rgba(0,15,10,0.35)'; g.beginPath(); g.ellipse(x + 16 * S, y + 6 * S, 12 * S, 4 * S, 0.2, 0, TAU); g.fill(); g.restore();
        g.strokeStyle = 'rgba(255,255,255,0.3)'; g.lineWidth = 0.8 * S; g.beginPath(); g.ellipse(x, y, 4 * S, 1.4 * S, 0, 0, TAU); g.stroke();
        const sg = g.createLinearGradient(x - 2 * S, 0, x + 2 * S, 0); sg.addColorStop(0, '#7f9a4e'); sg.addColorStop(1, '#4e6b2c');
        g.strokeStyle = sg; g.lineWidth = 2 * S; g.lineCap = 'round';
        g.lineWidth = 2.4 * S; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 2.5 * S, y - 18 * S, x - 1 * S, y - 34 * S); g.stroke();
        const fx = x - 1 * S, fy = y - 40 * S, R = 15 * S;
        const pet = (ang, len, wid, c0, c1) => {
          g.save(); g.translate(fx, fy + 4 * S); g.rotate(ang);
          const pg = g.createLinearGradient(0, 0, 0, -len); pg.addColorStop(0, c0); pg.addColorStop(1, c1);
          g.fillStyle = pg; g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(wid, -len * 0.3, wid * 0.8, -len * 0.85, 0, -len); g.bezierCurveTo(-wid * 0.8, -len * 0.85, -wid, -len * 0.3, 0, 0); g.fill();
          g.strokeStyle = 'rgba(160,50,90,0.25)'; g.lineWidth = 0.5 * S; g.stroke();
          g.restore();
        };
        for (const a of [-1.15, 1.15]) pet(a, R * 1.05, R * 0.42, '#fde3ea', '#f07aa0');
        for (const a of [-0.65, 0.65]) pet(a, R * 1.2, R * 0.45, '#ffeef2', '#ec6f97');
        pet(-0.2, R * 1.25, R * 0.42, '#fff3f6', '#f287ab'); pet(0.25, R * 1.25, R * 0.42, '#fff0f4', '#ee7aa2');
        g.fillStyle = '#f7d85a'; g.beginPath(); g.ellipse(fx, fy - 1 * S, 3.2 * S, 1.6 * S, 0, 0, TAU); g.fill();
        pet(0, R * 0.9, R * 0.38, '#fff6f8', '#f49cb8');
      },
      pads(P) {
        return placePads(P, [[-2.55, 0.6, 2.4], [0.6, 0.62, 1.9], [2.45, 0.66, 1.4]], (i, r, rnd) => lotusLeaf(P, r, { ph: rnd() * 6, drops: [3, 2, 1][i] }));
      },
    },

    // 4 ─ 桧木汤桶
    {
      id: 'hinoki', swatch: ['#e2c08e', '#4ba39a'], name: '桧木汤桶', tags: ['3D', '和风'], desc: '桧木箍桶配黄铜桶箍，木纹温润，清水见底，水面漂着几颗柚子',
      shape: ellipseShape, margin: [24, 14, 56],
      fish: REAL,
      shadow: { color: 'rgba(60,40,10,0.22)', off: 2.2 }, ripple: '255,252,240',
      hud: { bg: 'rgba(253,249,241,0.95)', border: '#e0cba6', text: '#5e4730', strong: '#b0702c', bar: '#f1e6d2' },
      clip(P) { return waterPath(P, 9 * P.S); },
      background(g, P) {
        const S = P.S, rnd = P.rnd(401), RIM = 13 * S, DEPTH = 38 * S, water = waterPath(P, 9 * S), N = 40;
        groundShadow(g, P, { off: RIM, depth: DEPTH, k: 0.97, alpha: 0.32, blur: 12 });
        const tones = Array.from({ length: N }, () => rnd());
        wall(g, P, {
          off: RIM, depth: DEPTH, taper: 0.04, color: '#d8b07a', dark: '#5c3d1d', ao: 0.4, mat: { amb: 0.6, dif: 0.55 },
          tex: (w) => {
            for (let i = 0; i < N; i++) {      // 一块块桶板
              const a0 = i / N * TAU, a1 = (i + 1) / N * TAU;
              if (Math.sin((a0 + a1) / 2) < -0.1) continue;
              const p0 = rim(P, a0, RIM), p1 = rim(P, a1, RIM);
              w.fillStyle = tones[i] < 0.5 ? `rgba(255,235,200,${tones[i] * 0.25})` : `rgba(90,50,15,${(tones[i] - 0.5) * 0.3})`;
              w.beginPath(); w.moveTo(p0.x, p0.y); w.lineTo(p1.x, p1.y); w.lineTo(p1.x, p1.y + DEPTH + 2 * S); w.lineTo(p0.x, p0.y + DEPTH + 2 * S); w.closePath(); w.fill();
              w.strokeStyle = 'rgba(80,45,15,0.45)'; w.lineWidth = 0.7 * S; w.beginPath(); w.moveTo(p0.x, p0.y); w.lineTo(p0.x, p0.y + DEPTH + 2 * S); w.stroke();
              w.strokeStyle = 'rgba(120,75,30,0.16)'; w.lineWidth = 0.5 * S; w.beginPath();
              for (let k = 1; k < 4; k++) { const x = lerp(p0.x, p1.x, k / 4 + (rnd() - 0.5) * 0.1); w.moveTo(x, lerp(p0.y, p1.y, k / 4)); w.lineTo(x + (rnd() - 0.5) * 1.5 * S, lerp(p0.y, p1.y, k / 4) + DEPTH); }
              w.stroke();
            }
            for (const t of [0.24, 0.76]) {     // 黄铜桶箍
              const dy = DEPTH * t, cols = ['#4a3410', '#8c6524', '#f0d38a', '#c99a45', '#7c5a1e', '#3a280c'];
              cols.forEach((c, k) => { w.strokeStyle = c; w.lineWidth = 1.1 * S; w.beginPath(); for (let j = 0; j <= 60; j++) { const th = j / 60 * Math.PI, p = rim(P, th, RIM + 0.6 * S); const y = p.y + dy + k * 0.9 * S; j ? w.lineTo(p.x, y) : w.moveTo(p.x, y); } w.stroke(); });
            }
          },
        });
        roundRim(g, P, { outer: RIM, inner: 0, color: '#e9cc9c', phi: bullnose(0.3, 0.25), mat: { amb: 0.68, dif: 0.42, spec: 0.08, shin: 12 } });
        g.save(); g.clip(band(P, RIM, 0), 'evenodd');
        for (let i = 0; i < N; i++) {        // 桶板顶面的接缝、深浅和年轮
          const a0 = i / N * TAU, a1 = (i + 1) / N * TAU, o0 = rim(P, a0, RIM + 1 * S), i0 = rim(P, a0, -1 * S), o1 = rim(P, a1, RIM + 1 * S), i1 = rim(P, a1, -1 * S);
          g.fillStyle = tones[i] < 0.5 ? `rgba(255,240,210,${tones[i] * 0.3})` : `rgba(120,70,25,${(tones[i] - 0.5) * 0.28})`;
          g.beginPath(); g.moveTo(o0.x, o0.y); g.lineTo(o1.x, o1.y); g.lineTo(i1.x, i1.y); g.lineTo(i0.x, i0.y); g.closePath(); g.fill();
          g.strokeStyle = 'rgba(110,65,25,0.5)'; g.lineWidth = 0.6 * S; g.beginPath(); g.moveTo(o0.x, o0.y); g.lineTo(i0.x, i0.y); g.stroke();
          g.strokeStyle = 'rgba(150,95,40,0.18)'; g.lineWidth = 0.4 * S; g.beginPath();
          for (let k = 1; k < 4; k++) { const t = k / 4; g.moveTo(lerp(o0.x, i0.x, t), lerp(o0.y, i0.y, t)); g.lineTo(lerp(o1.x, i1.x, t), lerp(o1.y, i1.y, t)); }
          g.stroke();
        }
        g.restore();
        innerWall(g, P, water, {
          drop: 9 * S, top: '#c9a26c', bottom: '#8a6236', wet: 'rgba(255,240,210,0.3)',
          tex: (w) => { w.strokeStyle = 'rgba(80,45,15,0.35)'; w.lineWidth = 0.6 * S; w.beginPath(); for (let i = 0; i < N; i++) { const th = i / N * TAU; if (Math.sin(th) > 0) continue; const p = rim(P, th, -0.5 * S); w.moveTo(p.x, p.y); w.lineTo(p.x, p.y + 12 * S); } w.stroke(); },
        });
        fillWater(g, P, water, {
          floor: (w) => {
            w.fillStyle = '#d9bb8a'; w.fillRect(0, 0, P.W, P.H);
            const bw = 15 * S;
            for (let x = P.cx - P.rx - bw, i = 0; x < P.cx + P.rx + bw; x += bw, i++) {
              w.fillStyle = ['rgba(255,240,210,0.12)', 'rgba(120,80,30,0.1)', 'rgba(255,255,255,0.05)'][i % 3]; w.fillRect(x, 0, bw, P.H);
              w.strokeStyle = 'rgba(110,70,30,0.35)'; w.lineWidth = 0.8 * S; w.beginPath(); w.moveTo(x, 0); w.lineTo(x, P.H); w.stroke();
              w.strokeStyle = 'rgba(140,95,45,0.14)'; w.lineWidth = 0.5 * S; w.beginPath();
              for (let k = 1; k < 4; k++) { const xx = x + bw * k / 4; w.moveTo(xx, 0); w.bezierCurveTo(xx + 2 * S, P.H * 0.3, xx - 2 * S, P.H * 0.6, xx + (rnd() - 0.5) * 3 * S, P.H); }
              w.stroke();
            }
          },
          caustic: { alpha: 0.38, seed: 41, rgb: [255, 252, 225], cells: [22, 12], after: true },
          deep: '#1d8a86', mid: '#36a09a', shallow: '#6bb8a8', aDeep: 0.56, aShallow: 0.28, far: 0.3,
          shadow: { color: 'rgba(40,25,5,0.5)', blur: 12, dx: 5, dy: 7 },
        });
      },
      surface(g, P) { waterSurface(g, P, waterPath(P, 9 * P.S), { fresnel: 0.22, sky: '255,250,240', rimShadow: { color: 'rgba(50,30,10,0.35)', blur: 6, dx: 3, dy: 4 } }); },
      pads(P) {
        return placePads(P, [[-2.45, 0.62, 1.05], [-2.0, 0.4, 0.9], [0.7, 0.62, 0.95], [2.45, 0.6, 0.85]], (i, r) => yuzu(P, r, 410 + i, '#5ea79a'));
      },
    },

    // 5 ─ 玻璃鱼缸（3D）——保留原样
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

    // 6 ─ 珊瑚礁海缸
    {
      id: 'reef', swatch: ['#c8f0ea', '#1673b8'], name: '珊瑚礁海缸', tags: ['3D', '海缸'], desc: '超白玻璃无框海缸：蓝光下荧光珊瑚长满活石，正面看得到沙床和礁岩',
      shape: squircle(5), margin: [22, 10, 76],
      fish: REAL,
      shadow: { color: 'rgba(0,20,60,0.28)', off: 2.4 }, ripple: '230,248,255',
      hud: { bg: 'rgba(244,250,255,0.94)', border: '#bcd9ee', text: '#2f5470', strong: '#1f7fc0', bar: '#dfeef8' },
      background(g, P) {
        const S = P.S, rnd = P.rnd(601), DEPTH = 64 * S;
        groundShadow(g, P, { off: 2 * S, depth: DEPTH, alpha: 0.34, blur: 10, dx: 4 });
        const yb = P.cy + P.ry + DEPTH;
        wall(g, P, {
          off: 0, depth: DEPTH, color: '#2a86c4', dark: '#0b3f74', ao: 0.2, mat: { amb: 1, dif: 0 }, rimDark: 0.35,
          tex: (w) => reefSide(w, P, yb, DEPTH),
          after: (w) => {
            w.globalCompositeOperation = 'source-over';
            w.strokeStyle = 'rgba(16,24,32,0.9)'; w.lineWidth = 2.4 * S; w.beginPath();          // 缸底黑色硅胶边
            for (let j = 0; j <= 60; j++) { const th = j / 60 * Math.PI, r = P.R(th), x = P.cx + Math.cos(th) * P.rx * r, y = P.cy + Math.sin(th) * P.ry * r + DEPTH - 1.2 * S; j ? w.lineTo(x, y) : w.moveTo(x, y); }
            w.stroke();
            for (const sd of [-1, 1]) {                                                         // 玻璃竖边
              const x = P.cx + sd * (P.rx - 1.2 * S);
              const eg = w.createLinearGradient(0, P.cy, 0, P.cy + DEPTH + P.ry * 0.2);
              eg.addColorStop(0, 'rgba(210,250,240,0.9)'); eg.addColorStop(1, 'rgba(150,220,210,0.6)');
              w.strokeStyle = eg; w.lineWidth = 2 * S; w.beginPath(); w.moveTo(x, P.cy - P.ry * 0.1); w.lineTo(x, P.cy + DEPTH + P.ry * 0.05); w.stroke();
            }
          },
        });
        fillWater(g, P, P.path, {
          floor: (w) => reefFloor(w, P, rnd),
          caustic: { alpha: 0.32, seed: 61, rgb: [205, 232, 255], cells: [22, 12], after: true },
          deep: '#06307e', mid: '#0b4a9c', shallow: '#1d6fc0', aDeep: 0.32, aShallow: 0.1, far: 0.3,
          shadow: { color: 'rgba(0,15,50,0.5)', blur: 10, dx: 3, dy: 5 },
        });
      },
      surface(g, P) {
        waterSurface(g, P, P.path, { fresnel: 0.18, sky: '225,240,255', rimShadow: false, glint: false });
        const S = P.S;          // 灯具在水面上的倒影：两条柔和的亮带
        g.save(); g.clip(P.path); g.filter = `blur(${dpx(P, 6)}px)`;
        for (const x of [-0.35, 0.3]) { g.fillStyle = 'rgba(235,248,255,0.14)'; g.fillRect(P.cx + x * P.rx - 40 * S, P.cy - P.ry * 0.45 - 5 * S, 80 * S, 10 * S); }
        g.restore();
      },
      top(g, P) {
        const S = P.S;          // 玻璃上沿：超白玻璃的切面微微泛青
        g.strokeStyle = 'rgba(190,240,230,0.95)'; g.lineWidth = 2.6 * S; g.stroke(P.path);
        g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 0.9 * S; g.stroke(contour(P, 1 * S));
        g.strokeStyle = 'rgba(120,200,190,0.45)'; g.lineWidth = 1 * S; g.stroke(contour(P, -2.4 * S));
        g.lineCap = 'round'; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 2.5 * S;
        g.beginPath(); g.moveTo(P.cx - P.rx * 0.55, P.cy - P.ry + 3 * S); g.lineTo(P.cx - P.rx * 0.2, P.cy - P.ry + 3 * S); g.stroke();
      },
      pads() { return []; },
    },

    // 7 ─ 黑金镜池
    {
      id: 'obsidian', swatch: ['#23262c', '#d8b46a'], name: '黑金镜池', tags: ['3D', '高级'], desc: '抛光黑色花岗岩配一圈细金边，水面像一面暗镜，几盏浮蜡烛映着暖光',
      shape: squircle(3.4), margin: [24, 14, 44],
      fish: Object.assign({}, REAL, { outline: 0.25 }),
      shadow: { color: 'rgba(0,0,0,0.35)', off: 1.4 }, ripple: '220,200,160',
      hud: DARK_HUD,
      clip(P) { return waterPath(P, 4 * P.S); },
      background(g, P) {
        const S = P.S, rnd = P.rnd(701), RIM = 15 * S, DEPTH = 24 * S, water = waterPath(P, 4 * S);
        groundShadow(g, P, { off: RIM, depth: DEPTH, alpha: 0.42, blur: 12 });
        wall(g, P, {
          off: RIM, depth: DEPTH, color: '#1c1f24', dark: '#050607', ao: 0.4, mat: { amb: 0.9, dif: 0.3 },
          streak: [[0.16, 0.05, 0.14], [0.24, 0.012, 0.3], [0.62, 0.08, 0.05], [0.86, 0.02, 0.1]],
          tex: (w) => speckle(w, rnd, 700, pondBox(P, RIM + DEPTH), ['rgba(255,255,255,0.18)', 'rgba(200,190,170,0.12)'], 0.2 * S, 0.5 * S),
          after: (w) => { metalStroke(w, P, contour(P, RIM, { dy: DEPTH - 2 * S }), 1.2); },
        });
        roundRim(g, P, { outer: RIM, inner: 0, color: '#23262c', phi: bullnose(0.18, 0.1), mat: { amb: 0.85, dif: 0.35, spec: 1.1, shin: 40 } });
        g.save(); g.clip(band(P, RIM, 0), 'evenodd');
        speckle(g, rnd, 900, pondBox(P, RIM), ['rgba(255,255,255,0.22)', 'rgba(220,200,160,0.18)', 'rgba(120,130,140,0.3)'], 0.2 * S, 0.55 * S);
        const pg = g.createLinearGradient(P.cx - P.rx, P.cy - P.ry - RIM, P.cx + P.rx * 0.2, P.cy + P.ry);   // 抛光面上一大片柔和的反光
        pg.addColorStop(0, 'rgba(255,255,255,0.1)'); pg.addColorStop(0.35, 'rgba(255,255,255,0.03)'); pg.addColorStop(0.5, 'rgba(255,255,255,0)');
        g.fillStyle = pg; g.fillRect(0, 0, P.W, P.H);
        g.restore();
        bevel(g, P, contour(P, RIM - 0.4 * S), { hi: 'rgba(255,255,255,0.45)', lo: 'rgba(255,255,255,0.05)', w: 0.8 });
        metalStroke(g, P, contour(P, 3 * S), 1.6);
        innerWall(g, P, water, { drop: 4 * S, top: '#16181c', bottom: '#0b0c0e', wet: 'rgba(255,230,180,0.2)' });
        fillWater(g, P, water, {
          floor: (w) => { w.fillStyle = '#0e1214'; w.fillRect(0, 0, P.W, P.H); speckle(w, rnd, 500, pondBox(P, 0), ['rgba(255,255,255,0.08)'], 0.2 * S, 0.5 * S); },
          caustic: { alpha: 0.08, seed: 71, rgb: [255, 230, 190] },
          deep: '#03161a', mid: '#06222a', shallow: '#0c3038', aDeep: 0.82, aShallow: 0.6, far: 0.2,
          shadow: { color: 'rgba(0,0,0,0.7)', blur: 12, dx: 4, dy: 6 },
        });
        g.save(); g.clip(water); g.filter = `blur(${dpx(P, 1.5)}px)`; g.globalAlpha = 0.35;   // 金边在水里的倒影
        metalStroke(g, P, contour(P, -3 * S, { f: (th) => 4 * S * Math.pow(Math.max(0, -Math.sin(th)), 0.75) }), 1.2);
        g.restore();
      },
      surface(g, P) {
        waterSurface(g, P, waterPath(P, 4 * P.S), { fresnel: 0.16, sky: '170,185,200', glint: 0.08, rimShadow: { color: 'rgba(0,0,0,0.5)', blur: 6, dx: 2.5, dy: 3.5 } });
      },
      pads(P) {
        return placePads(P, [[-2.45, 0.58, 0.72], [0.5, 0.64, 0.64], [2.5, 0.6, 0.6]], (i, r) => floatCandle(P, r));
      },
      over(ctx, P, t) {
        if (!P.cache.flame) P.cache.flame = glowDot(P, 16 * P.S, (a) => `rgba(255,180,90,${a * 0.5})`);
        if (!P.cache.spots) P.cache.spots = [[-2.45, 0.58, 0.72], [0.5, 0.64, 0.64], [2.5, 0.6, 0.6]].map(([th, d, k]) => { const p = P.point(th, d); return { x: p.x, y: p.y - 12 * P.S * k * 0.1, k }; });
        const c = P.cache.flame;
        ctx.globalCompositeOperation = 'lighter';
        P.cache.spots.forEach((s, i) => {
          const sz = 32 * P.S * s.k * 1.6;
          ctx.globalAlpha = 0.55 + 0.25 * Math.sin(t * 7.3 + i * 2) * Math.sin(t * 3.1 + i);
          ctx.drawImage(c, s.x - sz / 2, s.y - sz / 2, sz, sz);
        });
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      },
    },

    // 8 ─ 月夜石灯
    {
      id: 'moon', swatch: ['#14243a', '#ffc766'], name: '月夜石灯', tags: ['3D', '夜景'], desc: '夜里的庭院水池：石灯笼透出暖光，月亮倒映在水面，萤火虫点点',
      shape: organic, margin: [32, 20, 44],
      fish: REAL,
      shadow: { color: 'rgba(0,0,0,0.3)', off: 1.6 }, ripple: '170,200,240',
      hud: Object.assign({}, DARK_HUD, { bg: 'rgba(14,22,38,0.9)', border: '#2b3d5c', text: '#d4e1f5', strong: '#ffd27a', bar: '#24344f' }),
      background(g, P) {
        const S = P.S, rnd = P.rnd(801);
        gardenGround(g, P, rnd, { night: true, depth: 15, soil: ['#3a2b20', '#120c08'], grass: ['#2a4a3a', '#142a22', '#0e1e18'], blades: ['rgba(70,110,90,0.5)', 'rgba(20,45,35,0.5)', 'rgba(110,150,130,0.3)', 'rgba(15,30,25,0.5)'] });
        g.fillStyle = '#0a1622'; g.fill(contour(P, 4 * S));
        fillWater(g, P, P.path, {
          floor: (w) => pebbleFloor(w, P, rnd, { base: '#2a2f35', n: 500, r0: 1.6, r1: 4, cols: ['#4b525a', '#3c434b', '#59606a', '#343a41'] }),
          deep: '#030a18', mid: '#06142a', shallow: '#10284a', aDeep: 0.92, aShallow: 0.62, far: 0.3,
          shadow: { color: 'rgba(0,0,0,0.7)', blur: 12, dx: 5, dy: 7 },
        });
      },
      surface(g, P) {
        const S = P.S;
        waterSurface(g, P, P.path, { tint: 'rgba(5,14,35,0.32)', fresnel: 0.14, sky: '120,150,210', glint: false, rimShadow: { color: 'rgba(0,0,0,0.55)', blur: 6, dx: 3, dy: 4 } });
        g.save(); g.clip(P.path);
        const mx = P.cx - P.rx * 0.28, my = P.cy - P.ry * 0.12;         // 月亮的倒影
        const mg = g.createRadialGradient(mx, my, 0, mx, my, 34 * S);
        mg.addColorStop(0, 'rgba(255,250,225,0.5)'); mg.addColorStop(0.3, 'rgba(230,240,255,0.16)'); mg.addColorStop(1, 'rgba(200,220,255,0)');
        g.fillStyle = mg; g.fillRect(0, 0, P.W, P.H);
        g.save(); g.filter = `blur(${dpx(P, 0.8)}px)`; g.fillStyle = 'rgba(255,251,232,0.92)'; g.beginPath(); g.ellipse(mx, my, 8.5 * S, 7 * S, 0, 0, TAU); g.fill(); g.restore();
        const lp = rim(P, -0.6, 20 * S), lx = lp.x, ly = P.cy - P.ry * 0.2;   // 石灯笼的暖光倒影
        g.save(); g.translate(lx - 6 * S, ly + 8 * S); g.scale(0.45, 1.4);
        const lg = g.createRadialGradient(0, 0, 0, 0, 0, 30 * S);
        lg.addColorStop(0, 'rgba(255,190,100,0.42)'); lg.addColorStop(0.4, 'rgba(255,160,70,0.14)'); lg.addColorStop(1, 'rgba(255,150,60,0)');
        g.fillStyle = lg; g.beginPath(); g.arc(0, 0, 30 * S, 0, TAU); g.fill(); g.restore();
        g.restore();
      },
      top(g, P) {
        const S = P.S;
        const stones = makeStones(P, 802, { rows: [{ off: 14, jit: 4, min: 7, max: 11, gap: 1.5, skip: 0.15 }, { off: 3, jit: 3, min: 8, max: 14, gap: 1.6 }] });
        drawStones(g, P, stones, { tones: ['#5c6470', '#4e5662', '#66707c', '#454c57'], side: '#2c323b', lo: '#161a20', moss: ['rgba(50,85,60,0.75)', 'rgba(80,120,90,0.6)'], mossy: 0.35, fleck: 'rgba(160,180,210,0.2)', rimLight: 'rgba(200,215,255,0.4)', shadow: 'rgba(0,0,0,0.55)' });
        grassClumps(g, P, P.rnd(803), 8, ['#1f3a2c', '#2f5240', '#14281f'], 10);
        const lp = rim(P, -0.6, 20 * S);                                  // 石灯笼的暖光照在附近的石头上
        g.save(); g.globalCompositeOperation = 'lighter';
        const wg = g.createRadialGradient(lp.x, lp.y - 20 * S, 0, lp.x, lp.y - 20 * S, 90 * S);
        wg.addColorStop(0, 'rgba(255,170,80,0.22)'); wg.addColorStop(0.5, 'rgba(255,150,60,0.06)'); wg.addColorStop(1, 'rgba(255,150,60,0)');
        g.fillStyle = wg; g.fillRect(0, 0, P.W, P.H); g.restore();
        stoneLantern(g, P, lp.x, lp.y, 70 * S);
      },
      pads(P) {
        return placePads(P, [[-2.55, 0.6, 1.35], [2.3, 0.6, 1.05], [0.95, 0.66, 0.8]], (i, r, rnd) =>
          lilyLeaf(P, r, {
            rot: rnd() * TAU, ph: rnd() * 10, c1: '#3f6a4c', c2: '#24473a', c3: '#142c24', rim: 'rgba(140,180,200,0.28)', vein: 'rgba(170,210,230,0.12)', shadow: 'rgba(0,0,0,0.5)',
            flower: i === 0 ? (g) => lilyFlower(g, P, r * 0.6, { at: [r * 0.1, -r * 0.06], base: '#ffffff', mid: '#f4f6ff', tip: '#cfd8f0', shade: 'rgba(40,50,90,0.4)', line: 'rgba(90,100,150,0.25)' }) : null,
          }));
      },
      over(ctx, P, t) {
        const S = P.S;
        if (!P.cache.fly) P.cache.fly = glowDot(P, 8 * S, (a) => `rgba(220,255,150,${a})`);
        if (!P.cache.lamp) P.cache.lamp = glowDot(P, 40 * S, (a) => `rgba(255,170,80,${a * 0.35})`);
        const lp = rim(P, -0.6, 20 * S);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.5 + 0.2 * Math.sin(t * 6.1) * Math.sin(t * 2.3);       // 灯火轻轻摇曳
        ctx.drawImage(P.cache.lamp, lp.x - 40 * S, lp.y - 82 * S, 80 * S, 80 * S);
        const mx = P.cx - P.rx * 0.28, my = P.cy - P.ry * 0.12;                   // 月影上的碎光
        ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(255,250,225,0.4)'; ctx.lineWidth = 1.1 * S; ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < 4; k++) { const y = my + (11 + k * 4.5) * S, w = (15 - k * 2.8) * S, x = mx + Math.sin(t * 1.4 + k * 1.3) * 3 * S; ctx.moveTo(x - w / 2, y); ctx.lineTo(x + w / 2, y); }
        ctx.stroke();
        const c = P.cache.fly, sz = 16 * S;                                        // 萤火虫
        for (let k = 0; k < 8; k++) {
          const x = P.cx + P.rx * 1.05 * Math.sin(t * 0.07 * (k + 2) + k * 1.7);
          const y = P.cy + P.ry * 0.95 * Math.cos(t * 0.06 * (k + 3) + k * 2.3);
          ctx.globalAlpha = 0.3 + 0.7 * Math.max(0, Math.sin(t * 1.6 + k * 1.3));
          ctx.drawImage(c, x - sz / 2, y - sz / 2, sz, sz);
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      },
    },
  ];

  for (const t of THEMES) t.fish = Object.assign({ id: t.id, outline: 1, eyes: 'cute', blush: false, mouth: false, gloss: false, shade3d: false, glowAll: false, soft: 0, chub: 1 }, t.fish);
  const MAP = Object.fromEntries(THEMES.map((t) => [t.id, t]));
  // 旧版风格 → 最接近的新风格（老存档里的 theme 会自动换过来）
  const LEGACY = { cream: 'bowl', minimal: 'marble', ink: 'celadon', zen: 'koi', pixel: 'bowl', night: 'moon', candy: 'bowl', paper: 'marble', deck: 'hinoki' };
  const DEFAULT_ID = 'marble';
  const resolveId = (id) => (MAP[id] ? id : MAP[LEGACY[id]] ? LEGACY[id] : DEFAULT_ID);
  const getTheme = (id) => MAP[resolveId(id)];

  root.PondThemes = { THEMES, getTheme, resolveId, DEFAULT_ID };
})(typeof self !== 'undefined' ? self : this);
