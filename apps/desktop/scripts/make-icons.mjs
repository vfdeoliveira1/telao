// Gera os ícones do Telão Desktop sem dependências (Node puro):
//   build/icon.png      512×512 (electron-builder)
//   build/icon.ico      16…256 (exe + instalador)
//   resources/tray.ico  16…48 (bandeja do Windows)
//   resources/icon.png  256×256 (ícone da janela)
//
// Desenho: telinha dourada (#e8b04a) com tela escura e um "play", no mesmo estilo do
// favicon do site. Rasterização com supersampling para ter bordas suaves.
//
// Uso: node scripts/make-icons.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ACCENT = [232, 176, 74];
const SCREEN = [20, 23, 31];

// ---------- formas (coordenadas num quadro 512×512) ----------

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const s = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = s(x, y, ax, ay, bx, by);
  const d2 = s(x, y, bx, by, cx, cy);
  const d3 = s(x, y, cx, cy, ax, ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/** Cor do ponto (ou null = transparente), em ordem de pintura. */
function sample(x, y, small) {
  // em tamanhos pequenos a moldura fica mais grossa para continuar legível
  const frame = small ? 48 : 30;
  const screen = [40, 96, 472, 380];
  let color = null;
  // pé: haste + base
  if (inRoundRect(x, y, 226, 372, 286, 420, 6)) color = ACCENT;
  if (inRoundRect(x, y, 150, 410, 362, 448, 18)) color = ACCENT;
  // moldura e tela
  if (inRoundRect(x, y, ...screen, 44)) color = ACCENT;
  if (inRoundRect(x, y, screen[0] + frame, screen[1] + frame, screen[2] - frame, screen[3] - frame, 20)) color = SCREEN;
  // play
  if (inTriangle(x, y, [214, 170], [214, 306], [330, 238])) color = ACCENT;
  return color;
}

function render(size) {
  const ss = size <= 64 ? 8 : 4;
  const small = size <= 32;
  const scale = 512 / size;
  const px = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxx = 0; pxx < size; pxx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = sample((pxx + (sx + 0.5) / ss) * scale, (py + (sy + 0.5) / ss) * scale, small);
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            a++;
          }
        }
      }
      const i = (py * size + pxx) * 4;
      if (a) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
        px[i + 3] = Math.round((a / (ss * ss)) * 255);
      }
    }
  }
  return encodePng(size, size, px);
}

// ---------- PNG / ICO ----------

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** ICO com imagens PNG embutidas (aceito pelo Windows Vista+). */
function encodeIco(sizes) {
  const images = sizes.map((s) => ({ size: s, png: render(s) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const e = 6 + i * 16;
    header[e] = size >= 256 ? 0 : size;
    header[e + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bpp
    header.writeUInt32LE(png.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}

function write(rel, data) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log('gerado', rel, `${data.length} bytes`);
}

write('build/icon.png', render(512));
write('build/icon.ico', encodeIco([16, 24, 32, 48, 64, 128, 256]));
write('resources/tray.ico', encodeIco([16, 20, 24, 32, 40, 48]));
write('resources/icon.png', render(256));
