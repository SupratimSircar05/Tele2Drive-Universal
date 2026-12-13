"""Render the original Tele2Drive Universal icon for desktop bundles."""

from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 512
SCALE = 3
ASSETS = Path(__file__).resolve().parents[1] / "assets"


def point(value):
    return tuple(coordinate * SCALE for coordinate in value)


def rectangle(draw, bounds, radius, **options):
    draw.rounded_rectangle(point(bounds), radius * SCALE, **options)


def circle(draw, x, y, radius, color):
    draw.ellipse(point((x - radius, y - radius, x + radius, y + radius)), fill=color)


def make_icon():
    size = SIZE * SCALE
    mask = Image.new("L", (size, size))
    rectangle(ImageDraw.Draw(mask), (26, 26, 486, 486), 112, fill=255)
    background = Image.new("RGBA", (size, size))
    shading = ImageDraw.Draw(background)
    top = (32, 78, 91)
    bottom = (15, 28, 46)
    for y in range(size):
        fraction = y / (size - 1)
        color = tuple(round(start + fraction * (end - start)) for start, end in zip(top, bottom))
        shading.line((0, y, size - 1, y), fill=color + (255,))
    background.putalpha(mask)

    draw = ImageDraw.Draw(background)
    rectangle(draw, (30, 30, 482, 482), 108, outline=(103, 177, 185, 150), width=3 * SCALE)
    mint = "#6ad9cd"
    ink = "#ecfcfc"
    for x in (166, 346):
        draw.line([point((x, 154)), point((x, 207)), point((256, 245))], fill=mint, width=22 * SCALE, joint="curve")
        circle(draw, x, 148, 25, mint)
    rectangle(draw, (110, 241, 402, 380), 38, fill="#132737", outline=ink, width=20 * SCALE)
    rectangle(draw, (156, 302, 279, 318), 8, fill=ink)
    circle(draw, 352, 310, 12, mint)

    icon = background.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    icon.save(ASSETS / "icon.png", optimize=True)
    icon.save(ASSETS / "icon.ico", sizes=[(side, side) for side in (16, 24, 32, 48, 64, 128, 256)])


if __name__ == "__main__":
    make_icon()
