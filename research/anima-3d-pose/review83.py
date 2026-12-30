"""Private NS-083 review pack. Coordinates in original pixels, doubled exactly."""

import argparse
import json
from pathlib import Path

from blind import board, order
from PIL import Image
from workflows.premium import SOURCES, require

NAMES = ["emerald-satin", "ruby-velvet", "midnight-onyx", "ivory-dream"]
CROPS = {
    "06-faces": [
        (1, 300, 18, 506, 222),
        (2, 205, 0, 466, 278),
        (3, 166, 38, 434, 293),
        (4, 739, 22, 1056, 368),
    ],
    "07-eyes": [
        (1, 344, 104, 452, 163),
        (2, 293, 119, 413, 187),
        (3, 216, 120, 334, 208),
        (4, 810, 164, 987, 247),
    ],
    "08-hair-skin": [
        (1, 182, 154, 383, 398),
        (2, 202, 0, 443, 238),
        (2, 196, 233, 324, 475),
        (3, 340, 26, 574, 469),
        (3, 218, 250, 384, 549),
        (4, 907, 127, 1117, 572),
    ],
    "09-hands": [
        (1, 491, 508, 621, 686),
        (2, 319, 434, 582, 725),
        (3, 85, 654, 241, 917),
        (4, 352, 217, 614, 389),
        (4, 832, 454, 1140, 747),
    ],
    "10-legs-feet": [
        (1, 185, 957, 544, 1152),
        (2, 281, 782, 768, 1152),
        (3, 339, 869, 760, 1152),
        (4, 0, 332, 334, 568),
    ],
    "11-materials": [
        (1, 308, 113, 510, 426),
        (1, 273, 441, 570, 859),
        (2, 239, 160, 441, 377),
        (2, 90, 466, 324, 723),
        (3, 259, 139, 407, 342),
        (3, 172, 510, 485, 794),
        (4, 491, 272, 763, 657),
        (4, 677, 258, 965, 589),
    ],
    "12-anatomy": [
        (1, 151, 57, 351, 305),
        (2, 213, 542, 562, 823),
        (2, 504, 652, 742, 1032),
        (3, 226, 187, 492, 617),
        (3, 66, 811, 538, 1111),
        (4, 383, 191, 825, 462),
        (4, 740, 253, 1152, 704),
        (4, 72, 337, 533, 641),
    ],
}


def prepare(root):
    blind = root / "blind"
    reveal = root / "reveal"
    path = reveal / "key.json"
    if not path.exists():
        with path.open("x") as stream:
            json.dump(
                {
                    label: dict(zip(["01", "02"], order("controls", "premium")))
                    for label in SOURCES
                },
                stream,
                indent=2,
            )
    key = json.loads(path.read_text())
    blind.mkdir(exist_ok=True)
    full = []
    mini = []
    for n, label in enumerate(SOURCES, 1):
        require(set(key[label].values()) == {"controls", "premium"}, "key")
        pair = [
            Image.open(reveal / key[label][slot] / (label + ".png")).convert("RGB")
            for slot in ("01", "02")
        ]
        title = f"{n:02}   {NAMES[n - 1].replace('-', ' ').title()}"
        row = (title, *pair)
        full.append(row)
        board([row]).save(blind / f"{n:02}-{NAMES[n - 1]}.png")
        mini.append(
            (
                title,
                *[
                    im.resize((im.width // 3, im.height // 3), Image.Resampling.LANCZOS)
                    for im in pair
                ],
            )
        )
    board(mini).save(blind / "05-all.png")
    for name, boxes in CROPS.items():
        rows = []
        for n, *rect in boxes:
            title, a, b = full[n - 1]
            coords = tuple(x * 2 for x in rect)
            require(
                0 <= coords[0] < coords[2] <= a.width
                and 0 <= coords[1] < coords[3] <= a.height,
                "crop",
            )
            rows.append((title, a.crop(coords), b.crop(coords)))
        board(rows).save(blind / (name + ".png"))
    (reveal / "measurements/crops.json").write_text(json.dumps(CROPS, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    prepare(parser.parse_args().root)
