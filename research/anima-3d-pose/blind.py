"""Create independent blind pairs, without copying PNG metadata."""

import argparse
import json
import secrets
from pathlib import Path

from PIL import Image, ImageDraw


def order(left, right):
    return [left, right] if secrets.randbelow(2) else [right, left]


def board(rows):
    # rows = (caption, left image, right image), at native size
    width = max(a.width for _, a, b in rows)
    canvas = Image.new(
        "RGB", (2 * width + 72, sum(a.height + 70 for _, a, b in rows) + 24), "#171920"
    )
    draw = ImageDraw.Draw(canvas)
    y = 0
    for title, a, b in rows:
        if a.size != b.size:
            raise ValueError("unequal pair")
        for j, img in enumerate([a, b]):
            x = 24 + j * (width + 24) + (width - a.width) // 2
            draw.text(
                (x, y + 20), f"{title}    /    0{j + 1}", fill="#f4ddba", font_size=24
            )
            canvas.paste(img, (x, y + 70))
        y += a.height + 70
    return canvas


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("originals", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    target = args.out / "blind"
    target.mkdir(parents=True)
    key = {}
    for n in range(1, 5):
        key[n] = order("A", "B")
        board(
            [
                (
                    str(n),
                    *[
                        Image.open(args.originals / f"{n}{k}-original.png")
                        for k in key[n]
                    ],
                )
            ]
        ).save(target / f"{n}.png")
    (args.out / "key.json").write_text(json.dumps(key, indent=2))
