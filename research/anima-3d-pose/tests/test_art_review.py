import os
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image

from art_review import collection
from factory_pack import verify, install, rollback
from pilot12 import extended
from preview_pack import consume, feather_shadow
from studio import METHODS, validate


class ArtReview(unittest.TestCase):
    def test_revision_and_decisions(self):
        old = extended()
        for pack in (collection(), collection(("B", "B", "A"))):
            validate(pack)
            self.assertEqual(old["poses"][:9], pack["poses"][:9])
            for a, b in zip(old["poses"][9:], pack["poses"][9:], strict=True):
                self.assertEqual(a["id"], b["id"])
                self.assertEqual(a["revision"] + 1, b["revision"])
                self.assertNotEqual(a["skeleton"], b["skeleton"])
                self.assertEqual(b["status"], "experimental")
                self.assertFalse(b["trials"])
                self.assertTrue(all(v["status"] == "experimental" for v in b["views"]))

    def test_shadow(self):
        rgba = np.zeros((128, 128, 4), dtype=np.uint8)
        rgba[:, :, 3] = 90
        rgba[0, 0] = [62, 63, 64, 255]
        layer = np.asarray(feather_shadow(Image.fromarray(rgba)))
        self.assertEqual(layer[0, 25, 3], 0)
        np.testing.assert_array_equal(layer[0, 0], rgba[0, 0])
        self.assertEqual(layer[64, 64, 3], 90)

    @unittest.skipUnless(os.getenv("POSE_12") and os.getenv("POSE_ART"), "local v3 and v4")
    def test_release(self):
        previous = Path(os.environ["POSE_12"]) / "pack"
        root = Path(os.environ["POSE_ART"])
        old = verify(previous)
        pack = verify(root / "pack")
        media = consume(root / "pack", root / "webp")
        self.assertEqual(len(media["views"]), 36)
        for v in media["views"]:
            with Image.open(root / "webp" / v["files"]["full"]["path"]) as im:
                self.assertEqual(im.mode, "RGBA")
                self.assertEqual(im.getchannel("A").getextrema(), (0, 255))
        for i, (a, b) in enumerate(zip(old["poses"], pack["poses"], strict=True)):
            self.assertEqual(a["id"], b["id"])
            self.assertEqual(a["revision"] + int(i >= 9), b["revision"])
            self.assertEqual(b["audit"]["intersections"], 0)
            for x, y in zip(a["views"], b["views"], strict=True):
                self.assertEqual(x["mirror"], y["mirror"])
                for key in METHODS:
                    self.assertEqual(x["maps"][key]["sha256"] == y["maps"][key]["sha256"], i < 9)
        with tempfile.TemporaryDirectory() as temp:
            dest = Path(temp)
            install(previous, dest)
            stars = dest / "favorites.json"
            stars.write_text('["dreaming"]')
            self.assertEqual(verify(install(root / "pack", dest))["version"], 4)
            rollback(dest, pack["id"])
            self.assertEqual(stars.read_text(), '["dreaming"]')
            self.assertEqual(verify(install(root / "pack", dest / "clean"))["version"], 4)
