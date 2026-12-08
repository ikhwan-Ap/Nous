// Generates `icon.ico`, the Windows application icon tauri-build embeds as a
// resource. The icon is committed, but a committed binary with no provenance
// is a file nobody can safely change; this script is how it is regenerated.
//
//     node src-tauri/icons/make-icon.mjs
//
// Placeholder artwork on purpose: a mark is a branding decision, and this is
// the smallest thing that lets the host build and show a window. Replace the
// palette or the glyph here rather than dropping in an unexplained .ico.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SIZE = 32;
const BACKGROUND = [0x1a, 0x18, 0x16, 0xff]; // BGRA
const FOREGROUND = [0xe8, 0xe4, 0xdd, 0xff];

/** Solid ground with a centred ring — legible at 16px, no detail to lose. */
function pixel(x, y) {
  const cx = (SIZE - 1) / 2;
  const cy = (SIZE - 1) / 2;
  const r = Math.hypot(x - cx, y - cy);
  return r > 7 && r < 11 ? FOREGROUND : BACKGROUND;
}

// BITMAPINFOHEADER: height is doubled because an ICO image carries the colour
// rows followed by the AND mask, and the header describes both.
const header = Buffer.alloc(40);
header.writeUInt32LE(40, 0);
header.writeInt32LE(SIZE, 4);
header.writeInt32LE(SIZE * 2, 8);
header.writeUInt16LE(1, 12); // planes
header.writeUInt16LE(32, 14); // bits per pixel
header.writeUInt32LE(0, 16); // BI_RGB

// DIB rows run bottom-up.
const colours = Buffer.alloc(SIZE * SIZE * 4);
let at = 0;
for (let row = SIZE - 1; row >= 0; row -= 1) {
  for (let x = 0; x < SIZE; x += 1) {
    const [b, g, r, a] = pixel(x, row);
    colours[at++] = b;
    colours[at++] = g;
    colours[at++] = r;
    colours[at++] = a;
  }
}

// Fully opaque: every alpha byte above is 0xff, so the mask stays clear.
const mask = Buffer.alloc((SIZE / 8) * SIZE);

const image = Buffer.concat([header, colours, mask]);

const dir = Buffer.alloc(6);
dir.writeUInt16LE(0, 0); // reserved
dir.writeUInt16LE(1, 2); // type: icon
dir.writeUInt16LE(1, 4); // one image

const entry = Buffer.alloc(16);
entry.writeUInt8(SIZE, 0);
entry.writeUInt8(SIZE, 1);
entry.writeUInt8(0, 2); // palette size: not palettised
entry.writeUInt8(0, 3); // reserved
entry.writeUInt16LE(1, 4); // planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(image.length, 8);
entry.writeUInt32LE(dir.length + entry.length, 12);

const out = join(dirname(fileURLToPath(import.meta.url)), 'icon.ico');
writeFileSync(out, Buffer.concat([dir, entry, image]));
console.log(`wrote ${out} (${dir.length + entry.length + image.length} bytes)`);
