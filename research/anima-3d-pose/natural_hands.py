"""R4.1 replacement recipes. Build an isolated six-pose pack, never edit v4–v6."""

import argparse
import os
import tempfile
from pathlib import Path

from expansion import expand
from refine import angles, revised
from studio import load, require, validate


def replacements():
    recipes = load(Path(__file__).with_name("config") / "natural_hands.json")
    pack = expand()
    original = pack["poses"]
    pack.update(version=7, poses=[])
    for item in recipes:
        n = item["base"]
        pose = revised(n) if n in angles else original[n - 1]
        name = item["name"]
        hands, legs, support = item["hands"], item["legs"], item["support"]
        pose.update(
            id=name.lower().replace(" ", "-"),
            name=name,
            hands=hands,
            legs=legs,
            gesture=hands,
            support=support,
            risks=item["risks"],
            head=item["head"],
            crops=item["crops"],
            source="Quality Studio R4.1 / MakeHuman",
            description=f"{name}, {hands}, {legs}",
            tags=[pose["category"], name],
            clothing="Check fabric around " + support,
            revision=item.get("revision", 1),
            trials=[],
            status="experimental",
        )
        pose["skeleton"].update(
            arms=item["arms"],
            legs=item["legBones"],
            spine=item["spine"],
            clavicle=item["clavicle"],
            roll=item["roll"],
            support=item["contact"],
        )
        for view, angle, profile in zip(
            pose["views"], item["angles"], item["profiles"], strict=True
        ):
            view.update(angles=angle, default=profile, status="experimental")
        pack["poses"].append(pose)
    validate(pack)
    return pack


def produce(root, action, engine):
    from factory_pack import build, verify
    from premium import batch
    from preview_pack import publish
    from web_catalog import publish_web

    root = root.resolve()
    root.mkdir(exist_ok=True, parents=True)
    pack = replacements()
    maps, prints, webp = root / "pack", root / "prints", root / "webp"
    if action == "maps":
        build(pack, maps)
    elif action == "render":
        args = argparse.Namespace(
            out=prints, mode="layers", material="pearl", light="soft",
            blender=os.getenv("BLENDER", "blender"), samples=24, engine=engine,
            only=None, source=pack,
        )
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            batch(args, Path(tmp))
    else:
        built = verify(maps)
        require(built["version"] == pack["version"], "version mismatch")
        for actual, expected in zip(built["poses"], pack["poses"], strict=True):
            for key, value in expected.items():
                if key != "views":
                    require(actual[key] == value, "wrong recipe: " + key)
            for view, ref in zip(actual["views"], expected["views"], strict=True):
                require(all(view[k] == v for k, v in ref.items()), "wrong view")
        records = publish(maps, prints, webp)
        require(all(r["iou"] > 0.90 for r in records), "projection mismatch")
        publish_web(maps, webp, root / "poses")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("out", type=Path)
    cli.add_argument("action", choices=["maps", "render", "publish"])
    cli.add_argument("--engine", choices=["optix", "cpu"], default="optix")
    options = cli.parse_args()
    produce(options.out, options.action, options.engine)
