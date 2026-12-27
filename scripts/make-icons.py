#!/usr/bin/env python3
"""Regenerates the web app's logo files, gateway icons, connector icons, and plugin icons.

Source (the master artwork, as supplied):
  brand/source/mark.png            the mark alone, 2000x2000 RGBA PNG

Legacy files kept for reference (no longer read by this script):
  brand/source/wordmark-dark.png
  brand/source/wordmark-light.png
  brand/source/app-icon.png

Outputs in apps/web/public/:
  brand/mark-{light,dark}.png  (192x192 transparent; the app sets "Distral Docs" as live text beside it)
  brand/mark-art.webp          (1400x1400 transparent, behind the sign-in form)
  icon-192.png, icon-512.png, favicon.png   (the ribbon on a white rounded tile, so the dark
                                             graphite stays visible on dark browser tabs)
  icon-dark-{192,512}.png      (same white tile; MCP clients ask for these through
                                serverInfo.icons theme "dark", so the addresses stay)
  favicon.svg                  (wraps one PNG of the same tile, identical in light and dark)
  icon-maskable-512.png, apple-touch-icon.png  (full-bleed white; the system cuts the corners)

Outputs in apps/gateway/assets/:
  brand/mark-{light,dark}.png  (96x96 transparent)
  favicon.png, favicon.svg, apple-touch-icon.png, icon-{192,512}.png, icon-dark-{192,512}.png
  (exact copies of apps/web/public/)

Outputs in brand/connectors/ (connector directory listings and plugins):
  icon-128.png, icon-64.png      the ribbon on the white tile, each under 10 KB
  mark-light-128.png             bare mark for light backgrounds (ChatGPT light icon)
  mark-dark-128.png              white tile for dark backgrounds (ChatGPT dark icon)

Outputs in plugins/:
  codex/assets/logo.png                 (copy of brand/connectors/icon-128.png)
  chatgpt/assets/composer-icon.png      (copy of brand/connectors/icon-128.png)
  antigravity/assets/logo.png           (copy of brand/connectors/icon-128.png)
  chatgpt/assets/logo.png               (copy of apps/web/public/icon-512.png)
  cursor/assets/logo.png                (copy of apps/web/public/icon-512.png)
  distral-docs/.claude-plugin/icon.png  (copy of apps/web/public/icon-512.png)
  grok/assets/logo.png                  (copy of apps/web/public/icon-512.png)
  meta-ai/assets/logo.png               (copy of apps/web/public/icon-512.png)

Needs Pillow and NumPy. The outputs are committed, so builds don't need this script.
"""
import base64
import io
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "brand" / "source"
OUT = ROOT / "apps" / "web" / "public"
GATEWAY_OUT = ROOT / "apps" / "gateway" / "assets"
CONNECTORS = ROOT / "brand" / "connectors"
WHITE = (255, 255, 255)
TILE_RADIUS = 0.22  # corner radius of the icon tile, as a share of its side
MAX_DIRECTORY_ICON_BYTES = 10 * 1024


def defringe_alpha_edges(arr: np.ndarray, alpha_floor: int = 12, opaque_thresh: int = 250, iters: int = 5) -> np.ndarray:
    """Zeroes faint stray pixels and replaces white-matted edge RGB from nearby opaque pixels."""
    out = arr.copy()
    alpha = out[..., 3]
    stray = alpha <= alpha_floor
    out[stray] = 0

    rgb = out[..., :3].astype(np.float64)
    known = alpha >= opaque_thresh
    need = (alpha > alpha_floor) & ~known

    for _ in range(iters):
        if not np.any(need):
            break
        k_pad = np.pad(known.astype(np.float64), 1, mode="constant", constant_values=0.0)
        r_pad = np.pad(rgb * known[..., None], ((1, 1), (1, 1), (0, 0)), mode="constant", constant_values=0.0)
        count = np.zeros(alpha.shape, dtype=np.float64)
        acc = np.zeros_like(rgb)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                if dy == 0 and dx == 0:
                    continue
                ys = slice(1 + dy, 1 + dy + alpha.shape[0])
                xs = slice(1 + dx, 1 + dx + alpha.shape[1])
                count += k_pad[ys, xs]
                acc += r_pad[ys, xs]
        fill = need & (count > 0)
        if not np.any(fill):
            break
        rgb[fill] = acc[fill] / count[fill, None]
        known[fill] = True
        need[fill] = False

    out[..., :3] = np.clip(rgb, 0, 255).round().astype(np.uint8)
    return out


def trim(img: Image.Image, pad: int = 4) -> Image.Image:
    ink = np.array(img)[..., 3] > 12
    rows = np.where(ink.sum(axis=1) > 3)[0]
    cols = np.where(ink.sum(axis=0) > 3)[0]
    return img.crop((cols.min() - pad, rows.min() - pad, cols.max() + 1 + pad, rows.max() + 1 + pad))


def load_clean_mark(name: str = "mark.png") -> Image.Image:
    """Loads the RGBA master mark, removes low-alpha specks and white matte fringes, and trims."""
    raw = np.array(Image.open(SRC / name).convert("RGBA"))
    cleaned = defringe_alpha_edges(raw)
    return trim(Image.fromarray(cleaned, "RGBA"))


def centred(img: Image.Image, size: int, fill: float = 1.0) -> Image.Image:
    side = max(img.size)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    inner = round(size * fill)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(canvas.resize((inner, inner), Image.LANCZOS), ((size - inner) // 2,) * 2)
    return out


def full_bleed(mark: Image.Image, size: int, fill: float) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), WHITE + (255,))
    canvas.alpha_composite(centred(mark, size, fill))
    return canvas.convert("RGB")


def tile(mark: Image.Image, size: int, fill: float = 0.84) -> Image.Image:
    """The mark on a white rounded square with transparent corners."""
    scale = 4  # draw the corners larger and shrink them, for smooth edges
    mask = Image.new("L", (size * scale, size * scale), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * scale - 1, size * scale - 1), round(size * scale * TILE_RADIUS), fill=255)
    out = Image.new("RGBA", (size, size), WHITE + (0,))
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    out.alpha_composite(centred(mark, size, fill))
    return out


def lift_for_dark(img: Image.Image, gamma: float) -> Image.Image:
    """Saturation-preserving luminance lift so dark graphite reads on dark surfaces while neon stays vivid."""
    arr = np.array(img).astype(np.float64)
    rgb = arr[..., :3]
    y = (0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]) / 255.0
    cmax = rgb.max(axis=2)
    cmin = rgb.min(axis=2)
    sat = (cmax - cmin) / (cmax + 1e-6)
    g_eff = gamma + (1.0 - gamma) * 0.65 * sat
    scale = np.where(y > 1e-6, (np.maximum(y, 0.0) ** g_eff) / np.maximum(y, 1e-6), 0.0)
    arr[..., :3] = np.clip(rgb * scale[..., None], 0, 255)
    return Image.fromarray(np.round(arr).astype(np.uint8), "RGBA")


def svg_favicon(icon: Image.Image) -> str:
    buf = io.BytesIO()
    icon.save(buf, format="PNG", optimize=True)
    data = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><image width="64" height="64" href="{data}"/></svg>\n'


def save(img: Image.Image, rel: str, base: Path = OUT) -> None:
    path = base / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, optimize=True)
    print(f"wrote {path.relative_to(ROOT)} {img.size[0]}x{img.size[1]}")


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


def save_art(mark: Image.Image) -> None:
    """The mark at the size the sign-in screen draws it, behind the form."""
    out = OUT / "brand" / "mark-art.webp"
    centred(mark, 1400).save(out, "WEBP", quality=82, method=6)
    print(f"wrote {out.relative_to(ROOT)}")


def main() -> None:
    mark_light = load_clean_mark("mark.png")
    mark_dark = lift_for_dark(mark_light, 0.42)  # bright enough to read at 28px on a dark sidebar
    print(f"cleaned mark size: {mark_light.size[0]}x{mark_light.size[1]}")

    save(centred(mark_light, 192), "brand/mark-light.png")
    save(centred(mark_dark, 192), "brand/mark-dark.png")
    save_art(mark_light)
    # Favicons fill more of the tile than app icons: tabs show them at 16px.
    save(tile(mark_light, 64, 0.92), "favicon.png")
    (OUT / "favicon.svg").write_text(svg_favicon(tile(mark_light, 128, 0.92)))
    print("wrote apps/web/public/favicon.svg")
    for size in (192, 512):
        icon = tile(mark_light, size)
        save(icon, f"icon-{size}.png")
        save(icon, f"icon-dark-{size}.png")
    # Maskable icons must keep their content inside the centre 80% circle.
    save(full_bleed(mark_light, 512, 0.62), "icon-maskable-512.png")
    # iOS rounds the corners itself and shows transparency as black, so no tile here.
    save(full_bleed(mark_light, 180, 0.74), "apple-touch-icon.png")

    # Gateway assets (96x96 brand marks + exact copies of shared icons).
    save(centred(mark_light, 96), "brand/mark-light.png", base=GATEWAY_OUT)
    save(centred(mark_dark, 96), "brand/mark-dark.png", base=GATEWAY_OUT)
    for rel in (
        "favicon.png",
        "favicon.svg",
        "apple-touch-icon.png",
        "icon-192.png",
        "icon-512.png",
        "icon-dark-192.png",
        "icon-dark-512.png",
    ):
        dst = GATEWAY_OUT / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes((OUT / rel).read_bytes())
        print(f"copied {dst.relative_to(ROOT)}")

    save_small(tile(mark_light, 128), "icon-128.png")
    save_small(tile(mark_light, 64), "icon-64.png")

    # Plugin packages carry their own copies.
    plugins = ROOT / "plugins"
    for rel in (
        "codex/assets/logo.png",
        "chatgpt/assets/composer-icon.png",
        "antigravity/assets/logo.png",
    ):
        dst = plugins / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes((CONNECTORS / "icon-128.png").read_bytes())
    for rel in (
        "chatgpt/assets/logo.png",
        "cursor/assets/logo.png",
        "distral-docs/.claude-plugin/icon.png",
        "grok/assets/logo.png",
        "meta-ai/assets/logo.png",
    ):
        dst = plugins / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes((OUT / "icon-512.png").read_bytes())
    print("copied icons into plugins/")

    save_small(centred(mark_light, 128), "mark-light-128.png")
    save_small(tile(mark_light, 128), "mark-dark-128.png")


if __name__ == "__main__":
    main()
