// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Ikhwan Aditya Putra
//
// Generates the full Tauri desktop icon set in `src-tauri/icons/`:
//   - 32x32.png       (32x32 RGBA PNG)
//   - 128x128.png     (128x128 RGBA PNG)
//   - 128x128@2x.png  (256x256 RGBA PNG)
//   - icon.png        (512x512 RGBA PNG — default window icon; distinct from
//                      128x128@2x.png so no two tracked icons are byte-identical)
//   - icon.icns       (macOS ICNS container: 16, 32, 64, 128, 256 PNG chunks)
//   - icon.ico        (Windows multi-size ICO: 16, 32, 48 DIB + 256 PNG)
//
// All binaries are committed alongside this deterministic generator so every
// icon has reproducible provenance with zero external dependencies:
//
//     node src-tauri/icons/make-icon.mjs
//
// Placeholder geometric artwork on purpose: a solid dark ground with a centred
// anti-aliased ring legible down to 16px.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';

// RGBA palette (matches original BGRA [0x1a, 0x18, 0x16, 0xff] / [0xe8, 0xe4, 0xdd, 0xff]).
const BG_RGBA = [0x16, 0x18, 0x1a, 0xff];
const FG_RGBA = [0xdd, 0xe4, 0xe8, 0xff];

/**
 * Supersampled (4x4) pixel colour in RGBA for a square icon of side `size`.
 * Uses normalised ring radii (inner 0.225 * size, outer 0.345 * size) so the
 * mark keeps consistent stroke weight across 16px..256px.
 */
function sampleRgba(x, y, size) {
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const inner = size * 0.22;
  const outer = size * 0.345;
  const samples = 4;
  let hits = 0;
  for (let sy = 0; sy < samples; sy += 1) {
    for (let sx = 0; sx < samples; sx += 1) {
      const px = x - 0.5 + (sx + 0.5) / samples;
      const py = y - 0.5 + (sy + 0.5) / samples;
      const r = Math.hypot(px - cx, py - cy);
      if (r >= inner && r <= outer) hits += 1;
    }
  }
  const t = hits / (samples * samples);
  const r = Math.round(BG_RGBA[0] + (FG_RGBA[0] - BG_RGBA[0]) * t);
  const g = Math.round(BG_RGBA[1] + (FG_RGBA[1] - BG_RGBA[1]) * t);
  const b = Math.round(BG_RGBA[2] + (FG_RGBA[2] - BG_RGBA[2]) * t);
  return [r, g, b, 0xff];
}

// IEEE 802.3 CRC-32 lookup table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** Encode a square `size x size` RGBA PNG buffer. */
function makePng(size) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8); // bit depth: 8
  ihdr.writeUInt8(6, 9); // colour type: RGBA (6)
  ihdr.writeUInt8(0, 10); // compression: deflate
  ihdr.writeUInt8(0, 11); // filter: adaptive
  ihdr.writeUInt8(0, 12); // interlace: none

  // Raw scanlines: filter byte 0 (None) + size * 4 RGBA bytes per row.
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = sampleRgba(x, y, size);
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Encode a 32-bit bottom-up DIB bitmap image for an ICO entry (`size <= 48`). */
function makeIcoDib(size) {
  // BITMAPINFOHEADER: height is doubled because an ICO DIB stores XOR colour
  // pixels followed by the 1bpp AND mask.
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12); // planes
  header.writeUInt16LE(32, 14); // bits per pixel
  header.writeUInt32LE(0, 16); // BI_RGB

  const colours = Buffer.alloc(size * size * 4);
  let at = 0;
  for (let row = size - 1; row >= 0; row -= 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = sampleRgba(x, row, size);
      colours[at++] = b;
      colours[at++] = g;
      colours[at++] = r;
      colours[at++] = a;
    }
  }

  // AND mask rows are 1bpp padded to 4-byte boundaries; opaque => all zeroes.
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  return Buffer.concat([header, colours, mask]);
}

/** Encode a multi-resolution Windows ICO (16, 32, 48 DIB + 256 PNG). */
function makeIco(png256) {
  const images = [
    { size: 16, data: makeIcoDib(16) },
    { size: 32, data: makeIcoDib(32) },
    { size: 48, data: makeIcoDib(48) },
    { size: 256, data: png256 },
  ];

  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0); // reserved
  dir.writeUInt16LE(1, 2); // type: icon
  dir.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = dir.length + images.length * 16;
  for (const img of images) {
    const entry = Buffer.alloc(16);
    // In ICO format, width/height 0 encodes 256px.
    entry.writeUInt8(img.size >= 256 ? 0 : img.size, 0);
    entry.writeUInt8(img.size >= 256 ? 0 : img.size, 1);
    entry.writeUInt8(0, 2); // palette size: not palettised
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += img.data.length;
  }

  return Buffer.concat([dir, ...entries, ...images.map((i) => i.data)]);
}

/** Encode a macOS ICNS container with standard PNG icon types (16..256px). */
function makeIcns(pngBySize) {
  const types = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
  ];
  const chunks = types.map(([type, size]) => {
    const payload = pngBySize.get(size);
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(8 + payload.length, 4);
    return Buffer.concat([header, payload]);
  });

  const body = Buffer.concat(chunks);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([fileHeader, body]);
}

const outDir = dirname(fileURLToPath(import.meta.url));
const pngBySize = new Map([
  [16, makePng(16)],
  [32, makePng(32)],
  [64, makePng(64)],
  [128, makePng(128)],
  [256, makePng(256)],
]);

const outputs = [
  ['32x32.png', pngBySize.get(32)],
  ['128x128.png', pngBySize.get(128)],
  ['128x128@2x.png', pngBySize.get(256)],
  ['icon.png', makePng(512)],
  ['icon.icns', makeIcns(pngBySize)],
  ['icon.ico', makeIco(pngBySize.get(256))],
];

for (const [name, data] of outputs) {
  const dest = join(outDir, name);
  writeFileSync(dest, data);
  console.log(`wrote ${dest} (${data.length} bytes)`);
}
