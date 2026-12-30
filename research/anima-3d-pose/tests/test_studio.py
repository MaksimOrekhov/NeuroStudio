import unittest

from studio import PROFILES, bind, desktop_original, framing, phone_crop, resolve


class Contract(unittest.TestCase):
    def test_legacy(self):
        old = {"frames": [{"poseId": "ND-P38", "unknown": 42}]}
        self.assertEqual(bind(old, "stable", resolve({}, "stable", "free")), old)
        new = bind(old, "stable", {"scene": "stable", "view": "main"})
        new["seed"] = 123
        self.assertEqual(new["poseStudio"]["stable"]["view"], "main")
        self.assertNotIn("poseStudio", old)
        with self.assertRaises(ValueError):
            resolve({}, "s", "manual")

    def test_sizes(self):
        for key, p in PROFILES.items():
            self.assertEqual(p["control"], p["first"])
            for w, h in [p["first"], p["final"]]:
                self.assertEqual(w * p["ratio"][1], h * p["ratio"][0])
            self.assertTrue(all(i % 16 == 0 for i in p["first"]))
            self.assertEqual(desktop_original(p), key == "desktop-native")
        self.assertFalse(
            desktop_original({**PROFILES["desktop"], "origin": "original"})
        )

    def test_safe(self):
        self.assertEqual(phone_crop((1440, 2560)), [129, 0, 1311, 2560])
        self.assertEqual(phone_crop((1440, 2560), 1)[2], 1440)
        for top in [0.2, 0.25, 0.3]:
            self.assertEqual(framing(top=top)["top"], top)
        with self.assertRaises(ValueError):
            framing(side=0.5)


class DraftTransfer(unittest.TestCase):
    def test_transfer(self):
        from studio import confirm_series, open_composition, return_composition

        old = {"frames": [2, 1], "other": 23}
        self.assertEqual(confirm_series(old, ["a", "b"]), old)
        initial = bind(old, "b", dict(scene="b", framing=framing()))
        for caller in "AB":
            edit = open_composition(initial, "b", caller)
            edit["assignment"]["framing"]["zoom"] = 1.2
            edit.update(viewportZoom=2, guides={"clock": True})
            self.assertEqual(return_composition(initial, edit), (caller, initial))
            origin, draft = return_composition(initial, edit, True)
            self.assertEqual(origin, caller)
            self.assertEqual(initial["poseStudio"]["b"]["framing"]["zoom"], 1)
            saved = confirm_series(draft, ["b", "a"])
            self.assertEqual(
                saved["poseStudio"]["b"], dict(scene="b", framing=framing(zoom=1.2))
            )
            with self.assertRaises(ValueError):
                return_composition(draft, edit, True)
            with self.assertRaises(ValueError):
                confirm_series(draft, ["a"])
