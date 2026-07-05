// Generates the PWA app icons (192px + 512px, plus a maskable 512px) as valid
// PNGs with no external image tooling. The icon is a slate-800 rounded tile with
// a centered emerald medical cross — matching the app's slate/emerald palette.
//
// Run once to (re)generate the committed icons:  node scripts/generate-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Palette (matches Tailwind slate-800 / emerald-500 used across the app).
const BG = [15, 23, 42]; // slate-900 backdrop
const TILE = [30, 41, 59]; // slate-800 tile
const CROSS = [16, 185, 129]; // emerald-500

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

// Draw the icon into an RGBA pixel buffer. `pad` insets the tile so the design
// stays inside the safe zone for maskable icons.
function draw(size, pad) {
  const px = Buffer.alloc(size * size * 4);
  const radius = size * 0.18;
  const tileMin = pad;
  const tileMax = size - pad;
  const armThick = size * 0.16;
  const armLen = size * 0.5;
  const mid = size / 2;

  const set = (x, y, [r, g, b]) => {
    const i = (y * size + x) * 4;
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = 255;
  };

  const inRoundedTile = (x, y) => {
    if (x < tileMin || x > tileMax || y < tileMin || y > tileMax) return false;
    // Round the corners of the tile.
    const corners = [
      [tileMin + radius, tileMin + radius],
      [tileMax - radius, tileMin + radius],
      [tileMin + radius, tileMax - radius],
      [tileMax - radius, tileMax - radius],
    ];
    const nearCorner =
      (x < tileMin + radius || x > tileMax - radius) &&
      (y < tileMin + radius || y > tileMax - radius);
    if (!nearCorner) return true;
    return corners.some(([cx, cy]) => Math.hypot(x - cx, y - cy) <= radius);
  };

  const inCross = (x, y) => {
    const dx = Math.abs(x - mid);
    const dy = Math.abs(y - mid);
    const horiz = dx <= armLen / 2 && dy <= armThick / 2;
    const vert = dy <= armLen / 2 && dx <= armThick / 2;
    return horiz || vert;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (inCross(x, y)) set(x, y, CROSS);
      else if (inRoundedTile(x, y)) set(x, y, TILE);
      else set(x, y, BG);
    }
  }
  return px;
}

function encodePng(size, pad) {
  const px = draw(size, pad);
  // Add the mandatory filter byte (0) at the start of each scanline.
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    px.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT_DIR, { recursive: true });
const targets = [
  ['pwa-192x192.png', 192, 24],
  ['pwa-512x512.png', 512, 64],
  ['pwa-maskable-512x512.png', 512, 110], // extra padding for the maskable safe zone
  ['apple-touch-icon.png', 180, 0], // apple icons render on their own tile — no pad
];
for (const [name, size, pad] of targets) {
  writeFileSync(join(OUT_DIR, name), encodePng(size, pad));
  console.log(`wrote public/${name} (${size}x${size})`);
}
