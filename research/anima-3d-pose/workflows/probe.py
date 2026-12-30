import json
import time
from functools import wraps
from pathlib import Path

import folder_paths
import nodes
import torch

from .kohya import NODE_CLASS_MAPPINGS
from .kohya import nodes as kn
from .kohya.control_net_lllite_anima import ControlNetLLLiteDiT, LLLiteModuleDiT

out = Path(folder_paths.get_output_directory()).parent
assert out.name == "runtime"


def log(**data):
    with (out / "trace.jsonl").open("a") as f:
        print(json.dumps(data), file=f)


state = {}
load = kn.load_lllite_weights


def checked(model, file, strict=False):
    info = load(model, file, strict=True)
    log(
        kind="weights",
        file=Path(file).name,
        modules=len(model.lllite_modules),
        keys=str(info),
    )
    assert len(model.lllite_modules) > 0
    return info


kn.load_lllite_weights = checked
apply = ControlNetLLLiteDiT.apply_to


def monitor(self):
    state["calls"] = state.get("calls", 0) + 1
    return apply(self)


ControlNetLLLiteDiT.apply_to = monitor
forward = LLLiteModuleDiT.forward


def observe(self, x, *args, **kwargs):
    if "residual" in state:
        return forward(self, x, *args, **kwargs)

    def sample(mod, inputs, out):
        state.update(residual=float(out.detach().abs().max()), tokens=int(x.shape[-2]))

    handle = self.up.register_forward_hook(sample)
    try:
        return forward(self, x, *args, **kwargs)
    finally:
        handle.remove()


LLLiteModuleDiT.forward = observe


def capture(cls, label):
    fn = getattr(cls, cls.FUNCTION)

    @wraps(fn)
    def measure(*args, **kwargs):
        if label == "sampler":
            assert kwargs["model"].model_options.get("model_function_wrapper")
            state.clear()
            torch.cuda.reset_peak_memory_stats()
        if label == "adapter":
            shift = float(kwargs["model"].get_model_object("model_sampling").shift)
            log(
                kind="input",
                shape=list(kwargs["image"].shape),
                shift=shift,
                strength=kwargs["strength"],
            )
            assert shift == 3 and kwargs["strength"] == 1
        t = time.monotonic()
        result = fn(*args, **kwargs)
        log(
            kind=label,
            seconds=time.monotonic() - t,
            peakAllocated=torch.cuda.max_memory_allocated(),
            peakReserved=torch.cuda.max_memory_reserved(),
            **(state if label == "sampler" else {}),
        )
        return result

    setattr(cls, cls.FUNCTION, measure)


capture(NODE_CLASS_MAPPINGS["AnimaLLLiteApply_sdscripts"], "adapter")
capture(nodes.NODE_CLASS_MAPPINGS["KSampler"], "sampler")
capture(nodes.NODE_CLASS_MAPPINGS["VAEDecode"], "decode")
log(kind="startup")
