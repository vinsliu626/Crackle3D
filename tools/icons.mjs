// Rasterizes the app icon (same design as public/icons/icon.svg) to PNG without dependencies.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const T = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(b) { let c = -1; for (const x of b) c = T[(c ^ x) & 255] ^ (c >>> 8); return c ^ -1; }

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}
const cracks = [[[188, 150], [228, 200], [208, 238], [256, 262], [246, 312], [290, 336]], [[256, 262], [318, 236], [344, 190]], [[228, 200], [262, 186]]];

for (const [size, maskable] of [[192, false], [512, false], [512, true]]) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 3;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let acc = [0, 0, 0, 0];
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
      const u = ((x + (sx + 0.5) / ss) / size) * 512, v = ((y + (sy + 0.5) / ss) / size) * 512;
      const k = maskable ? 0.8 : 1, U = 256 + (u - 256) / k, V = 256 + (v - 256) / k;
      let c = [0, 0, 0, 0];
      const inRect = maskable || (Math.max(Math.abs(u - 256) - 144, 0) ** 2 + Math.max(Math.abs(v - 256) - 144, 0) ** 2 <= 112 * 112);
      if (inRect) {
        c = [...mix([255, 248, 243], [255, 217, 226], Math.min(1, Math.hypot(u - 256, v - 180) / 380)), 255];
        if (((U - 256) / 150) ** 2 + ((V - 420) / 26) ** 2 < 1) c = [...mix(c.slice(0, 3), [233, 183, 196], 0.55), 255];
        const d = Math.hypot(U - 256, V - 262);
        if (d < 160) {
          const t = Math.min(1, Math.hypot(U - 196, V - 180) / 230);
          c = [...(t < 0.6 ? mix([255, 194, 207], [255, 143, 166], t / 0.6) : mix([255, 143, 166], [232, 111, 138], (t - 0.6) / 0.4)), 255];
          let cd = Infinity;
          for (const line of cracks) for (let i = 0; i < line.length - 1; i++) cd = Math.min(cd, segDist(U, V, ...line[i], ...line[i + 1]));
          if (cd < 5.5) c = [255, 244, 230, 255];
          const hx = (U - 200) * Math.cos(0.52) + (V - 178) * Math.sin(0.52), hy = -(U - 200) * Math.sin(0.52) + (V - 178) * Math.cos(0.52);
          if ((hx / 34) ** 2 + (hy / 20) ** 2 < 1) c = [...mix(c.slice(0, 3), [255, 255, 255], 0.55), 255];
        }
      }
      acc = acc.map((a, i) => a + c[i]);
    }
    const o = (y * size + x) * 4;
    for (let i = 0; i < 4; i++) px[o + i] = Math.round(acc[i] / (ss * ss));
  }
  writeFileSync(new URL(`../public/icons/icon-${size}${maskable ? '-maskable' : ''}.png`, import.meta.url), png(size, px));
}
console.log('icons written');
