"""NS-083. Compile a local API graph from a verified NS-033 history entry."""

import argparse
import json
from copy import deepcopy
from pathlib import Path

from .pair import node, pair, require, verify

SOURCES = ("1B", "2B", "3A", "4A")


def build(label, source):
    require(label in SOURCES, "unexpected source")
    n = int(label[0])
    verify(pair(n, source["90:77"]["inputs"]["text"])[label[1]], source)
    size = source["90:74"]["inputs"]
    g = {
        k: deepcopy(source[k])
        for k in ("90:71", "90:72", "90:73", "90:75", "90:77", "90:78", "90:76")
    }
    g["source"] = node("LoadImage", image=label + "-original.png")
    g["double"] = node(
        "ImageScale",
        image=["source", 0],
        upscale_method="lanczos",
        crop="disabled",
        width=2 * size["width"],
        height=2 * size["height"],
    )
    g["encode"] = node("VAEEncode", pixels=["double", 0], vae=["90:72", 0])
    g["90:76"]["inputs"].update(
        model=["90:78", 0], latent_image=["encode", 0], steps=18, cfg=4.0, denoise=0.22
    )
    for name, src in [("control", "double"), ("premium", "90:73")]:
        g[name] = node("SaveImage", images=[src, 0], filename_prefix=label + "-" + name)
    return g


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("label", choices=SOURCES)
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    args.out.write_text(
        json.dumps(
            build(args.label, json.loads(args.source.read_text("utf8"))), indent=2
        ),
        "utf8",
    )
