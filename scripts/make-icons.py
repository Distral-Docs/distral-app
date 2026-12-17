#!/usr/bin/env python3
"""Regenerates the web app's logo files and PNG app icons from brand/source/.

Sources (the master artwork, as supplied):
  brand/source/mark.png            the mark alone, on white
  brand/source/wordmark-dark.png   mark + a sample "distral docs", on near-black;
                                   only its mark is used, for the dark variant
  brand/source/wordmark-light.png  sample lockup on white, kept for reference
  brand/source/app-icon.png        the old rounded app tile, on light grey (no longer used)

Outputs in apps/web/public/:
  brand/mark-{light,dark}.png  (transparent; the app sets "Distral Docs" as live text beside it)
  icon-192.png, icon-512.png, favicon.png   (the ribbon alone on transparent, no tile: Atreya,
                                            2026-12-17, found the dark tile made the mark murky)
  icon-dark-{192,512}.png      (the dark-theme ribbon, lifted to read on dark surfaces; MCP clients
                                pick it through serverInfo.icons theme "dark")
  favicon.svg                  (wraps a light- and a dark-theme PNG of the ribbon; browsers that
                                read SVG favicons switch with the system theme)
  icon-maskable-512.png, apple-touch-icon.png  (full-bleed on near-white: iOS shows transparency
                                                as black, and maskable icons must be opaque)

Outputs in brand/connectors/ (connector directory listings and the Claude Code plugin):
  icon-128.png, icon-64.png      the ribbon on transparent, each under 10 KB
  mark-light-128.png             mark for light backgrounds (ChatGPT light icon)
  mark-dark-128.png              mark for dark backgrounds (ChatGPT dark icon)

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


def centred(img: Image.Image, size: int, fill: float = 1.0) -> Image.Image:
    side = max(img.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    inner = round(size * fill)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(canvas.resize((inner, inner), Image.LANCZOS), ((size - inner) // 2,) * 2)
    return out


PAPER = (248, 248, 250)  # the web app's light sidebar, for icons that can't be transparent


def full_bleed(mark: Image.Image, size: int, fill: float) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), PAPER + (255,))
    canvas.alpha_composite(centred(mark, size, fill))
    return canvas.convert("RGB")


def brightened(img: Image.Image, gamma: float = 0.45) -> Image.Image:
    """Lifts the dark-theme ribbon's graphite so it reads on dark tab bars at favicon size."""
    arr = np.array(img).astype(np.float64)
    arr[..., :3] = 255 * (arr[..., :3] / 255) ** gamma
    return Image.fromarray(arr.clip(0, 255).round().astype(np.uint8), "RGBA")


def svg_favicon(light: Image.Image, dark: Image.Image) -> str:
    import base64
    import io

    def data(img: Image.Image) -> str:
        buf = io.BytesIO()
        img.save(buf, format="PNG", optimize=True)
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()

    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        "<style>.d{display:none}@media (prefers-color-scheme:dark){.l{display:none}.d{display:inline}}</style>"
        f'<image class="l" width="64" height="64" href="{data(light)}"/>'
        f'<image class="d" width="64" height="64" href="{data(dark)}"/>'
        "</svg>\n"
    )


def save(img: Image.Image, rel: str) -> None:
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, optimize=True)
    print(f"wrote {path.relative_to(ROOT)} {img.size[0]}x{img.size[1]}")


CONNECTORS = ROOT / "brand" / "connectors"
MAX_DIRECTORY_ICON_BYTES = 10 * 1024


def save_small(img: Image.Image, name: str) -> None:
    """Saves a directory icon, reducing colours until it fits under 10 KB."""
    CONNECTORS.mkdir(parents=True, exist_ok=True)
    path = CONNECTORS / name
    img.save(path, optimize=True)
    for colours in (256, 128, 64, 32):
        if path.stat().st_size <= MAX_DIRECTORY_ICON_BYTES:
            break
        img.quantize(colors=colours, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(path, optimize=True)
    size = path.stat().st_size
    if size > MAX_DIRECTORY_ICON_BYTES:
        raise SystemExit(f"{path} is {size} bytes; directories want under 10 KB")
    print(f"{path.relative_to(ROOT)}: {size} bytes")


def main() -> None:
    wordmark_dark_full = colour_to_alpha(load("wordmark-dark.png"), DARK_BG)
    mark_light = trim(colour_to_alpha(load("mark.png"), LIGHT_BG))
    mark_dark = trim(wordmark_dark_full.crop((0, 0, MARK_RIGHT_EDGE, wordmark_dark_full.height)))

    save(centred(mark_light, 192), "brand/mark-light.png")
    save(centred(mark_dark, 192), "brand/mark-dark.png")
    favicon = centred(mark_light, 64)
    save(favicon, "favicon.png")
    (OUT / "favicon.svg").write_text(svg_favicon(favicon, brightened(centred(mark_dark, 64))))
    print("wrote apps/web/public/favicon.svg")
    save(centred(mark_light, 192, 0.92), "icon-192.png")
    save(centred(mark_light, 512, 0.92), "icon-512.png")
    # For MCP clients with dark surfaces (serverInfo.icons with theme "dark").
    save(brightened(centred(mark_dark, 192, 0.92)), "icon-dark-192.png")
    save(brightened(centred(mark_dark, 512, 0.92)), "icon-dark-512.png")
    # Maskable icons must keep their content inside the centre 80% circle.
    save(full_bleed(mark_light, 512, 0.62), "icon-maskable-512.png")
    # iOS rounds the corners itself and shows transparency as black.
    save(full_bleed(mark_light, 180, 0.74), "apple-touch-icon.png")

    save_small(centred(mark_light, 128, 0.92), "icon-128.png")
    save_small(centred(mark_light, 64), "icon-64.png")

    # Plugin packages carry their own copies.
    plugins = ROOT / "plugins"
    for rel in ("distral-docs/icon.png", "chatgpt/assets/composer-icon.png"):
        (plugins / rel).write_bytes((CONNECTORS / "icon-128.png").read_bytes())
    (plugins / "chatgpt/assets/logo.png").write_bytes((OUT / "icon-512.png").read_bytes())
    print("copied icons into plugins/")
    save_small(centred(mark_light, 128), "mark-light-128.png")
    save_small(centred(mark_dark, 128), "mark-dark-128.png")


if __name__ == "__main__":
    main()
