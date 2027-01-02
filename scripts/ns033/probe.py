"""Copy as custom_nodes/ns033_probe/__init__.py ONLY in a disposable, single-job server.
Place the pinned upstream Python package in the adjacent kohya/ directory.
Measures the first residual and loader wall time without changing inference values.
"""
import json
import time
from functools import wraps
from pathlib import Path
import torch
import nodes
import folder_paths
from comfy.ldm.anima.lllite import AnimaLLLiteModule
from .kohya import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
from .kohya.control_net_lllite_anima import LLLiteModuleDiT

logfile = Path(folder_paths.get_output_directory()).parent / 'trace.jsonl'
state = {}


def log(**fields):
    with logfile.open('a', encoding='utf8') as stream:
        print(json.dumps(dict(time=time.time(), **fields)), file=stream)


def monitor(kind, cls):
    fn = getattr(cls, cls.FUNCTION)

    @wraps(fn)
    def measured(*args, **kwargs):
        if kind == 'KSampler':
            state.clear()
            torch.cuda.reset_peak_memory_stats()
        start = time.perf_counter()
        result = fn(*args, **kwargs)
        info = dict(kind=kind, ms=round((time.perf_counter()-start)*1000, 3))
        if kind == 'KSampler':
            info.update(state, peakAllocated=torch.cuda.max_memory_allocated(),
                        peakReserved=torch.cuda.max_memory_reserved())
        if 'image' in kwargs:
            info['image'] = list(kwargs['image'].shape)
        log(**info)
        return result

    setattr(cls, cls.FUNCTION, measured)


def instrument(layer, name):
    original = layer.forward

    @wraps(original)
    def observe(self, x, *args, **kwargs):
        if state.get('residual') is not None:
            return original(self, x, *args, **kwargs)

        def sample(module, inputs, output):
            # Both upstream implementations add up(hidden) * strength to x.
            state.update(residual=float(output.detach().abs().max()), path=name,
                         tokens=output.shape[-2])

        handle = self.up.register_forward_hook(sample)
        try:
            return original(self, x, *args, **kwargs)
        finally:
            handle.remove()

    layer.forward = observe


if Path(__file__).parent.name != 'ns033_probe' or logfile.parent.name != 'runtime':
    raise RuntimeError('NS-033 probe is restricted to the isolated runtime')
for key in ('ModelPatchLoader', 'AnimaLLLiteApply', 'UNETLoader', 'KSampler'):
    monitor(key, nodes.NODE_CLASS_MAPPINGS[key])
monitor('sd-scripts', NODE_CLASS_MAPPINGS['AnimaLLLiteApply_sdscripts'])
instrument(AnimaLLLiteModule, 'core')
instrument(LLLiteModuleDiT, 'sd-scripts')
log(kind='startup')
