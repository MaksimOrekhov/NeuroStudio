import json
import unittest
from pathlib import Path

import numpy as np
from blind import board
from PIL import Image
from rendering import controls
from validation import bend
from workflows.pair import pair, verify


class TestPose(unittest.TestCase):
    def test_contour(self):
        z = np.full((48, 48), -1e6)
        z[4:-4, 4:24] = 50
        z[4:-4, 24:-4] = 0
        rgb = np.zeros((48, 48, 3), dtype="uint8")
        rgb[z >= 0] = [120, 78, 205]
        a, b, o = controls(
            Image.fromarray(rgb),
            z,
            (48, 48),
            {"ss": 1, "width": 4, "outline": [181, 255, 0], "depth_jump": 34},
        )
        for x in [4, 7, 23, 25]:
            self.assertEqual(b.getpixel((x, 20)), (181, 255, 0))
        for x in [0, 8, 26]:
            self.assertEqual(a.getpixel((x, 20)), b.getpixel((x, 20)))
        self.assertEqual(o.getpixel((4, 20)), (255, 50, 80))

    def test_bend(self):
        self.assertAlmostEqual(bend(*np.array([[0, 0, 0], [1, 0, 0], [1, 1, 0]])), 90)

    def test_boards(self):
        with self.assertRaises(ValueError):
            board([("x", Image.new("RGB", (3, 5)), Image.new("RGB", (5, 3)))])

    def test_pairs(self):
        ids = set()
        for n in range(1, 5):
            cfg = json.loads(
                (Path(__file__).parents[1] / f"poses/{n}.json").read_text()
            )
            ids.add(cfg["id"])
            for part in ("legs", "arms"):
                self.assertEqual(set(cfg[part]), {"L", "R"})
            graphs = pair(n, "synthetic")
            a, b = graphs.values()
            size = a["90:74"]["inputs"]
            self.assertEqual(cfg["camera"]["size"], [size["width"], size["height"]])
            with self.assertRaises(ValueError):
                verify(a, b)
            for key, item in [("apply", "lllite_name"), ("map", "image")]:
                a[key]["inputs"][item] = b[key]["inputs"][item]
            verify(a, b)
        self.assertEqual(len(ids), 4)
