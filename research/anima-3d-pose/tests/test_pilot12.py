import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from factory_pack import verify, install, rollback
from pilot12 import extended
from preview_pack import consume
from studio import METHODS, validate


class Pilot12(unittest.TestCase):
    def test_catalog(self):
        pack = extended()
        validate(pack)
        self.assertEqual(len(pack["poses"]), 12)
        for p in pack["poses"][8:]:
            self.assertEqual(len(p["views"]), 3)
            self.assertEqual(p["source"], "NeuroStudio")
            self.assertFalse(p["trials"])
            self.assertEqual(p["status"], "experimental")

    @unittest.skipUnless(
        os.getenv("POSE_12") and os.getenv("POSE_R1_PACK"), "requires local builds"
    )
    def test_update(self):
        previous = Path(os.environ["POSE_R1_PACK"])
        root = Path(os.environ["POSE_12"])
        old = verify(previous)
        new = verify(root / "pack")
        self.assertEqual(len(consume(root / "pack", root / "webp")["views"]), 36)
        for i, p in enumerate(new["poses"]):
            self.assertEqual(p["audit"]["intersections"], 0)
            if i >= 8:
                continue
            prior = old["poses"][i]
            for k in ("id", "revision", "skeleton", "trials"):
                self.assertEqual(prior[k], p[k])
            for a, b in zip(prior["views"], p["views"], strict=True):
                for k in METHODS:
                    self.assertEqual(a["maps"][k]["sha256"], b["maps"][k]["sha256"])
        with TemporaryDirectory() as temp:
            dest = Path(temp)
            install(previous, dest)
            user = dest / "favorites.json"
            user.write_text('["standing-raised"]')
            self.assertEqual(verify(install(root / "pack", dest))["version"], 3)
            rollback(dest, new["id"])
            self.assertEqual(user.read_text(), '["standing-raised"]')
            self.assertEqual(
                verify(install(root / "pack", dest / "fresh"))["version"], 3
            )
