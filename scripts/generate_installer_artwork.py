#!/usr/bin/env python3
"""Regenerate More AI Windows installer BMP artwork from the checked-in icon.

The MSI/Wix dialog bitmap is intentionally left-weighted: Wix draws default
dialog text over the right side, so the More AI brand art stays on the left and
the copy area remains dark/quiet instead of colliding with installer text.
"""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
CONF = json.loads((ROOT / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
VERSION = CONF.get("version", "1.0.8")
ASSET_DIR = ROOT / "src-tauri" / "installer-assets"
ICON_PATH = ROOT / "src-tauri" / "icons" / "icon.png"


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        Path("C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf"),
        Path("C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf"),
    ]
    for candidate in candidates:
        if candidate.exists():
            return ImageFont.truetype(str(candidate), size=size)
    return ImageFont.load_default()


def background(size: tuple[int, int]) -> Image.Image:
    width, height = size
    img = Image.new("RGB", size, "#050714")
    pixels = img.load()
    for y in range(height):
        for x in range(width):
            glow = max(0, 80 - int(((x - 42) ** 2 + (y - 38) ** 2) ** 0.5))
            blue = min(40, glow // 3)
            purple = min(34, glow // 4)
            pixels[x, y] = (5 + blue // 3, 7 + blue // 2, 20 + purple)
    return img


def logo(size: int) -> Image.Image:
    icon = Image.open(ICON_PATH).convert("RGBA")
    return icon.resize((size, size), Image.Resampling.LANCZOS)


def draw_centered(draw: ImageDraw.ImageDraw, box: tuple[int, int, int, int], text: str, fill: str, fnt: ImageFont.ImageFont) -> None:
    left, top, right, _bottom = box
    bbox = draw.textbbox((0, 0), text, font=fnt)
    width = bbox[2] - bbox[0]
    draw.text((left + ((right - left - width) / 2), top), text, fill=fill, font=fnt)


def save_bmp(img: Image.Image, name: str) -> None:
    ASSET_DIR.mkdir(parents=True, exist_ok=True)
    img.save(ASSET_DIR / name, format="BMP")


def make_wix_dialog() -> None:
    img = background((493, 312))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, 174, 312), fill="#050714")
    draw.line((174, 0, 174, 312), fill="#17213a", width=1)
    img.paste(logo(104), (33, 42), logo(104))
    draw_centered(draw, (12, 158, 162, 184), "More AI", "#ffffff", font(23, bold=False))
    draw_centered(draw, (12, 190, 162, 210), "by Trier OS", "#aeb7cc", font(13, bold=False))
    draw_centered(draw, (12, 246, 162, 264), f"v{VERSION}", "#75809a", font(10, bold=False))
    draw.rectangle((190, 28, 470, 284), outline="#111a31", width=1)
    save_bmp(img, "wix_dialog.bmp")


def make_wix_banner() -> None:
    img = background((493, 58))
    draw = ImageDraw.Draw(img)
    img.paste(logo(44), (8, 7), logo(44))
    draw.text((62, 12), "More AI by Trier OS", fill="#ffffff", font=font(18, bold=False))
    draw.text((62, 35), "Local-first AI creation platform", fill="#aeb7cc", font=font(11, bold=False))
    save_bmp(img, "wix_banner.bmp")


def make_nsis_header() -> None:
    img = background((150, 57))
    draw = ImageDraw.Draw(img)
    img.paste(logo(42), (7, 7), logo(42))
    draw.text((55, 12), "More AI", fill="#ffffff", font=font(15, bold=False))
    draw.text((56, 32), "by Trier OS", fill="#aeb7cc", font=font(9, bold=False))
    save_bmp(img, "nsis_header.bmp")


def make_nsis_sidebar() -> None:
    img = background((164, 314))
    draw = ImageDraw.Draw(img)
    img.paste(logo(104), (30, 34), logo(104))
    draw_centered(draw, (0, 157, 164, 184), "More AI", "#ffffff", font(22, bold=False))
    draw_centered(draw, (0, 190, 164, 210), "by Trier OS", "#aeb7cc", font(13, bold=False))
    draw_centered(draw, (0, 275, 164, 292), f"v{VERSION}", "#75809a", font(10, bold=False))
    save_bmp(img, "nsis_sidebar.bmp")


def main() -> None:
    make_wix_dialog()
    make_wix_banner()
    make_nsis_header()
    make_nsis_sidebar()


if __name__ == "__main__":
    main()
