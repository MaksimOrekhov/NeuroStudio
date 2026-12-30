"""Offline pack compiler. The manifest is the commit point for local builds."""

import os
import shutil
import tempfile
import uuid
from copy import deepcopy
from pathlib import Path

from PIL import Image

from studio import (
    PROFILES,
    digest,
    fingerprint,
    framing,
    load,
    require,
    token,
    unique,
    validate,
    write,
)


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(uuid.uuid4().hex + ".tmp")
    try:
        write(tmp, data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def checked(root, relative):
    path = root
    for part in relative.split("/"):
        require(
            part not in ("", ".", "..")
            and all(c.isascii() and (c.isalnum() or c in "-._") for c in part),
            "unsafe path",
        )
        path = path / part
        require(not path.is_symlink() and not path.is_junction(), "links forbidden")
    require(path.resolve().is_relative_to(root.resolve()), "outside package")
    return path


def seal(pack):
    return {
        **pack,
        "checksum": fingerprint({k: v for k, v in pack.items() if k != "checksum"}),
    }


def assets(pack):
    for p in pack["poses"]:
        for v in p["views"]:
            for a in v["maps"].values():
                yield a


def verify(root):
    pack = load(checked(root, "manifest.json"))
    return verify_data(root, pack)


def verify_data(root, pack):
    require(pack["poses"], "empty pack")
    require(pack["checksum"] == seal(pack)["checksum"], "manifest checksum")
    validate(pack)
    for p in pack["poses"]:
        for v in p["views"]:
            require(
                v["geometry"] in ("Ready", "Review")
                and set(v["maps"]) == {"rgb", "outline", "preview"},
                "incomplete view",
            )
            expected = binding(pack, p, v, v["default"], framing())
            for key, item in v["maps"].items():
                require(
                    item["path"] == f"assets/{v['cache']}/{key}.png"
                    and item["kind"] == key
                    and all(item[k] == x for k, x in expected.items()),
                    "wrong map binding",
                )
                check_file(root, item)
    return pack


def check_file(root, item):
    path = checked(root, item["path"])
    require(digest(path.read_bytes()) == item["sha256"], "asset checksum")
    with Image.open(path) as im:
        require(
            im.format == "PNG" and im.mode == "RGB" and list(im.size) == item["size"],
            "wrong dimensions",
        )
        im.verify()


def binding(pack, p, v, profile, frame):
    return dict(
        pack=pack["id"],
        version=pack["version"],
        pose=p["id"],
        revision=p["revision"],
        view=v["id"],
        profile=profile,
        framing=frame,
        angles=v["angles"],
        scale=v["scale"],
        size=PROFILES[profile]["control"],
    )


def renderer_id():
    return fingerprint(
        [
            digest(Path(__file__).with_name(k).read_bytes().replace(b"\r\n", b"\n"))
            for k in (
                "rig.py",
                "pose.py",
                "validation.py",
                "rendering.py",
                "raster.cjs",
                "factory_model.py",
                "factory_render.py",
                "studio.py",
            )
        ]
    )


def project(root, pack, p, v, profile, frame, geometry):
    from factory_render import maps

    require(profile in v["formats"], v["excluded"].get(profile, "unknown format"))
    require(not frame["mirror"] or v["mirror"], "mirror disabled")
    meta = binding(pack, p, v, profile, frame)
    key = fingerprint(
        [
            renderer_id(),
            p["rig"],
            v.get("prop"),
            p["skeleton"],
            {k: x for k, x in meta.items() if k not in ("pack", "version")},
        ]
    )
    folder = checked(root, "assets/" + key)
    cached = checked(folder, "cache.json")
    if cached.is_file():
        data = load(cached)
        require(data == seal(data) and data["cache"] == key, "broken cache")
        require(set(data["maps"]) == {"preview", "rgb", "outline"}, "invalid cache set")
        for name, a in data["maps"].items():
            require(
                a["path"] == f"assets/{key}/{name}.png"
                and a["kind"] == name
                and all(
                    a[k] == x for k, x in meta.items() if k not in ("pack", "version")
                ),
                "stale cache",
            )
            check_file(root, a)
            a.update(meta)
        data.pop("checksum")
        return data, False
    m, joints, audit = geometry()
    images, report = maps(m, joints, v, profile, frame, p["skeleton"]["render"])
    report["warnings"] = audit["warnings"] + report["warnings"]
    folder.parent.mkdir(parents=True, exist_ok=True)
    data = dict(
        cache=key,
        projection=report,
        geometry="Review" if report["warnings"] else "Ready",
        maps={},
        audit=audit,
    )
    with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
        for name, img in images.items():
            f = Path(tmp) / (name + ".png")
            img.save(f)
            data["maps"][name] = dict(
                **meta,
                kind=name,
                path=f"assets/{key}/{name}.png",
                sha256=digest(f.read_bytes()),
            )
        write(Path(tmp) / "cache.json", seal(data))
        # Rename files as a group, never overwrite a previously published asset.
        if not folder.exists():
            os.replace(tmp, folder)
    return data, True


def build(source, root, ids=None):
    from factory_model import geometry

    pack = deepcopy(source)
    validate(pack)
    require(pack["poses"], "empty pack")
    requested = set(ids or [])
    require(requested <= unique(pack["poses"]).keys(), "unknown pose")
    total = 0
    for p in pack["poses"]:
        if requested and p["id"] not in requested:
            continue

        # Only compute skinning when at least one requested projection is missing.
        def prepare(p=p):
            if not hasattr(prepare, "mesh"):
                prepare.mesh = geometry(p)
            return prepare.mesh

        for v in p["views"]:
            data, new = project(root, pack, p, v, v["default"], framing(), prepare)
            p["audit"] = data.pop("audit")
            v.update(data)
            total += new
        print(p["id"], total, flush=True)
    if not requested:
        packed = seal(pack)
        verify_data(root, packed)
        atomic(checked(root, "manifest.json"), packed)
    return total


def install(source, library):
    pack = verify(source)
    name = token(pack["id"])
    base = checked(library, name)
    base.mkdir(exist_ok=True, parents=True)
    pointer = checked(base, "active.json")
    state = load(pointer) if pointer.exists() else {}
    revision = str(pack["version"])
    path = checked(base, revision)
    if path.exists():
        require(verify(path)["checksum"] == pack["checksum"], "version conflict")
    else:
        if state:
            old = verify(checked(base, str(int(state["active"]))))
            require(pack["version"] > old["version"], "use rollback")
            previous = unique(old["poses"])
            for p in pack["poses"]:
                prior = previous.get(p["id"])
                if prior:
                    require(
                        p["revision"] >= prior["revision"]
                        and (
                            p["revision"] > prior["revision"]
                            or p["skeleton"] == prior["skeleton"]
                        ),
                        "geometry revision conflict",
                    )
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            stage = Path(tmp)
            for relative in ["manifest.json", *[a["path"] for a in assets(pack)]]:
                dest = checked(stage, relative)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(checked(source, relative), dest)
            require(
                verify(stage)["checksum"] == pack["checksum"], "changed during install"
            )
            os.replace(stage, path)
    if state.get("active") != revision:
        atomic(pointer, dict(active=revision, previous=state.get("active")))
    return path


def rollback(library, name):
    base = checked(library, token(name))
    pointer = checked(base, "active.json")
    state = load(pointer)
    require(state.get("previous"), "no previous version")
    a, b = [str(int(state[k])) for k in ("active", "previous")]
    old = verify(checked(base, b))
    require(old["id"] == name and str(old["version"]) == b, "wrong release")
    atomic(pointer, dict(active=b, previous=a))


def decisions(pack, rows):
    result = deepcopy(pack)
    for row in rows:
        p = unique(result["poses"])[row["id"]]
        require(row["revision"] == p["revision"], "stale decision")
        entry = unique(p["views"])[row["view"]] if "view" in row else p
        entry["status"] = {"accept": "accepted", "reject": "rejected", "fix": "fix"}[
            row["decision"]
        ]
        entry["comment"] = row.get("comment", "")
    validate(result)
    return result
