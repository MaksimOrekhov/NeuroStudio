"""Optional offline producer. Render one process per batch and verify cached prints."""

import argparse
import os
import subprocess
import tempfile
import time
from pathlib import Path
from PIL import Image
import numpy as np
from factory_pack import atomic, renderer_id
from factory_model import geometry
from mannequin import camera, shell
from revisions import revised
from studio import PROFILES, load, write, digest, fingerprint, framing, require

HERE = Path(__file__).parent


def props(p, m, floor):
    support = p["skeleton"]["support"]
    if "seatFront" in support:
        return [
            [
                "Bench",
                [-2.65, floor, -1.62],
                [4.18, support["y"] + 0.012, support["seatFront"]],
            ]
        ]
    if "wallZ" in support:
        z = float(m[:, 2].min()) + 0.024
        return [["Wall", [-2.18, floor, z - 0.82], [2.65, 26, z]]]
    return []


def specs(mode, material, light, source=None):
    styles = load(HERE / "studio_styles.json")
    from pilot12 import extended

    if source is not None:
        require(mode == "layers", "external catalog requires layers")
    elif mode == "layers":
        from art_review import collection

        source = collection()
    else:
        source = extended() if mode == "pilot12" else revised()
    for i, p in enumerate(source["poses"], 1):
        for v in p["views"]:
            name = f"{i:02}-{v['id']}"
            if mode == "matrix" and i in (2, 5, 8) and v["id"] == "main":
                for mat in styles["materials"]:
                    for lamp in styles["lights"]:
                        yield name + "-" + mat + "-" + lamp, p, v, mat, lamp, v[
                            "default"
                        ], framing()
            if mode in ("library", "pilot12", "layers"):
                yield name, p, v, material, light, v["default"], framing()
            if mode == "examples" and i == 5 and v["id"] == "main":
                yield "mobile", p, v, material, light, "mobile-native", framing(
                    top=0.25
                )
                yield "desktop", p, v, material, light, "desktop-native", framing(
                    x=0.22
                )
                yield "05-A", revised("5a")["poses"][4], v, material, light, v[
                    "default"
                ], framing()


def mask(path, size, dest):
    with np.load(path) as data:
        xyz = data["vertices"]
        raw = (
            np.c_[xyz, np.ones_like(xyz)].astype("f").tobytes()
            + data["triangles"].tobytes()
        )
    w, h = size
    result = subprocess.check_output(
        ["node", str(HERE / "raster.cjs"), str(len(xyz)), str(w), str(h), "matte"],
        input=raw,
    )
    depth = np.frombuffer(result, "f", offset=3 * w * h).reshape(h, w)
    Image.fromarray(depth > -1e5).save(dest)


def valid(folder, files, key):
    entry = folder / (files[0] + ".json")
    if not entry.is_file():
        return False
    data = load(entry)
    return data["key"] == key and all(
        (folder / f).is_file()
        and digest((folder / f).read_bytes()) == data["sha256"].get(f)
        for f in files
    )


def batch(args, tmp):
    root = args.out.resolve()
    root.mkdir(exist_ok=True, parents=True)
    jobs = []
    pending = []
    meshes = {}
    build_id = subprocess.check_output(
        [args.blender, "--version"], text=True
    ).splitlines()[:4]
    code = [
        digest((HERE / name).read_bytes().replace(b"\r\n", b"\n"))
        for name in (
            "premium.py",
            "blender_preview.py",
            "mannequin.py",
            "studio_styles.json",
            "studio_lighting.py",
        )
    ]
    for name, p, v, mat, light, profile, frame in specs(
        args.mode, args.material, args.light, getattr(args, "source", None)
    ):
        if args.only and name not in args.only:
            continue
        size = PROFILES[profile]["control"]
        output = name + ".png"
        files = [output]
        if args.mode in ("library", "pilot12", "layers"):
            files.append(name + "-mask.png")
        key = fingerprint(
            [
                args.mode == "layers",
                code,
                renderer_id(),
                build_id,
                p,
                v,
                size,
                frame,
                mat,
                light,
                args.engine,
                args.samples,
            ]
        )
        if valid(root, files, key):
            continue
        ident = fingerprint(p["skeleton"])
        if ident not in meshes:
            meshes[ident] = geometry(p)[0]
        m = meshes[ident]
        collar = mat != "porcelain"
        path = tmp / (ident + str(collar) + ".json")
        if not path.exists():
            write(path, shell(m, collar))
        floor = float(m[:, 1].min()) + 0.012
        blocks = props(p, m, floor)
        if args.mode == "layers" and blocks and blocks[0][0] == "Wall":
            blocks[0][2][1] = float(m[:, 1].max()) + 0.18
        jobs.append(
            dict(
                layer=args.mode == "layers",
                camera=camera(m, v, size, frame),
                floor=floor,
                props=blocks,
                light=light,
                material=mat,
                engine=args.engine,
                samples=args.samples,
                mesh=str(path),
                output=str(tmp / output),
                projection=str(tmp / (name + ".npz")) if len(files) > 1 else None,
            )
        )
        pending.append((key, files, fingerprint([p["skeleton"], v["angles"], v["scale"]])))
    print("New renders", len(jobs), flush=True)
    if not jobs:
        return
    plan = tmp / "batch.json"
    write(plan, jobs)
    start = time.time()
    print("LAUNCH", start, flush=True)
    subprocess.run(
        [
            args.blender,
            "-b",
            "--factory-startup",
            "--python-exit-code",
            "1",
            "-P",
            str(HERE / "blender_preview.py"),
            "--",
            str(plan),
        ],
        check=True,
        env={**os.environ, "BLENDER_USER_RESOURCES": str(tmp / "profile")},
    )
    print("BLENDER_SECONDS", time.time() - start, flush=True)
    for job, (key, files, binding) in zip(jobs, pending):
        with Image.open(job["output"]) as im:
            require(list(im.size) == job["camera"]["size"], "dimensions")
            im.verify()
        if job["projection"]:
            mask(job["projection"], job["camera"]["size"], tmp / files[1])
        for file in files:
            os.replace(tmp / file, root / file)
        atomic(
            root / (files[0] + ".json"),
            dict(
                key=key,
                binding=binding,
                sha256={f: digest((root / f).read_bytes()) for f in files},
            ),
        )


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("out", type=Path)
    cli.add_argument("mode", choices=["matrix", "library", "examples", "pilot12", "layers"])
    cli.add_argument("--blender", default=os.getenv("BLENDER", "blender"))
    cli.add_argument(
        "--material", choices=["pearl", "porcelain", "suit"], default="pearl"
    )
    cli.add_argument("--light", choices=["soft", "cinema"], default="soft")
    cli.add_argument("--engine", choices=["optix", "eevee", "cpu"], default="optix")
    cli.add_argument("--samples", type=int, default=48)
    cli.add_argument("--only", nargs="+")
    args = cli.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=args.out.resolve()) as folder:
        batch(args, Path(folder))
