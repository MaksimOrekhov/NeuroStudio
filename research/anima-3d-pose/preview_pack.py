"""Distribution of baked WebP prints, independent of Blender and MakeHuman."""

from pathlib import Path
from PIL import Image, ImageChops, ImageStat
from factory_pack import verify, atomic, checked
from studio import digest, load, require, fingerprint


def feather_shadow(im):
    """Fade only the black Cycles catcher. Keep solid props and body opaque."""
    import numpy as np

    if im.mode != "RGBA":
        return im
    pixels = np.array(im)
    h, w = pixels.shape[:2]
    y, x = np.ogrid[:h, :w]
    edge = np.minimum(np.minimum(x, w - 1 - x), np.minimum(y, h - 1 - y))
    t = np.clip(edge / (min(w, h) * 0.095), 0, 1)
    strength = t * t * (3 - 2 * t)
    alpha = pixels[:, :, 3]
    shadow = (pixels[:, :, :3].max(2) == 0) & (alpha < 255)
    softened = alpha * strength * np.clip((alpha.astype(float) - 6) / 55, 0, 1)
    alpha[shadow] = np.rint(softened[shadow]).astype(np.uint8)
    return Image.fromarray(pixels)


def publish(pack, prints, out):
    import numpy as np

    # Compare against the actual technical map, not a rescaled preview.
    catalog = verify(pack)
    out.mkdir(exist_ok=True, parents=True)
    records = []
    for i, p in enumerate(catalog["poses"], 1):
        for v in p["views"]:
            name = f"{i:02}-{v['id']}"
            png = prints / (name + ".png")
            mask = prints / (name + "-mask.png")
            source = load(prints / (png.name + ".json"))
            if catalog["version"] == 4:
                require(source.get("binding") == fingerprint(
                    [p["skeleton"], v["angles"], v["scale"]]), "stale geometry")
            for path in (png, mask):
                require(
                    digest(path.read_bytes()) == source["sha256"][path.name],
                    "changed print",
                )
            ref = v["maps"]["rgb"]
            with Image.open(pack / ref["path"]) as rgb, Image.open(
                mask
            ) as shape, Image.open(png) as im:
                require(rgb.size == shape.size == im.size, "projection dimensions")
                a = np.asarray(rgb).max(2) > 32
                b = np.asarray(shape) > 0
                iou = float((a & b).sum() / (a | b).sum())
                require(np.isfinite(iou) and iou > 0, "empty projection: " + name)
                entry = dict(
                    pose=p["id"],
                    revision=p["revision"],
                    view=v["id"],
                    profile=v["default"],
                    rgb=ref["sha256"],
                    iou=iou,
                    files={},
                )
                layer = feather_shadow(im)
                for tag, edge in (
                    ("full", max(im.size)),
                    ("card", 480),
                    ("thumb", 192),
                ):
                    copy = layer.copy()
                    copy.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                    file = out / (name + "-" + tag + ".webp")
                    copy.save(file, quality=95, method=3 if copy.mode == "RGBA" else 6)
                    with Image.open(file) as encoded:
                        err = ImageStat.Stat(ImageChops.difference(copy, encoded.convert(copy.mode)))
                        entry["files"][tag] = dict(
                            path=file.name,
                            size=list(copy.size),
                            bytes=file.stat().st_size,
                            sha256=digest(file.read_bytes()),
                            mae=sum(err.mean) / 3,
                        )
            records.append(entry)
    atomic(out / "index.json", dict(pack=catalog["checksum"], views=records))
    return records


def consume(pack, root):
    catalog = verify(pack)
    index = load(root / "index.json")
    require(index["pack"] == catalog["checksum"], "wrong pack")
    expected = [
        (p["id"], p["revision"], v["id"], v["default"], v["maps"]["rgb"]["sha256"])
        for p in catalog["poses"]
        for v in p["views"]
    ]
    for view, identity in zip(index["views"], expected, strict=True):
        require(
            tuple(view[k] for k in ("pose", "revision", "view", "profile", "rgb"))
            == identity,
            "print binding",
        )
        require(set(view["files"]) == {"full", "card", "thumb"}, "print set")
        for file in view["files"].values():
            path = checked(root, file["path"])
            require(digest(path.read_bytes()) == file["sha256"], "print checksum")
            with Image.open(path) as im:
                require(
                    im.format == "WEBP" and list(im.size) == file["size"],
                    "print dimensions",
                )
                im.load()
    return index


if __name__ == "__main__":
    import sys

    pack, prints, out = map(Path, sys.argv[1:])
    publish(pack, prints, out)
    print("Verified", len(consume(pack, out)["views"]), "views")
