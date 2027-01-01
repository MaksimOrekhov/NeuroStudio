"""Consensus regression tests run with the Python standard library alone."""
from pathlib import Path
import runpy
import unittest

group = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/quality_faces.py"))["group_hits"]


class FaceConsensus(unittest.TestCase):
    def test_dark_background_portrait_requires_independent_evidence(self):
        blue = (.67, ("channel", 0, -20), .34, -.02, .53, .41)
        green = (.73, ("channel", 1, -20), .35, -.03, .51, .40)
        self.assertEqual(group([blue, blue]), [])
        self.assertEqual(group([blue, green])[0]["votes"], 2)

    def test_touching_weak_detection_is_not_a_confirmed_duplicate(self):
        main = [(.90, ("scale", s), .55, .25, .16, .11) for s in (320, 480, 640, 960)]
        secondary = [(.85, ("scale", s), .69, .32, .14, .10) for s in (480, 640, 960)]
        self.assertTrue(group(main + secondary)[1]["uncertain"])
        self.assertNotIn("uncertain", group(main + [(c, s, .1, y, w, h) for c,s,x,y,w,h in secondary])[1])

    def test_large_background_face_and_small_face_remain_separate(self):
        boxes = [(.92, ("scale", s), x, y, w, h)
                 for x,y,w,h in [(.14,.01,.70,.45),(.46,.25,.14,.10)]
                 for s in (480, 640)]
        self.assertEqual(len(group(boxes)), 2)


if __name__ == "__main__":
    unittest.main()
