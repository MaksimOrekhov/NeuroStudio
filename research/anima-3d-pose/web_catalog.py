"""Publish only the portable catalog and its signed-by-hash assets."""

from pathlib import Path
import shutil
import sys
from preview_pack import consume
from factory_pack import verify, atomic, checked
from studio import digest, require, PROFILES


def publish_web(pack, prints, out):
    source = verify(pack)
    index = iter(consume(pack, prints)["views"])
    out.mkdir(exist_ok=True, parents=True)
    records = []
    for p in source["poses"]:
        views = []
        for v in p["views"]:
            media = next(index)
            files = {}
            for role, item in {
                **media["files"],
                "rgb": v["maps"]["rgb"],
                "outline": v["maps"]["outline"],
            }.items():
                path = checked(
                    pack if role in ("rgb", "outline") else prints, item["path"]
                )
                name = item["sha256"] + path.suffix
                shutil.copyfile(path, out / name)
                require(digest((out / name).read_bytes()) == item["sha256"], "copy")
                files[role] = name
            views.append(
                dict(
                    **{
                        k: v[k]
                        for k in (
                            "id",
                            "angles",
                            "mirror",
                            "geometry",
                            "scale",
                            "default",
                            "formats",
                            "projection",
                        )
                    },
                    files=files,
                    iou=media["iou"],
                    art=v["status"],
                    anima=any(t["view"] == v["id"] for t in p["trials"])
                )
            )
        records.append(
            dict(
                **{
                    k: p[k]
                    for k in (
                        "id",
                        "name",
                        "revision",
                        "category",
                        "support",
                        "hands",
                        "legs",
                        "head",
                        "mood",
                        "risks",
                        "crops",
                        "recommended",
                    )
                },
                art=p["status"],
                views=views
            )
        )
    atomic(
        out / "catalog.json",
        dict(id=source["id"], version=source["version"], poses=records),
    )


if __name__ == "__main__":
    publish_web(*map(Path, sys.argv[1:]))
