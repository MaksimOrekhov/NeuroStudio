import os
import unittest
from pathlib import Path
import tempfile
import numpy as np
from premium import specs, valid
from mannequin import camera
from factory_model import pilot
from factory_pack import verify
from studio import digest, framing, write
from revisions import revised


class Premium(unittest.TestCase):
    def test_scoped_revisions(self):
        for i, (before, after) in enumerate(
            zip(pilot()["poses"], revised()["poses"]), 1
        ):
            if i not in (2, 5, 7):
                self.assertEqual(before, after)
            else:
                self.assertEqual(after["revision"], 2)
                self.assertEqual(after["trials"], [])
                self.assertTrue(
                    all(v["status"] == "experimental" for v in after["views"])
                )
        self.assertNotEqual(revised("5a")["poses"][4], revised()["poses"][4])

    def test_matrix(self):
        names = [row[0] for row in specs("matrix", "pearl", "soft")]
        self.assertEqual(len(set(names)), 18)
        self.assertEqual(len(list(specs("library", "pearl", "soft"))), 24)

    def test_camera(self):
        view = dict(angles=[0, 0], scale=0.9)
        mesh = np.array([[-1, -5, 0], [1, 5, 0]])
        c = camera(mesh, view, [720, 1280], framing(top=0.25))
        self.assertAlmostEqual(0.5 - (5 - c["target"][1]) / c["span"], 0.25)
        for angles in ([22, 12], [-151, 15]):
            c = camera(mesh, dict(view, angles=angles), [720, 1280], framing())
            rot = np.array(c["rotation"])
            np.testing.assert_allclose(rot @ rot.T, np.eye(3), atol=1e-10)

    def test_cache_integrity(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            file = root / "x.png"
            file.write_bytes(b"ok")
            write(root / "x.png.json", dict(key="a", sha256={"x.png": digest(b"ok")}))
            self.assertTrue(valid(root, [file.name], "a"))
            self.assertFalse(valid(root, [file.name], "b"))
            file.write_bytes(b"damage")
            self.assertFalse(valid(root, [file.name], "a"))

    @unittest.skipUnless(
        os.getenv("POSE_R1_PACK") and os.getenv("POSE_TEST_PACK"),
        "requires local builds",
    )
    def test_map_retention(self):
        old, new = [
            verify(Path(os.environ[k])) for k in ("POSE_TEST_PACK", "POSE_R1_PACK")
        ]
        for i, (p, q) in enumerate(zip(old["poses"], new["poses"], strict=True), 1):
            for a, b in zip(p["views"], q["views"], strict=True):
                for kind in ("rgb", "outline"):
                    self.assertEqual(
                        a["maps"][kind]["sha256"] != b["maps"][kind]["sha256"],
                        i in (2, 5, 7),
                    )
