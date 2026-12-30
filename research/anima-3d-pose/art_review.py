"""Review alternatives share IDs. Publish only one new revision per changed ID."""

from pathlib import Path
import shutil
import sys
from pilot12 import extended
from factory_pack import verify, build, atomic, seal, verify_data, checked, assets
from studio import load, require, validate

SELECTED = ("A", "A", "B")


def collection(letters=SELECTED):
    pack = extended()
    pack["version"] = 4
    for i, letter in enumerate(letters, 10):
        p = pack["poses"][i - 1]
        data = load(Path(__file__).parent / f"candidates/{i}{letter}.json")
        angles = data.pop("cams")
        p.update(data)
        p.update(
            revision=2,
            gesture=p["hands"],
            description=", ".join(p[k] for k in ("torso", "hands", "legs")),
            trials=[],
            status="experimental",
        )
        for v, pair in zip(p["views"], angles, strict=True):
            v.update(angles=pair, status="experimental")
    validate(pack)
    return pack


def publish(base, out):
    old = verify(base)
    source = collection()
    require(old["version"] == 3 and old["id"] == source["id"], "v3 required")
    for p, r in zip(old["poses"], extended()["poses"], strict=True):
        require(all(p[k] == r[k] for k in ("id", "revision", "skeleton"))
                and all(all(v[k] == a[k] for k in a)
                        for v, a in zip(p["views"], r["views"], strict=True)), "v3 recipe")
    addition = out / "changed"
    build(dict(source, poses=source["poses"][9:]), addition)
    new = verify(addition)
    old["poses"] = old["poses"][:9]
    for folder, part in [(base, old), (addition, new)]:
        for a in assets(part):
            a["version"] = source["version"]
            path = checked(out, a["path"])
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists():
                shutil.copyfile(checked(folder, a["path"]), path)
    source["poses"] = old["poses"] + new["poses"]
    atomic(out / "manifest.json", verify_data(out, seal(source)))


if __name__ == "__main__":
    publish(*map(Path, sys.argv[1:]))
