import json
import unittest
from factory_model import pilot
from studio import (
    MODEL,
    auto_available,
    bind,
    open_composition,
    resolve,
    restore_assignment,
    return_composition,
)


class Transactions(unittest.TestCase):
    def setUp(self):
        self.pack = pilot()
        p = self.pack["poses"][0]
        for view in p["views"]:
            view["geometry"] = "Ready"
        self.choice = dict(
            scene="s",
            pack=self.pack["id"],
            version=1,
            pose=p["id"],
            revision=1,
            view="main",
            profile="portrait",
            method="rgb",
            model=MODEL,
        )
        self.manual = resolve(self.pack, "s", "manual", self.choice)
        self.plan = bind(
            {"poseStudio": {"other": {"scene": "other"}}}, "s", self.manual
        )

    def test_modes(self):
        plan = self.plan
        for mode in (
            "free",
            "free",
            "manual",
            "auto",
            "manual",
            "manual",
            "auto",
            "free",
        ):
            stale = dict(self.choice, view="alt-b")
            a = resolve(self.pack, "s", mode, stale, self.choice)
            plan = bind(plan, "s", a)
            if mode == "free":
                self.assertNotIn("s", plan["poseStudio"])
            else:
                self.assertEqual(a["view"], "main" if mode == "auto" else "alt-b")
                self.assertEqual(a["reason"], mode)
            self.assertEqual(plan["poseStudio"]["other"], {"scene": "other"})
        self.assertIsNone(resolve({}, "s", "free", {"invalid": True}))

    def test_apply_and_restore(self):
        for caller in "AB":
            tx = open_composition(self.plan, "s", caller)
            tx["assignment"].update(
                view="alt-a", profile="landscape", framing={"zoom": 1.1}
            )
            self.assertEqual(return_composition(self.plan, tx), (caller, self.plan))
            _, plan = return_composition(self.plan, tx, True, pack=self.pack)
            a = plan["poseStudio"]["s"]
            self.assertEqual(
                (a["view"], a["profile"], a["angles"], a["framing"]["zoom"]),
                ("alt-a", "landscape", [-26, 4], 1.1),
            )
            self.assertEqual(
                restore_assignment(self.pack, "s", json.loads(json.dumps(a))), a
            )
            self.assertEqual(
                plan["poseStudio"]["other"], self.plan["poseStudio"]["other"]
            )
            rebound = bind(bind(self.plan, "s", None), "s", self.manual)
            for stale in (plan, rebound):
                with self.assertRaises(ValueError):
                    return_composition(stale, tx, True, pack=self.pack)

    def test_invalid_edits(self):
        for change in (
            dict(scene="other"),
            dict(view="bad"),
            dict(profile="desktop"),
            dict(framing={"x": True}),
            dict(angles=[1, 2]),
            dict(reason="auto"),
        ):
            tx = open_composition(self.plan, "s", "A")
            tx["assignment"].update(change)
            with self.assertRaises(ValueError):
                return_composition(self.plan, tx, True, pack=self.pack)

    def test_incompatible_view_and_profile(self):
        target = self.pack["poses"][0]["views"][1]
        target["formats"].remove("portrait")
        target["excluded"]["portrait"] = "landscape only"
        target["default"] = "landscape"
        tx = open_composition(self.plan, "s", "A")
        tx["assignment"]["view"] = target["id"]
        with self.assertRaisesRegex(ValueError, "landscape only"):
            return_composition(self.plan, tx, True, pack=self.pack)
        tx["assignment"]["profile"] = "landscape"
        _, result = return_composition(self.plan, tx, True, pack=self.pack)
        self.assertEqual(result["poseStudio"]["s"]["profile"], "landscape")
        with self.assertRaises(ValueError):
            restore_assignment(self.pack, "s", dict(self.manual, revision=99))

    def test_ready_is_not_approval(self):
        self.assertTrue(auto_available(self.pack, "s", self.choice))
        self.assertFalse(
            auto_available(self.pack, "s", dict(self.choice, view="alt-a"))
        )
        self.pack["poses"][0]["views"][0]["geometry"] = "Review"
        self.assertFalse(auto_available(self.pack, "s", self.choice))
