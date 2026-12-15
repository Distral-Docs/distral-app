#!/usr/bin/env python3
"""Regenerates the PNG app icons in apps/web/public/ from the brand mark.

The mark is drawn from the same geometry as apps/web/public/icon.svg (a 128-unit
grid). Needs Pillow (`pip install pillow`). The PNGs are committed, so builds
don't need this script.
"""
from pathlib import Path

from PIL import Image, ImageDraw

RED = (235, 0, 0, 255)
WHITE = (255, 255, 255, 255)
OUT = Path(__file__).resolve().parent.parent / "apps" / "web" / "public"
SUPERSAMPLE = 8


def draw_mark(size: int, inset: float) -> Image.Image:
    """Full-bleed red square with the white mark; `inset` shrinks the mark into a safe zone."""
    big = size * SUPERSAMPLE
    img = Image.new("RGBA", (big, big), RED)
    d = ImageDraw.Draw(img)
    scale = big * (1 - 2 * inset) / 128
    off = big * inset

    def p(x: float, y: float) -> tuple[float, float]:
        return (off + x * scale, off + y * scale)

    def rect(x0, y0, x1, y1, fill, r=0.0):
        d.rounded_rectangle([p(x0, y0), p(x1, y1)], radius=r * scale, fill=fill)

    def half_disc(cx, cy, r, fill):
        d.pieslice([p(cx - r, cy - r), p(cx + r, cy + r)], start=-90, end=90, fill=fill)

    # The "D": outer shape, then its counter in the background colour.
    rect(40, 34, 64, 94, WHITE)
    half_disc(64, 64, 30, WHITE)
    rect(54, 48, 64, 80, RED)
    half_disc(64, 64, 16, RED)
    # The horizontal rail and the left post sit on top, as in the SVG.
    rect(24, 59, 104, 69, WHITE, r=2)
    rect(26, 42, 36, 86, WHITE, r=2)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    targets = {
        "apple-touch-icon.png": (180, 0.0),
        "icon-192.png": (192, 0.0),
        "icon-512.png": (512, 0.0),
        # Maskable: Android may crop to a circle, so keep the mark in the central 80%.
        "icon-maskable-512.png": (512, 0.1),
    }
    for name, (size, inset) in targets.items():
        draw_mark(size, inset).save(OUT / name, optimize=True)
        print(f"wrote {name}")


if __name__ == "__main__":
    main()
