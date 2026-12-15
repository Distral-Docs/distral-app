#!/usr/bin/env python3
"""Regenerates the web app's logo files and PNG app icons from brand/source/.

Sources (the master artwork, as supplied):
  brand/source/mark.png            the mark alone, on white
  brand/source/wordmark-light.png  mark + "distral docs", on white
  brand/source/wordmark-dark.png   mark + "distral docs", on near-black
  brand/source/app-icon.png        the rounded app tile, on light grey

Outputs in apps/web/public/:
  brand/mark-{light,dark}.png, brand/wordmark-{light,dark}.png  (transparent)
  icon-192.png, icon-512.png, favicon.png   (the app tile, transparent corners)
  icon-maskable-512.png, apple-touch-icon.png  (full-bleed, for OS masks)

Backgrounds are removed with colour-to-alpha, which is exact when the result is
drawn back over the original background and close to it over the app's own
light and dark surfaces. Needs Pillow and NumPy. The outputs are committed, so
builds don't need this script.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "brand" / "source"
OUT = ROOT / "apps" / "web" / "public"
LIGHT_BG = (255, 255, 255)
DARK_BG = (11, 13, 16)  # background of wordmark-dark.png
TILE_TOP, TILE_BOTTOM = (43, 46, 51), (15, 17, 20)  # the app tile's own gradient
MARK_RIGHT_EDGE = 1080  # in wordmark-dark.png the mark ends before this x; the text starts at ~1120


def load(name: str) -> np.ndarray:
    return np.array(Image.open(SRC / name).convert("RGB"))


def colour_to_alpha(arr: np.ndarray, bg: tuple[int, int, int]) -> Image.Image:
    a = arr.astype(np.float64)
    b = np.array(bg, dtype=np.float64)
    # Paper noise on the far side of the background colour is not ink.
    a = np.minimum(a, b) if b.mean() > 128 else np.maximum(a, b)
    over = np.where(a > b, (a - b) / (255 - b + 1e-9), (b - a) / (b + 1e-9))
    alpha = over.max(axis=2)
    alpha = np.clip(np.where(alpha < 0.02, 0, alpha), 0, 1)
    safe = np.where(alpha > 0, alpha, 1)
    colour = np.clip((a - b) / safe[..., None] + b, 0, 255)
    return Image.fromarray(np.dstack([colour, alpha * 255]).round().astype(np.uint8), "RGBA")


def trim(img: Image.Image, pad: int = 4) -> Image.Image:
    ink = np.array(img)[..., 3] > 12
    rows = np.where(ink.sum(axis=1) > 3)[0]
    cols = np.where(ink.sum(axis=0) > 3)[0]
    return img.crop((cols.min() - pad, rows.min() - pad, cols.max() + 1 + pad, rows.max() + 1 + pad))


def to_height(img: Image.Image, h: int) -> Image.Image:
    return img.resize((round(img.width * h / img.height), h), Image.LANCZOS)


def centred(img: Image.Image, size: int, fill: float = 1.0) -> Image.Image:
    side = max(img.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    inner = round(size * fill)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(canvas.resize((inner, inner), Image.LANCZOS), ((size - inner) // 2,) * 2)
    return out


def app_tile() -> Image.Image:
    src = Image.open(SRC / "app-icon.png").convert("RGB")
    dark = np.array(src).astype(int).mean(axis=2) < 110
    rows = np.where(dark.sum(axis=1) > 600)[0]
    cols = np.where(dark.sum(axis=0) > 600)[0]
    tile = src.crop((cols.min(), rows.min(), cols.max() + 1, rows.max() + 1))
    w, h = tile.size
    mask = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), radius=round(w * 0.235) * 4, fill=255)
    out = tile.convert("RGBA")
    out.putalpha(mask.resize((w, h), Image.LANCZOS))
    return out


def full_bleed(mark: Image.Image, size: int, fill: float) -> Image.Image:
    t = np.linspace(0, 1, size)[:, None, None]
    grad = np.array(TILE_TOP, float) * (1 - t) + np.array(TILE_BOTTOM, float) * t
    canvas = Image.fromarray((grad * np.ones((size, size, 3))).round().astype(np.uint8), "RGB").convert("RGBA")
    canvas.alpha_composite(centred(mark, size, fill))
    return canvas.convert("RGB")


def save(img: Image.Image, rel: str) -> None:
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, optimize=True)
    print(f"wrote {path.relative_to(ROOT)} {img.size[0]}x{img.size[1]}")


def main() -> None:
    wordmark_light = trim(colour_to_alpha(load("wordmark-light.png"), LIGHT_BG))
    wordmark_dark_full = colour_to_alpha(load("wordmark-dark.png"), DARK_BG)
    wordmark_dark = trim(wordmark_dark_full)
    mark_light = trim(colour_to_alpha(load("mark.png"), LIGHT_BG))
    mark_dark = trim(wordmark_dark_full.crop((0, 0, MARK_RIGHT_EDGE, wordmark_dark_full.height)))
    tile = app_tile()

    save(to_height(wordmark_light, 168), "brand/wordmark-light.png")
    save(to_height(wordmark_dark, 168), "brand/wordmark-dark.png")
    save(centred(mark_light, 192), "brand/mark-light.png")
    save(centred(mark_dark, 192), "brand/mark-dark.png")
    save(tile.resize((64, 64), Image.LANCZOS), "favicon.png")
    save(tile.resize((192, 192), Image.LANCZOS), "icon-192.png")
    save(tile.resize((512, 512), Image.LANCZOS), "icon-512.png")
    # Maskable icons must keep their content inside the centre 80% circle.
    save(full_bleed(mark_dark, 512, 0.62), "icon-maskable-512.png")
    # iOS rounds the corners itself and shows transparency as black.
    save(full_bleed(mark_dark, 180, 0.74), "apple-touch-icon.png")


if __name__ == "__main__":
    main()
