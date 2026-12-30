import unittest

from workflows.pair import pair, verify
from workflows.premium import SOURCES, build


class TestPremium(unittest.TestCase):
    def test_protocol(self):
        for label in SOURCES:
            src = pair(int(label[0]), "exact\ntext ")[label[1]]
            g = build(label, src)
            self.assertEqual(len(g), 12)
            for k in ["71", "72", "73", "75", "77", "78"]:
                self.assertEqual(src["90:" + k], g["90:" + k])
            ks = g["90:76"]["inputs"]
            self.assertEqual(ks["model"], ["90:78", 0])
            self.assertEqual(ks["latent_image"], ["encode", 0])
            self.assertEqual(ks["seed"], src["90:76"]["inputs"]["seed"])
            self.assertEqual(
                [
                    ks[k]
                    for k in ("sampler_name", "scheduler", "steps", "cfg", "denoise")
                ],
                ["er_sde", "simple", 18, 4, 0.22],
            )
            self.assertEqual(
                g["encode"]["inputs"], {"pixels": ["double", 0], "vae": ["90:72", 0]}
            )
            self.assertEqual(g["control"]["inputs"]["images"], ["double", 0])
            self.assertEqual(g["premium"]["inputs"]["images"], ["90:73", 0])
            self.assertEqual(g["90:73"]["inputs"]["samples"], ["90:76", 0])
            self.assertEqual(g["double"]["inputs"]["image"], ["source", 0])
            self.assertEqual(g["double"]["inputs"]["upscale_method"], "lanczos")
            self.assertEqual(
                [g["double"]["inputs"][k] for k in ["width", "height"]],
                [2304, 1536] if label == "4A" else [1536, 2304],
            )
            self.assertEqual(
                sum(v["class_type"] == "ImageScale" for v in g.values()), 1
            )
            self.assertFalse(
                any(
                    v["class_type"]
                    in (
                        "EmptyLatentImage",
                        "LoraLoaderModelOnly",
                        "AnimaLLLiteApply_sdscripts",
                    )
                    for v in g.values()
                )
            )
            ks["latent_image"] = ["source", 0]
            with self.assertRaises(ValueError):
                verify(build(label, src), g)

    def test_source_drift(self):
        src = pair(1, "sample")["B"]
        src["90:89"]["inputs"]["value"] = True
        with self.assertRaises(ValueError):
            build("1B", src)
