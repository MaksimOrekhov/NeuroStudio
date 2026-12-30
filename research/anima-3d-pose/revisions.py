"""R1 pilot, retaining the original recipes and published map bytes."""

from pathlib import Path
import shutil
from factory_model import pilot
from factory_pack import verify, build, atomic, seal, verify_data, checked
from studio import load, require, unique


def revised(variant="5b"):
    pack = pilot()
    pack["version"] = 2
    changes = load(Path(__file__).with_name("config") / "revisions.json")
    for key in ("2", variant, "7"):
        p = pack["poses"][int(key[0]) - 1]
        p["skeleton"].update(changes[key])
        p.update(revision=2, status="experimental", trials=[])
        for view in p["views"]:
            view["status"] = "experimental"
    pack["poses"][4].update(
        torso="counter-tilt", head="towards R" if variant == "5b" else "towards L"
    )
    return pack


def upgrade(previous, root):
    old = verify(previous)
    new = revised()
    require(old["id"] == new["id"] and old["version"] == 1, "expected pilot v1")
    changed = dict(new, poses=[p for p in new["poses"] if p["revision"] == 2])
    build(changed, root / "changes")
    compiled = unique(verify(root / "changes")["poses"])
    original = unique(old["poses"])
    for i, recipe in enumerate(new["poses"]):
        key = recipe["id"]
        changed = key in compiled
        p = compiled[key] if changed else original[key]
        require(
            p["revision"] == recipe["revision"] and p["skeleton"] == recipe["skeleton"],
            "wrong source",
        )
        require(
            [
                {k: v[k] for k in r}
                for v, r in zip(p["views"], recipe["views"], strict=True)
            ]
            == recipe["views"],
            "camera mismatch",
        )
        new["poses"][i] = p
        for v in p["views"]:
            for a in v["maps"].values():
                a["version"] = new["version"]
                dest = checked(root, a["path"])
                dest.parent.mkdir(parents=True, exist_ok=True)
                if not dest.exists():
                    shutil.copyfile(
                        checked(root / "changes" if changed else previous, a["path"]),
                        dest,
                    )
    atomic(root / "manifest.json", verify_data(root, seal(new)))
