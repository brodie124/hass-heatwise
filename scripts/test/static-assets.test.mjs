// Manifest and icon tests (docs/05 § PWA manifest PWA-01..PWA-05; icon generation).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inflateSync } from 'node:zlib';

import { encodePng, renderAll, renderRgba, renderSvg } from '../gen-icons.mjs';
import { STATIC_DIR } from './helpers.mjs';

const manifest = JSON.parse(readFileSync(join(STATIC_DIR, 'manifest.webmanifest'), 'utf8'));
const iconPath = (name) => join(STATIC_DIR, 'icons', name);

function decodePng(buffer) {
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      assert.equal(data[9], 6);
    } else if (type === 'IDAT') idat.push(data);
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (stride + 1)], 0, 'filter type 0');
    raw.copy(rgba, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
  }
  return { width, height, rgba };
}

describe('manifest.webmanifest (PWA-01..PWA-05)', () => {
  it('PWA-01 id, start_url and scope are /heatwise/', () => {
    assert.equal(manifest.id, '/heatwise/');
    assert.equal(manifest.start_url, '/heatwise/');
    assert.equal(manifest.scope, '/heatwise/');
  });
  it('PWA-02 is named Heatwise, never Home Assistant', () => {
    assert.equal(manifest.name, 'Heatwise');
    assert.equal(manifest.short_name, 'Heatwise');
    assert.equal(/home assistant/i.test(JSON.stringify(manifest.name + manifest.short_name)), false);
  });
  it('PWA-03 theme_color is the light value and the display mode is standalone', () => {
    assert.equal(manifest.theme_color, '#F7F5F2');
    assert.equal(manifest.background_color, '#F7F5F2');
    assert.equal(manifest.display, 'standalone');
  });
  it('PWA-05 contains no secrets, URLs with hosts or user-specific data', () => {
    const text = JSON.stringify(manifest);
    assert.equal(/https?:\/\//.test(text), false);
    assert.equal(/token|secret|password|key/i.test(text), false);
  });
  it('lists the four own icons under /heatwise/icons/ and every file exists', () => {
    const srcs = manifest.icons.map((i) => i.src).sort();
    assert.deepEqual(srcs, [
      '/heatwise/icons/icon-192.png',
      '/heatwise/icons/icon-512.png',
      '/heatwise/icons/icon-maskable-512.png',
      '/heatwise/icons/icon.svg',
    ]);
    for (const icon of manifest.icons) {
      assert.ok(existsSync(iconPath(icon.src.replace('/heatwise/icons/', ''))), icon.src);
    }
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  });
});

describe('icons', () => {
  it('committed PNGs are valid RGBA images of the declared sizes', () => {
    for (const [name, size] of [
      ['icon-192.png', 192],
      ['icon-512.png', 512],
      ['icon-maskable-512.png', 512],
    ]) {
      const png = decodePng(readFileSync(iconPath(name)));
      assert.equal(png.width, size, name);
      assert.equal(png.height, size, name);
    }
  });

  it('generation is deterministic', () => {
    const a = renderAll();
    const b = renderAll();
    for (const name of Object.keys(a)) assert.ok(Buffer.from(a[name]).equals(Buffer.from(b[name])), name);
  });

  it('committed images match what gen-icons.mjs renders (pixels and SVG)', () => {
    assert.equal(readFileSync(iconPath('icon.svg'), 'utf8'), renderSvg());
    for (const [name, size, variant] of [
      ['icon-192.png', 192, 'any'],
      ['icon-512.png', 512, 'any'],
      ['icon-maskable-512.png', 512, 'maskable'],
    ]) {
      const committed = decodePng(readFileSync(iconPath(name)));
      assert.ok(committed.rgba.equals(renderRgba(size, variant)), `${name} pixels`);
    }
  });

  it('the maskable icon is full-bleed and the any icon has transparent rounded corners', () => {
    const maskable = decodePng(readFileSync(iconPath('icon-maskable-512.png')));
    const any = decodePng(readFileSync(iconPath('icon-512.png')));
    assert.equal(maskable.rgba[3], 255, 'maskable corner opaque');
    assert.equal(any.rgba[3], 0, 'any corner transparent');
    const centre = (512 * 256 + 256) * 4;
    assert.equal(any.rgba[centre + 3], 255);
  });

  it('encodePng round-trips arbitrary pixels', () => {
    const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4]);
    const png = decodePng(encodePng(2, 2, rgba));
    assert.ok(png.rgba.equals(rgba));
  });

  it('icon.svg is a self-contained SVG with no external references (TC-03)', () => {
    const svg = readFileSync(iconPath('icon.svg'), 'utf8');
    assert.match(svg, /^<svg /);
    assert.equal(/href=|<script|<image|url\(http/.test(svg), false);
  });
});
