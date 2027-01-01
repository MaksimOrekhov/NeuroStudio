import os
import unittest
from pathlib import Path

from expansion import expand
from factory_model import geometry
from factory_pack import verify
from natural_hands import replacements
from preview_pack import consume
from studio import load


class NaturalHands(unittest.TestCase):
    def test_isolated_replacement_recipes(self):
        old = expand()
        poses = replacements()["poses"]
        self.assertEqual(len(poses), 6)
        self.assertTrue({p["id"] for p in old["poses"]}.isdisjoint(p["id"] for p in poses))
        for p in poses:
            self.assertEqual(p["revision"], 2 if p["id"] == "relaxed-floor-seat" else 1)
            self.assertFalse(p["trials"])
            self.assertEqual(p["status"], "experimental")
            self.assertEqual(len({tuple(v["angles"]) for v in p["views"]}), 3)
            self.assertTrue(all(v["status"] == "experimental" for v in p["views"]))
        self.assertEqual(old, expand())

    @unittest.skipUnless(os.getenv("MAKEHUMAN_DATA"), "local MakeHuman rig")
    def test_resting_hands_and_support(self):
        poses = {p["id"]: p for p in replacements()["poses"]}
        _, joints, audit = geometry(poses["lounge-elegance"])
        self.assertLess(abs(audit["gaps"]["arm.L"]), 0.02)
        self.assertLess(abs(audit["gaps"]["hand.L"]), 0.02)
        self.assertLess(joints["wrist.L"][0], joints["lowerarm01.L"][0])
        _, joints, audit = geometry(poses["quiet-confidence"])
        self.assertIn("wallReaction", audit)
        self.assertLess(abs(audit["gaps"]["wall"]), 0.1)
        for side in (".L", ".R"):
            self.assertLess(joints["wrist" + side][1], joints["lowerarm01" + side][1])
            self.assertLess(joints["lowerarm01" + side][1], joints["upperarm01" + side][1])
        _, _, audit = geometry(poses["graceful-seat"])
        self.assertNotIn("seat hand gap", audit["warnings"])
        _, _, audit = geometry(poses["relaxed-floor-seat"])
        self.assertGreater(audit["bend"]["elbow.L"], 10)
        self.assertLess(abs(audit["gaps"]["hand.L"]), 0.02)

    @unittest.skipUnless(os.getenv("POSE_R41"), "local R4.1 release")
    def test_release(self):
        root = Path(os.environ["POSE_R41"])
        poses = verify(root / "pack")["poses"]
        records = consume(root / "pack", root / "webp")["views"]
        web = load(root / "poses/catalog.json")["poses"]
        self.assertEqual(len(records), 18)
        self.assertTrue(all(r["iou"] > 0.95 for r in records))
        for p, recipe, item in zip(poses, replacements()["poses"], web, strict=True):
            self.assertEqual(p["skeleton"], recipe["skeleton"])
            self.assertEqual(p["audit"]["intersections"], 0)
            self.assertEqual(p["views"][0]["geometry"], "Ready")
            self.assertEqual(item["hands"], p["hands"])
            for view, expected in zip(item["views"], p["views"], strict=True):
                self.assertEqual(view["angles"], expected["angles"])
                for key in ("rgb", "outline"):
                    self.assertEqual(Path(view["files"][key]).stem, expected["maps"][key]["sha256"])
