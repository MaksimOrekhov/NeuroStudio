import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from blind import board, order
from PIL import Image, PngImagePlugin
from review83 import CROPS
from workflows.audit83 import validate_png
from workflows.session import Session


class Review(unittest.TestCase):
    def test_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "input.png"
            meta = PngImagePlugin.PngInfo()
            meta.add_text("prompt", json.dumps({"source": {"is_changed": ["digest"]}}))
            Image.new("RGB", (16, 16)).save(path, pnginfo=meta)
            im = validate_png(path, {"source": {}}, "digest", (16, 16))
            with self.assertRaises(ValueError):
                validate_png(path, {"source": {}}, "wrong", (16, 16))
            board([("Test", im, im)]).save(path)
            with Image.open(path) as output:
                self.assertNotIn("prompt", output.info)

    def test_order_and_boxes(self):
        with patch("blind.secrets.randbelow", side_effect=[1, 0]):
            self.assertNotEqual(order("a", "b"), order("a", "b"))
        for boxes in CROPS.values():
            self.assertEqual({box[0] for box in boxes}, {1, 2, 3, 4})
            for n, x, y, right, bottom in boxes:
                w, h = (1152, 768) if n == 4 else (768, 1152)
                self.assertTrue(0 <= x < right <= w and 0 <= y < bottom <= h)

    def test_no_retry_after_transport_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            session = Session(1, tmp)
            trace = Path(tmp) / "trace"
            trace.touch()
            with patch.object(
                session, "api", side_effect=[{}, TimeoutError(), {}]
            ) as mock:
                with self.assertRaises(TimeoutError):
                    session.submit_once("one", {}, trace)
                with self.assertRaises(FileExistsError):
                    session.submit_once("one", {}, trace)
                self.assertEqual(
                    [call.args[0] for call in mock.call_args_list],
                    ["queue", "prompt", "queue"],
                )
