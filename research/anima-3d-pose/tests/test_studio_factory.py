import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

from factory_model import distance, pilot
from factory_pack import (
    atomic,
    build,
    checked,
    decisions,
    install,
    rollback,
    seal,
    verify,
)
from factory_render import inspect_projection
from rendering import fit_frame
from studio import MODEL, framing, load, resolve, snapshot, validate


def synthetic(*args):
    size = (768, 1152)
    return {
        k: Image.new("RGB", size, color)
        for k, color in zip(("rgb", "outline", "preview"), ("blue", "green", "gray"))
    }, dict(warnings=[])


class Factory(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "pack"
        self.lib = self.root.parent / "lib"
        self.source = pilot()
        self.source["poses"] = self.source["poses"][:1]
        self.p = self.source["poses"][0]
        self.p["views"] = self.p["views"][:1]
        self.v = self.p["views"][0]
        self.choice = dict(
            scene="stable",
            pose=self.p["id"],
            revision=1,
            view="main",
            pack=self.source["id"],
            version=1,
            profile="portrait",
            method="outline",
            model=MODEL,
        )

    def make(self):
        with (
            patch(
                "factory_model.geometry", return_value=(None, None, dict(warnings=[]))
            ),
            patch("factory_render.maps", side_effect=synthetic),
        ):
            return build(self.source, self.root)

    def test_invalid(self):
        for obj, key, value in [
            (self.source, "schema", 99),
            (self.p, "id", "../escape"),
            (self.p, "revision", 0),
            (self.p, "rig", "future"),
            (self.p, "recommended", "lost"),
            (self.v, "default", "square"),
            (self.v, "angles", [1]),
            (self.v, "scale", 0),
            (self.p["skeleton"]["support"], "contacts", ""),
            (self.p["skeleton"]["render"], "ss", 40),
        ]:
            before = obj[key]
            obj[key] = value
            with self.assertRaises(ValueError):
                validate(self.source)
            obj[key] = before
        self.source["poses"].append(self.p)
        with self.assertRaises(ValueError):
            validate(self.source)

    def test_binding_and_manual(self):
        self.make()
        pack = verify(self.root)
        v = pack["poses"][0]["views"][0]
        assignment = resolve(
            pack, "stable", "mixed", self.choice, dict(self.choice, view="absent")
        )
        self.assertEqual(assignment["reason"], "manual")
        snapshot(assignment, v["maps"]["outline"])
        for item in [v["maps"]["preview"], dict(v["maps"]["outline"], view="other")]:
            with self.assertRaises(ValueError):
                snapshot(assignment, item)
        for change in [
            dict(view="missing"),
            dict(model="duskrose"),
            dict(scene="stale"),
            dict(profile="desktop"),
            dict(version=0),
        ]:
            with self.assertRaises(ValueError):
                resolve(pack, "stable", "manual", {**self.choice, **change})
        v["mirror"] = False
        with self.assertRaises(ValueError):
            resolve(
                pack, "stable", "manual", dict(self.choice, framing={"mirror": True})
            )
        for state in ["experimental", "draft", "disabled", "rejected"]:
            v["status"] = state
            with self.assertRaises(ValueError):
                resolve(pack, "stable", "auto", automatic=self.choice)

    def test_bad_assets(self):
        self.make()
        pack = verify(self.root)
        item = pack["poses"][0]["views"][0]["maps"]["rgb"]
        for key, val in [("size", [13, 17]), ("path", "../x.png"), ("view", "absent")]:
            old = item[key]
            item[key] = val
            atomic(self.root / "manifest.json", seal(pack))
            with self.assertRaises(ValueError):
                verify(self.root)
            item[key] = old
        atomic(self.root / "manifest.json", pack)
        path = self.root / item["path"]
        path.write_bytes(b"bad")
        with self.assertRaises(ValueError):
            verify(self.root)
        path.unlink()
        with self.assertRaises(FileNotFoundError):
            verify(self.root)
        for bad in ("../outside", "/root", "a\\b", "C:/x", "a//b"):
            with self.assertRaises(ValueError):
                checked(self.root, bad)

    def test_update(self):
        self.assertEqual(self.make(), 1)
        self.assertEqual(self.make(), 0)
        first = install(self.root, self.lib)
        self.assertEqual(first, install(self.root, self.lib))
        user = self.lib / "favorites.json"
        atomic(user, {"favorite": self.p["id"]})
        pointer = first.parent / "active.json"
        self.source["version"] = 2
        self.p["skeleton"]["spine"][0] += 1
        self.assertEqual(self.make(), 1)
        with self.assertRaises(ValueError):
            install(self.root, self.lib)
        self.p["revision"] = 2
        self.make()
        second = install(self.root, self.lib)
        self.assertEqual(load(pointer)["active"], "2")
        self.assertEqual(verify(second)["version"], 2)
        atomic(self.root / "manifest.json", dict(verify(self.root), producer="corrupt"))
        with self.assertRaises(ValueError):
            install(self.root, self.lib)
        self.assertEqual(load(pointer)["active"], "2")
        rollback(self.lib, self.source["id"])
        self.assertEqual(load(pointer)["active"], "1")
        self.assertEqual(load(user)["favorite"], self.p["id"])

    def test_review(self):
        row = dict(id=self.p["id"], revision=1, view="main", decision="fix")
        result = decisions(self.source, [row])
        self.assertEqual(result["poses"][0]["views"][0]["status"], "fix")
        self.assertNotEqual(self.v["status"], "fix")
        with self.assertRaises(ValueError):
            decisions(self.source, [dict(row, revision=99)])

    def test_mirror(self):
        a = dict(
            points=np.arange(42).reshape(14, 3).tolist(), angles=[1, 2, 3, 4], roll=0
        )
        b = deepcopy(a)
        b["points"] = (
            np.array(a["points"])[list(range(6, 12)) + list(range(6)) + [12, 13]]
            * [-1, 1, 1]
        ).tolist()
        b["angles"] = [3, 4, 1, 2]
        self.assertEqual(distance(a, b, True), 0)
        self.assertGreater(distance(a, b), 0)

    def test_projection(self):
        for top in [0.2, 0.25, 0.3]:
            sc, offset = fit_frame([2, 10, 1], 720, 1280, 0.9, framing(top=top))
            self.assertAlmostEqual(offset[1] - sc * 5, top * 1280)
        sc, origin = fit_frame([2, 10, 1], 2560, 1440, 0.9, framing(x=0.25))
        self.assertEqual(origin[0], 1920)
        z = np.full((160, 90), -1e6)
        z[1:, 1:50] = 0
        points = {
            k: [1, 15, 0]
            for k in [
                "head",
                "wrist.L",
                "wrist.R",
                "foot.L",
                "foot.R",
                "finger3-2.L",
                "finger3-2.R",
            ]
        }
        report = inspect_projection(z, points, framing(mirror=True))
        self.assertEqual(len(report["warnings"]), 3)
        self.assertGreater(report["landmarks"]["head"][0], 0.9)
