"""CPU-only control renderer."""

import argparse
import json
from pathlib import Path

import numpy as np
from rendering import export
from validation import anatomy, compare


def main():
    from pose import fit_mesh, solve, support_margin
    from rig import names

    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    parser.add_argument("--pose", type=Path)
    parser.add_argument("--view", type=float, nargs=2)
    parser.add_argument("--golden", type=Path)
    opts = parser.parse_args()
    results = {}
    for path in (
        [opts.pose]
        if opts.pose
        else sorted(Path(__file__).with_name("poses").glob("*.json"))
    ):
        cfg = json.loads(path.read_text("utf8"))
        if opts.view:
            cfg["camera"]["azimuth"], cfg["camera"]["elevation"] = opts.view
        out = opts.out / path.stem
        out.mkdir(parents=True, exist_ok=True)
        p = solve(cfg)
        m = fit_mesh(p, cfg)
        if not np.isfinite(m).all():
            raise ValueError("invalid mesh")
        export(m, cfg, out)
        audit = {
            "bend": anatomy(p),
            "support_margin": support_margin(m, cfg)
            if cfg["support"]["mode"] != "free"
            else None,
        }
        (out / "joints.json").write_text(
            json.dumps({k: p.at(k).tolist() for k in names}, indent=2)
        )
        if opts.golden:
            for label in ["A", "B", "overlay", "angles"]:
                suffix = (
                    label
                    if label != "angles"
                    else ("mesh" if path.stem == "1" else "-angles")
                )
                audit[label] = compare(
                    out / (label + ".png"),
                    opts.golden / (path.stem + suffix + ".png"),
                    out / (label + "-diff.png"),
                )
        results[path.stem] = audit
        print(path.stem, audit, flush=True)
    (opts.out / "checks.json").write_text(json.dumps(results, indent=2))
    if any(
        check.get(label, {}).get("pixels")
        for check in results.values()
        for label in ("A", "B", "overlay", "angles")
    ):
        raise SystemExit("pixel mismatch")


if __name__ == "__main__":
    main()
