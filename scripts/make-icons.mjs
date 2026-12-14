// Draws the Hever icon (a watch face on a dark rounded square) into app/icons.
// No packages: shapes are tested per sample with 4x4 supersampling, then written as PNG and ICO.
// Run: node scripts/make-icons.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "icons");
const C = { bgTop: [26, 36, 50], bgBot: [12, 16, 22], ring: [226, 232, 240], tick: [106, 167, 255], hand: [240, 244, 248], core: [63, 178, 127], crown: [170, 180, 192] };

// Distance from point p to segment a-b.
function seg(px, py, ax, ay, bx, by) { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); }
const polar = (deg, r) => [0.5 + r * Math.sin((deg * Math.PI) / 180), 0.5 - r * Math.cos((deg * Math.PI) / 180)];

// Colour of one sample at unit coordinates (x, y), or null for transparent. Later layers win.
function sample(x, y, small) {
  const rr = 0.2, k = 0.04; // rounded square inset k, corner radius rr
  const qx = Math.max(0, Math.abs(x - 0.5) - (0.5 - k - rr)), qy = Math.max(0, Math.abs(y - 0.5) - (0.5 - k - rr));
  if (Math.hypot(qx, qy) > rr) return null;
  const t = (y - k) / (1 - 2 * k); let col = C.bgTop.map((v, i) => v + (C.bgBot[i] - v) * t);
  const d = Math.hypot(x - 0.5, y - 0.5);
  const ringR = 0.31, ringW = small ? 0.06 : 0.042;
  // crown on the right of the case
  if (x > 0.5 + ringR && x < 0.5 + ringR + 0.06 && Math.abs(y - 0.5) < 0.045) col = C.crown;
  if (Math.abs(d - ringR) < ringW / 2) col = C.ring;
  // hour ticks (big screens only); 12, 3, 6, 9 longer
  if (!small) for (let h = 0; h < 12; h++) {
    const long = h % 3 === 0, [ax, ay] = polar(h * 30, ringR - 0.05), [bx, by] = polar(h * 30, ringR - (long ? 0.11 : 0.08));
    if (seg(x, y, ax, ay, bx, by) < (long ? 0.016 : 0.011)) col = C.tick;
  }
  // hands: hour at ten, minute at two (the classic watch-ad time)
  const [hx, hy] = polar(-60, small ? 0.15 : 0.14), [mx, my] = polar(60, small ? 0.22 : 0.21);
  if (seg(x, y, 0.5, 0.5, hx, hy) < (small ? 0.032 : 0.022)) col = C.hand;
  if (seg(x, y, 0.5, 0.5, mx, my) < (small ? 0.026 : 0.016)) col = C.hand;
  if (d < (small ? 0.075 : 0.055)) col = C.core;
  return col;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4), S = 4, small = size <= 32;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const c = sample((x + (sx + 0.5) / S) / size, (y + (sy + 0.5) / S) / size, small);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const i = (y * size + x) * 4;
    if (a) { px[i] = r / a; px[i + 1] = g / a; px[i + 2] = b / a; px[i + 3] = (a / (S * S)) * 255; }
  }
  return px;
}

const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(size) {
  const px = render(size), raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(size, 0); ih.writeUInt32BE(size, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

for (const [name, size] of [["32x32.png", 32], ["128x128.png", 128], ["128x128@2x.png", 256], ["icon.png", 512]]) writeFileSync(join(OUT, name), png(size));
const sizes = [16, 24, 32, 48, 64, 256], imgs = sizes.map(png), hdr = Buffer.alloc(6 + 16 * sizes.length);
hdr.writeUInt16LE(1, 2); hdr.writeUInt16LE(sizes.length, 4);
let off = hdr.length;
sizes.forEach((s, i) => { const e = 6 + 16 * i; hdr[e] = s % 256; hdr[e + 1] = s % 256; hdr.writeUInt16LE(1, e + 4); hdr.writeUInt16LE(32, e + 6); hdr.writeUInt32LE(imgs[i].length, e + 8); hdr.writeUInt32LE(off, e + 12); off += imgs[i].length; });
writeFileSync(join(OUT, "icon.ico"), Buffer.concat([hdr, ...imgs]));
console.log("icons written to", OUT);
