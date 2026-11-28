"""Generate the placeholder brand images for the integration (standard library only).

Writes ``icon``/``dark_icon`` (256x256, ``@2x`` 512x512) and ``logo``/``dark_logo``
(512x128, ``@2x`` 1024x256) PNGs into ``custom_components/heatwise/brand/`` (04
Repository layout; HA >= 2026.3 local brand images).

Run:  wsl -d Ubuntu-24.04 -- bash scripts/dev/py.sh python scripts/dev/make_brand.py

The artwork is a simple thermometer mark and a pixel-font "HEATWISE" word mark; the
maintainer can replace the files with final artwork at any time.
"""

from __future__ import annotations

import math
from pathlib import Path
import struct
import zlib

OUT = Path(__file__).resolve().parents[2] / "custom_components" / "heatwise" / "brand"

# (background, foreground) per variant.
LIGHT = ((0xE8, 0x59, 0x0C), (0xFF, 0xFF, 0xFF))
DARK = ((0x2B, 0x2F, 0x36), (0xFF, 0x8A, 0x3D))

FONT = {
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
}


class Canvas:
    """RGBA canvas with anti-aliased signed-distance painting."""

    def __init__(self, width: int, height: int) -> None:
        self.w = width
        self.h = height
        self.px = bytearray(width * height * 4)  # transparent black

    def paint(self, sdf, color: tuple[int, int, int], box=None) -> None:
        """Blend ``color`` where ``sdf(x, y) < 0`` (distance in pixels, AA at edge)."""
        x0, y0, x1, y1 = box or (0, 0, self.w, self.h)
        for y in range(max(0, y0), min(self.h, y1)):
            for x in range(max(0, x0), min(self.w, x1)):
                cov = min(1.0, max(0.0, 0.5 - sdf(x + 0.5, y + 0.5)))
                if cov <= 0.0:
                    continue
                i = (y * self.w + x) * 4
                a_dst = self.px[i + 3] / 255.0
                a_out = cov + a_dst * (1.0 - cov)
                for c in range(3):
                    dst = self.px[i + c] / 255.0
                    out = (color[c] / 255.0 * cov + dst * a_dst * (1.0 - cov)) / a_out
                    self.px[i + c] = round(out * 255)
                self.px[i + 3] = round(a_out * 255)

    def png(self) -> bytes:
        raw = bytearray()
        stride = self.w * 4
        for y in range(self.h):
            raw.append(0)
            raw.extend(self.px[y * stride : (y + 1) * stride])

        def chunk(tag: bytes, data: bytes) -> bytes:
            body = tag + data
            return (
                struct.pack(">I", len(data))
                + body
                + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
            )

        header = struct.pack(">IIBBBBB", self.w, self.h, 8, 6, 0, 0, 0)
        return (
            b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + chunk(b"IEND", b"")
        )


def rounded_rect(cx: float, cy: float, hw: float, hh: float, r: float):
    def sdf(x: float, y: float) -> float:
        qx = abs(x - cx) - (hw - r)
        qy = abs(y - cy) - (hh - r)
        return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r

    return sdf


def circle(cx: float, cy: float, r: float):
    return lambda x, y: math.hypot(x - cx, y - cy) - r


def draw_mark(
    canvas: Canvas, ox: float, oy: float, size: float, variant, *, background: bool
) -> None:
    """Draw the thermometer mark in a ``size`` square at ``(ox, oy)``."""
    bg, fg = variant
    s = size
    if background:
        canvas.paint(rounded_rect(ox + s / 2, oy + s / 2, s / 2, s / 2, 0.22 * s), bg)
    # Outer thermometer (stem + bulb), then the "mercury" cut-out in the background.
    stem = rounded_rect(ox + 0.5 * s, oy + 0.40 * s, 0.075 * s, 0.24 * s, 0.075 * s)
    bulb = circle(ox + 0.5 * s, oy + 0.70 * s, 0.16 * s)
    canvas.paint(lambda x, y: min(stem(x, y), bulb(x, y)), fg)
    inner_stem = rounded_rect(
        ox + 0.5 * s, oy + 0.50 * s, 0.032 * s, 0.17 * s, 0.032 * s
    )
    inner_bulb = circle(ox + 0.5 * s, oy + 0.70 * s, 0.095 * s)
    canvas.paint(lambda x, y: min(inner_stem(x, y), inner_bulb(x, y)), bg)
    # Tick marks to the right of the stem.
    for i in range(3):
        ty = oy + (0.22 + 0.11 * i) * s
        tick = rounded_rect(ox + 0.67 * s, ty, 0.05 * s, 0.014 * s, 0.014 * s)
        canvas.paint(tick, fg)


def make_icon(size: int, variant) -> bytes:
    canvas = Canvas(size, size)
    draw_mark(canvas, 0, 0, size, variant, background=True)
    return canvas.png()


def make_logo(width: int, height: int, variant) -> bytes:
    canvas = Canvas(width, height)
    bg, fg = variant
    mark = height * 0.86
    draw_mark(canvas, height * 0.07, height * 0.07, mark, variant, background=True)
    # Word mark in a 5x7 pixel font.
    text = "HEATWISE"
    cell = height * 0.055
    gap = cell
    x = height * 1.1
    y = (height - 7 * cell) / 2
    for letter in text:
        glyph = FONT[letter]
        for row, bits in enumerate(glyph):
            for col, bit in enumerate(bits):
                if bit == "1":
                    sdf = rounded_rect(
                        x + (col + 0.5) * cell,
                        y + (row + 0.5) * cell,
                        cell * 0.5,
                        cell * 0.5,
                        cell * 0.12,
                    )
                    canvas.paint(
                        sdf,
                        (0x2B, 0x2F, 0x36) if variant is LIGHT else (0xF2, 0xF2, 0xF2),
                        box=(
                            int(x + col * cell) - 1,
                            int(y + row * cell) - 1,
                            int(x + (col + 1) * cell) + 2,
                            int(y + (row + 1) * cell) + 2,
                        ),
                    )
        x += 5 * cell + gap
    del bg, fg
    return canvas.png()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for prefix, variant in (("", LIGHT), ("dark_", DARK)):
        for suffix, scale in (("", 1), ("@2x", 2)):
            (OUT / f"{prefix}icon{suffix}.png").write_bytes(
                make_icon(256 * scale, variant)
            )
            (OUT / f"{prefix}logo{suffix}.png").write_bytes(
                make_logo(512 * scale, 128 * scale, variant)
            )
    for path in sorted(OUT.glob("*.png")):
        print(f"{path.relative_to(OUT.parents[2])}  {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
