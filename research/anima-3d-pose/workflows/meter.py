"""Install only in the isolated NS-083 runtime. Assumes two SaveImage calls per job."""

import json
import time
from functools import wraps
from pathlib import Path

import folder_paths
import nodes
import torch

NODE_CLASS_MAPPINGS = {}
out = Path(folder_paths.get_output_directory()).parent
if out.name != "runtime":
    raise RuntimeError("isolated runtime required")
trace = out / "trace.jsonl"
trace.touch(exist_ok=False)
saved = 0


def monitor(kind):
    cls = nodes.NODE_CLASS_MAPPINGS[kind]
    fn = getattr(cls, cls.FUNCTION)

    @wraps(fn)
    def measure(*args, **kwargs):
        global saved
        torch.cuda.synchronize()
        record = {"kind": kind}
        if kind == "KSampler":
            record["shift"] = float(
                kwargs["model"].get_model_object("model_sampling").shift
            )
            if record["shift"] != 3:
                raise ValueError("shift")
            record["latent"] = list(kwargs["latent_image"]["samples"].shape)
        if kind == "VAEEncode":
            record["pixels"] = list(kwargs["pixels"].shape)
        start = time.perf_counter()
        result = fn(*args, **kwargs)
        torch.cuda.synchronize()
        record.update(
            seconds=time.perf_counter() - start,
            allocated=torch.cuda.max_memory_allocated(),
            reserved=torch.cuda.max_memory_reserved(),
        )
        with trace.open("a") as log:
            print(json.dumps(record), file=log)
        if kind == "SaveImage":
            saved += 1
            if saved % 2 == 0:
                torch.cuda.reset_peak_memory_stats()
        return result

    setattr(cls, cls.FUNCTION, measure)


for kind in [
    "UNETLoader",
    "CLIPLoader",
    "CLIPTextEncode",
    "VAELoader",
    "LoadImage",
    "ImageScale",
    "VAEEncode",
    "KSampler",
    "VAEDecode",
    "SaveImage",
]:
    monitor(kind)
