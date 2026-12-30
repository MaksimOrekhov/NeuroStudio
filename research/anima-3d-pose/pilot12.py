"""Extend a verified R1 pack. Do not rasterize published controls again."""

from pathlib import Path
from copy import deepcopy
import shutil
import sys
from studio import PROFILES, load, validate, require
from revisions import revised
from factory_pack import verify, build, atomic, seal, verify_data, checked, assets


def extended():
    pack = revised()
    pack["version"] = 3
    for i in range(9, 13):
        data = load(Path(__file__).parent / f"candidates/{i}.json")
        p = deepcopy(pack["poses"][{10: 1, 11: 7}.get(i, 4)])
        angles = data.pop("cams")
        risk = data.pop("risk")
        p.update(data)
        p.update(
            revision=1,
            family=p["category"],
            gesture=p["hands"],
            description=", ".join(data[k] for k in ("torso", "hands", "legs")),
            risks=[risk],
            tags=[p["category"], p["mood"]],
            clothing="Check folds at contact",
            source="NeuroStudio",
            rights="Original posing, MakeHuman CC0",
            trials=[],
            status="experimental",
        )
        if i == 12:
            p["crops"] = ["full-body", "portrait"]
        for v, pair in zip(p["views"], angles, strict=True):
            v.update(angles=pair, status="experimental")
        pack["poses"].append(p)
    validate(pack)
    return pack


def extend(base, out):
    old = verify(base)
    source = extended()
    require(
        old["version"] == 2 and old["id"] == source["id"] and len(old["poses"]) == 8,
        "R1 required",
    )
    for p, r in zip(old["poses"], source["poses"]):
        require(
            all(p[k] == r[k] for k in ("id", "revision", "skeleton"))
            and all(
                all(v[k] == a[k] for k in a)
                for v, a in zip(p["views"], r["views"], strict=True)
            ),
            "R1 recipe",
        )
    addition = out / "new"
    build(dict(source, poses=source["poses"][8:]), addition)
    new = verify(addition)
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
    extend(*map(Path, sys.argv[1:]))
