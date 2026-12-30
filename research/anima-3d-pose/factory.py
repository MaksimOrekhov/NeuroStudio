"""Pose Factory. Every action is local, explicit and CPU only."""

import argparse
import sys
from copy import deepcopy
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

from factory_model import distance, geometry, pilot
from factory_pack import atomic, build, decisions, install, project, rollback, verify
from studio import PROFILES, framing, load, require, token, unique, validate


def mask(im):
    thumb = ImageOps.contain(im.crop(im.getbbox()), (96, 96), Image.Resampling.NEAREST)
    dst = Image.new("L", (96, 96))
    dst.paste(thumb.convert("L"), ((96 - thumb.width) // 2, (96 - thumb.height) // 2))
    return np.asarray(dst) > 0


def compare(a, b, x, y):
    candidates = []
    for mirrored in [False, True]:
        z = np.fliplr(y) if mirrored else y
        iou = float((x & z).sum() / max(1, (x | z).sum()))
        joints = distance(a["audit"]["feature"], b["audit"]["feature"], mirrored)
        support = a["support"] == b["support"]
        contacts = np.mean(
            [
                min(
                    1,
                    abs(
                        gap
                        - b["audit"]["gaps"].get(
                            (k[:-1] + ("R" if k[-1] == "L" else "L"))
                            if mirrored and k.endswith((".L", ".R"))
                            else k,
                            0,
                        )
                    ),
                )
                for k, gap in a["audit"]["gaps"].items()
            ]
        )
        score = float(
            joints + 0.08 * (1 - iou) + 0.035 * (not support) + 0.04 * contacts
        )
        candidates.append(
            dict(
                score=score,
                mirror=mirrored,
                iou=iou,
                joints=joints,
                duplicateGeometry=joints < 0.001,
            )
        )
    return min(candidates, key=lambda v: v["score"])


def sheets(root, out):
    from factory_sheets import sheet

    pack = verify(root)
    main = []
    views = []
    controls = []
    masks = []
    neighbors = []
    report = []
    for n, p in enumerate(pack["poses"], 1):
        label = f"{n:02}  /  {p['name']}"
        for v in p["views"]:

            def image(k, v=v):
                with Image.open(root / v["maps"][k]["path"]) as im:
                    return im.copy()

            card = image("preview")
            views.append((label + "   " + v["id"] + "   " + v["geometry"], card))
            if v["id"] == p["recommended"]:
                main.append((label, card))
                a = image("rgb")
                controls.extend(
                    [(label + "  6200", a), (label + "  7000", image("outline"))]
                )
                masks.append(mask(a))
    sheet(main, out / "01-historical-and-new.png", 4, (400, 540))
    sheet(views, out / "02-views.png", 3, (460, 485))
    sheet(controls, out / "03-controls.png", 4, (390, 455))
    if len(main) < 2:
        return
    for i, p in enumerate(pack["poses"]):
        ranking = []
        for j, q in enumerate(pack["poses"]):
            if j != i:
                ranking.append(
                    dict(**compare(p, q, masks[i], masks[j]), index=j, id=q["id"])
                )
        ranking.sort(key=lambda v: v["score"])
        report.append(dict(id=p["id"], neighbors=ranking[:3]))
        best = ranking[0]
        label, im = main[best["index"]]
        if best["mirror"]:
            im = ImageOps.mirror(im)
        neighbors.extend(
            [
                main[i],
                (
                    label
                    + ("   flipped" if best["mirror"] else "")
                    + f"   d={best['score']:.3f}",
                    im,
                ),
            ]
        )
    sheet(neighbors, out / "04-nearest.png", 2, (420, 360))
    atomic(out / "neighbors.json", report)


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    def action(name, *paths):
        task = sub.add_parser(name)
        for key in paths:
            task.add_argument(key, type=Path)
        return task

    create = action("create", "source")
    create.add_argument("--empty", metavar="ID")
    action("add", "source", "pose")
    action("check", "source")
    action("build", "source", "output").add_argument("ids", nargs="*")
    action("verify", "root")
    action("install", "root", "library")
    action("rollback", "library").add_argument("name")
    action("sheets", "root", "output")
    action("review", "source", "rows")
    action("wallpapers", "source", "output")
    view = action("view", "source")
    view.add_argument("pose")
    view.add_argument("name")
    view.add_argument("angles", nargs=2, type=float)
    draw = action("render", "source", "output")
    draw.add_argument("pose")
    draw.add_argument("view")
    draw.add_argument("profile", choices=PROFILES)
    draw.add_argument("--frame", type=Path)
    check = action("compatible", "source")
    check.add_argument("pose")
    check.add_argument("view")
    check.add_argument("profile", choices=PROFILES)
    a = parser.parse_args()
    cmd = a.command
    if cmd == "verify":
        verify(a.root)
        return
    if cmd == "install":
        print(install(a.root, a.library))
        return
    if cmd == "rollback":
        rollback(a.library, a.name)
        return
    if cmd == "sheets":
        sheets(a.root, a.output)
        return
    if cmd == "create":
        require(not a.source.exists(), "source exists")
        pack = pilot()
        if a.empty:
            pack.update(id=token(a.empty), poses=[])
        atomic(a.source, pack)
        return
    pack = load(a.source)
    validate(pack)
    require("checksum" not in pack, "edit source recipes only")
    if cmd == "check":
        return
    if cmd == "build":
        print("Rendered views:", build(pack, a.output, a.ids))
        return
    if cmd == "wallpapers":
        from factory_sheets import wallpaper_suite

        require(
            [p["id"] for p in pack["poses"]] == [p["id"] for p in pilot()["poses"]],
            "pilot report only",
        )
        wallpaper_suite(pack, a.output, lambda i, p: geometry(p))
        return
    if cmd == "add":
        item = load(a.pose)
        previous = unique(pack["poses"]).get(item["id"])
        if previous:
            require(item["revision"] > previous["revision"], "duplicate import")
            pack["poses"][pack["poses"].index(previous)] = item
        else:
            pack["poses"].append(item)
    elif cmd == "review":
        pack = decisions(pack, load(a.rows))
    else:
        p = unique(pack["poses"])[a.pose]
        if cmd == "view":
            v = deepcopy(unique(p["views"])[p["recommended"]])
            v.update(id=token(a.name), angles=a.angles, status="draft")
            p["views"].append(v)
        else:
            v = unique(p["views"])[a.view]
            require(a.profile in v["formats"], v["excluded"].get(a.profile, "format"))
            if cmd == "compatible":
                print(PROFILES[a.profile])
                return
            frame = framing(**load(a.frame)) if a.frame else framing()
            data, _ = project(
                a.output, pack, p, v, a.profile, frame, lambda: geometry(p)
            )
            print(
                data["geometry"],
                data["projection"]["warnings"],
                data["maps"]["rgb"]["path"],
            )
            return
    pack["version"] += 1
    validate(pack)
    atomic(a.source, pack)


if __name__ == "__main__":
    try:
        run()
    except (KeyError, ValueError, TypeError, OSError, IndexError) as err:
        sys.exit("Invalid: " + str(err))
