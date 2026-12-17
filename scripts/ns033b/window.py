"""Additional observation for NS-033B. Import after the isolated ns033 probe."""
from functools import wraps
from . import state, NODE_CLASS_MAPPINGS
from .kohya.control_net_lllite_anima import ControlNetLLLiteDiT

node = NODE_CLASS_MAPPINGS['AnimaLLLiteApply_sdscripts']
apply = node.apply
attach = ControlNetLLLiteDiT.apply_to


@wraps(attach)
def record_active(self):
    result = attach(self)
    state['calls'][-1][1] = float(self.multiplier)
    return result


@wraps(apply)
def record_window(*args, **kwargs):
    result = apply(*args, **kwargs)
    model = result[0]
    original = model.model_options['model_function_wrapper']

    def observe(fn, inputs):
        sigma = float(inputs['timestep'].max().item())
        state.setdefault('calls', []).append([sigma, None])
        return original(fn, inputs)

    model.set_model_unet_function_wrapper(observe)
    return result


ControlNetLLLiteDiT.apply_to = record_active
node.apply = record_window
