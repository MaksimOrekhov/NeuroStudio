"""Optional local regression with a built pack and NS-033 golden PNGs."""

import os
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops

from factory_model import geometry
from factory_pack import verify
from factory_render import project
from studio import framing


@unittest.skipUnless(
    os.getenv("POSE_TEST_PACK")
    and os.getenv("MAKEHUMAN_DATA")
    and os.getenv("POSE_GOLDEN"),
    "external pilot assets not configured",
)
class Pilot(unittest.TestCase):
    def test_originals_and_repeatability(self):
        root = Path(os.environ["POSE_TEST_PACK"])
        golden = Path(os.environ["POSE_GOLDEN"])
        pack = verify(root)
        self.assertEqual(len(pack["poses"]), 8)
        for n, p in enumerate(pack["poses"], 1):
            view = p["views"][0]
            for kind, tag in [("rgb", "A"), ("outline", "B")]:
                with Image.open(root / view["maps"][kind]["path"]) as actual:
                    if n <= 4:
                        with Image.open(golden / f"{n}{tag}.png") as expected:
                            self.assertIsNone(
                                ImageChops.difference(actual, expected).getbbox()
                            )
            if n > 4:
                from factory_render import maps

                m, j, a = geometry(p)
                self.assertEqual(a["intersections"], 0)
                self.assertTrue(
                    np.allclose(a["feature"]["points"], p["audit"]["feature"]["points"])
                )
                images, _ = maps(
                    m, j, view, view["default"], framing(), p["skeleton"]["render"]
                )
                for k, img in images.items():
                    with Image.open(root / view["maps"][k]["path"]) as actual:
                        self.assertIsNone(ImageChops.difference(actual, img).getbbox())
                buffers = [
                    project(m, {}, view, (320, 240), framing(), matte)[1]
                    for matte in (False, True)
                ]
                np.testing.assert_array_equal(*buffers)

    def test_invalid_support(self):
        pack = verify(Path(os.environ["POSE_TEST_PACK"]))
        p = pack["poses"][4]
        p["skeleton"]["support"]["y"] = 9
        with self.assertRaisesRegex(ValueError, "ground missed"):
            geometry(p)
