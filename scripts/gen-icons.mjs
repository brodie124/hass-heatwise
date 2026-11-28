#!/usr/bin/env node
/**
 * Generates the Heatwise icon set into frontend/static/icons/ using only Node built-ins
 * (own rasteriser + zlib PNG encoder). The glyph is an original flame, defined once below and
 * used for both the SVG and the PNGs, so they always match.
 *
 *   node scripts/gen-icons.mjs [--out <dir>]
 *
 * Output is deterministic for a given Node/zlib build; the committed images are the result of
 * running this script.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

export const COLORS = Object.freeze({
  background: [0xc2, 0x41, 0x0c], // heat accent, deep orange
  flame: [0xff, 0xf7, 0xed],
});

// Flame in a 100 x 100 unit space: [start, ...cubic segments as [c1, c2, end]].
const FLAME_OUTER = {
  start: [50, 8],
  segments: [
    [[50, 8], [80, 34], [80, 60]],
    [[80, 78], [66, 92], [50, 92]],
    [[34, 92], [20, 78], [20, 60]],
    [[20, 48], [27, 40], [33, 34]],
    [[35, 42], [40, 46], [44, 46]],
    [[44, 30], [46, 18], [50, 8]],
  ],
};
const FLAME_INNER = {
  start: [50, 52],
  segments: [
    [[58, 62], [64, 68], [64, 76]],
    [[64, 84], [58, 88], [50, 88]],
    [[42, 88], [36, 84], [36, 76]],
    [[36, 68], [44, 62], [50, 52]],
  ],
};

/** Icon variants: how large the glyph is and whether the background has rounded corners. */
export const VARIANTS = Object.freeze({
  any: { glyphSpan: 0.68, cornerRadius: 0.22 },
  maskable: { glyphSpan: 0.56, cornerRadius: 0 }, // full-bleed; glyph inside the 80 % safe zone
});

function pathData(shape) {
  const [sx, sy] = shape.start;
  const parts = [`M${sx} ${sy}`];
  for (const [c1, c2, end] of shape.segments) {
    parts.push(`C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${end[0]} ${end[1]}`);
  }
  parts.push('Z');
  return parts.join('');
}

const hex = ([r, g, b]) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** The SVG icon (purpose "any": rounded square background). */
export function renderSvg() {
  const { glyphSpan, cornerRadius } = VARIANTS.any;
  const size = 512;
  const scale = (size * glyphSpan) / 100;
  const bg = hex(COLORS.background);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">\n` +
    `  <title>Heatwise</title>\n` +
    `  <rect width="${size}" height="${size}" rx="${Math.round(size * cornerRadius)}" fill="${bg}"/>\n` +
    `  <g transform="translate(${size / 2} ${size / 2}) scale(${scale}) translate(-50 -50)">\n` +
    `    <path d="${pathData(FLAME_OUTER)}" fill="${hex(COLORS.flame)}"/>\n` +
    `    <path d="${pathData(FLAME_INNER)}" fill="${bg}"/>\n` +
    `  </g>\n` +
    `</svg>\n`
  );
}

/** Flattens a cubic Bezier path into a polygon (array of [x, y]). */
function flatten(shape, steps = 32) {
  const points = [shape.start.slice()];
  let [x0, y0] = shape.start;
  for (const [c1, c2, end] of shape.segments) {
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const u = 1 - t;
      const x = u * u * u * x0 + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end[0];
      const y = u * u * u * y0 + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end[1];
      points.push([x, y]);
    }
    [x0, y0] = end;
  }
  return points;
}

/** x positions where the polygon boundary crosses the horizontal line at y (sorted). */
function crossings(poly, y) {
  const xs = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  return xs.sort((p, q) => p - q);
}

/** Even-odd test against the crossings of one scanline. */
function insideCrossings(xs, x) {
  let inside = false;
  for (const crossing of xs) {
    if (crossing > x) break;
    inside = !inside;
  }
  return inside;
}

function insideRoundedSquare(x, y, size, radius) {
  if (radius === 0) return x >= 0 && x <= size && y >= 0 && y <= size;
  const cx = Math.min(Math.max(x, radius), size - radius);
  const cy = Math.min(Math.max(y, radius), size - radius);
  return x >= 0 && x <= size && y >= 0 && y <= size && (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
}

/** Rasterises one icon to RGBA bytes (4x4 supersampling). */
export function renderRgba(size, variant) {
  const { glyphSpan, cornerRadius } = VARIANTS[variant];
  const radius = size * cornerRadius;
  const scale = (size * glyphSpan) / 100;
  const outer = flatten(FLAME_OUTER);
  const inner = flatten(FLAME_INNER);
  const samples = 4;
  const data = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py += 1) {
    const sums = new Float64Array(size * 4); // r, g, b, coverage per pixel in this row
    for (let sy = 0; sy < samples; sy += 1) {
      const y = py + (sy + 0.5) / samples;
      const gy = (y - size / 2) / scale + 50;
      const outerXs = crossings(outer, gy);
      const innerXs = crossings(inner, gy);
      for (let px = 0; px < size; px += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = px + (sx + 0.5) / samples;
          if (!insideRoundedSquare(x, y, size, radius)) continue;
          const gx = (x - size / 2) / scale + 50;
          const colour =
            insideCrossings(outerXs, gx) && !insideCrossings(innerXs, gx) ? COLORS.flame : COLORS.background;
          sums[px * 4] += colour[0];
          sums[px * 4 + 1] += colour[1];
          sums[px * 4 + 2] += colour[2];
          sums[px * 4 + 3] += 1;
        }
      }
    }
    for (let px = 0; px < size; px += 1) {
      const count = sums[px * 4 + 3];
      const offset = (py * size + px) * 4;
      if (count > 0) {
        data[offset] = Math.round(sums[px * 4] / count);
        data[offset + 1] = Math.round(sums[px * 4 + 1] / count);
        data[offset + 2] = Math.round(sums[px * 4 + 2] / count);
      }
      data[offset + 3] = Math.round((count / (samples * samples)) * 255);
    }
  }
  return data;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encodes RGBA bytes as an 8-bit RGBA PNG (filter type 0 on every row). */
export function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** All icon files as { name -> Buffer | string }. */
export function renderAll() {
  return {
    'icon.svg': renderSvg(),
    'icon-192.png': encodePng(192, 192, renderRgba(192, 'any')),
    'icon-512.png': encodePng(512, 512, renderRgba(512, 'any')),
    'icon-maskable-512.png': encodePng(512, 512, renderRgba(512, 'maskable')),
  };
}

function main(argv) {
  const outIndex = argv.indexOf('--out');
  const outDir =
    outIndex >= 0 ? resolve(argv[outIndex + 1]) : resolve(HERE, '..', 'frontend', 'static', 'icons');
  mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(renderAll())) {
    writeFileSync(join(outDir, name), content);
    console.log(`wrote ${join(outDir, name)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
