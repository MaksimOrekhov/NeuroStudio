"""Offline provenance and control checks against local review files."""

import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image, ImageChops

from .premium import SOURCES, build, require, verify


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate_png(path, graph, source_hash, size):
    with Image.open(path) as im:
        require(im.size == size and im.mode == "RGB", "output format")
        actual = json.loads(im.info["prompt"])
        require(
            actual["source"].pop("is_changed") == [source_hash], "embedded source hash"
        )
        verify(graph, actual)
        return im.copy()


def audit(root, label):
    def read(name):
        return json.loads((root / name).read_text("utf8"))

    source = root / f"originals/{label}-original.png"
    sha = digest(source)
    require(sha == read(f"measurements/{label}-first.json")["sha256"], "source hash")
    graph = build(label, read(f"graphs/{label}-source.json"))
    for variant in ("plan", "executed"):
        verify(graph, read(f"graphs/{label}-{variant}.json"))
    scale = graph["double"]["inputs"]
    size = scale["width"], scale["height"]
    stats = read(f"measurements/{label}.json")
    for folder in ("controls", "premium"):
        path = root / f"{folder}/{label}.png"
        require(digest(path) == stats[folder.rstrip("s")]["sha256"], "output hash")
        result = validate_png(path, graph, sha, size)
        if folder == "controls":
            with Image.open(source) as image:
                reference = image.resize(size, Image.Resampling.LANCZOS)
                require(
                    ImageChops.difference(reference, result).getbbox() is None,
                    "control drift",
                )
    records = stats["trace"]
    for kind in ("VAEEncode", "KSampler", "VAEDecode", "ImageScale"):
        require(sum(r["kind"] == kind for r in records) == 1, kind)
    require(
        any(r.get("shift") == 3 and r["latent"][0] == 1 for r in records),
        "shift or batch",
    )
    require(
        any(r.get("pixels") == [1, size[1], size[0], 3] for r in records),
        "encoder input",
    )
    return stats["prompt_id"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("reveal", type=Path)
    args = parser.parse_args()
    require(len({audit(args.reveal, label) for label in SOURCES}) == 4, "duplicate job")
    print("4 distinct jobs, graphs, PNG metadata, hashes and Lanczos controls verified")
