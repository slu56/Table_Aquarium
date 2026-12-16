// 生成应用图标：assets/icon.png（256×256，Windows / 托盘）和 assets/icon-1024.png（1024×1024，macOS 要求至少 512）
// 纯 Node 实现，无需额外依赖；图形按 256 的坐标画，输出时按目标尺寸采样
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SS = 3; // 3×3 超采样抗锯齿
let S = 256, K = 1, px = null;   // K：输出像素 → 256 设计坐标的比例

function blend(i, r, g, b, a) {
  const o = px[i + 3], na = a + o * (1 - a);
  if (na <= 0) return;
  px[i] = (r * a + px[i] * o * (1 - a)) / na;
  px[i + 1] = (g * a + px[i + 1] * o * (1 - a)) / na;
  px[i + 2] = (b * a + px[i + 2] * o * (1 - a)) / na;
  px[i + 3] = na;
}

// 用超采样覆盖率绘制任意形状
function shape(inside, color) {
  const [r, g, b, a = 1] = color;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let hit = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      if (inside((x + (sx + 0.5) / SS) * K, (y + (sy + 0.5) / SS) * K)) hit++;
    }
    if (hit) blend((y * S + x) * 4, r, g, b, a * hit / (SS * SS));
  }
}

function draw() {
const C = 128;
// 池边（石头色圆环）
shape((x, y) => Math.hypot(x - C, y - C) < 122, [150, 146, 132]);
shape((x, y) => Math.hypot(x - C, y - C) < 108, [42, 128, 140]);
// 水面高光
shape((x, y) => Math.hypot(x - 95, y - 85) < 60 && Math.hypot(x - C, y - C) < 108, [255, 255, 255, 0.1]);
// 荷叶
shape((x, y) => { const d = Math.hypot(x - 70, y - 178); const a = Math.atan2(y - 178, x - 70); return d < 26 && !(a > -0.3 && a < 0.3); }, [90, 170, 70]);

// 锦鲤：身体椭圆 + 尾巴三角 + 红斑
const fx = 140, fy = 118, ang = -0.5;
const local = (x, y) => { const dx = x - fx, dy = y - fy; return [dx * Math.cos(-ang) - dy * Math.sin(-ang), dx * Math.sin(-ang) + dy * Math.cos(-ang)]; };
const body = (x, y) => { const [u, v] = local(x, y); return (u / 62) ** 2 + (v / 24) ** 2 < 1; };
const tail = (x, y) => { const [u, v] = local(x, y); return u > 48 && u < 92 && Math.abs(v) < (u - 48) * 0.75 + 4; };
const finL = (x, y) => { const [u, v] = local(x, y); return ((u + 18) / 18) ** 2 + ((v - 26) / 9) ** 2 < 1; };
const finR = (x, y) => { const [u, v] = local(x, y); return ((u + 18) / 18) ** 2 + ((v + 26) / 9) ** 2 < 1; };
shape((x, y) => { const [u, v] = local(x - 5, y - 7); return (u / 62) ** 2 + (v / 24) ** 2 < 1; }, [0, 20, 30, 0.3]);
shape(tail, [255, 170, 90, 0.9]);
shape(finL, [255, 235, 220, 0.85]);
shape(finR, [255, 235, 220, 0.85]);
shape(body, [250, 246, 238]);
shape((x, y) => body(x, y) && (() => { const [u, v] = local(x, y); return Math.hypot(u + 30, v - 4) < 19 || Math.hypot(u - 12, v + 6) < 15; })(), [226, 58, 32]);
shape((x, y) => { const [u, v] = local(x, y); return Math.hypot(u + 50, v - 12) < 4 || Math.hypot(u + 50, v + 12) < 4; }, [15, 15, 20]);

}

function encode() {
// 编码 PNG
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4, o = y * (S * 4 + 1) + 1 + x * 4;
    raw[o] = Math.round(px[i]); raw[o + 1] = Math.round(px[i + 1]); raw[o + 2] = Math.round(px[i + 2]); raw[o + 3] = Math.round(px[i + 3] * 255);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
return png;
}

for (const [size, name] of [[256, 'icon.png'], [1024, 'icon-1024.png']]) {
  S = size; K = 256 / size; px = new Float32Array(S * S * 4);
  draw();
  const png = encode();
  const out = path.join(__dirname, '..', 'assets', name);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, png);
  console.log('已生成', out, png.length, 'bytes');
}
