"""One local RGB PNG in, one PNG out. No model discovery or network access."""
import hashlib
import io
import json
import sys
import os
from pathlib import Path


def reserve_gpu(folder):
    # The OS releases this lock even when a cancelled worker is killed.
    handle = (folder / "gpu.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit(15)
    return handle


def watch_parent():
    # Windows venv launchers can leave the actual interpreter alive.
    import ctypes
    import threading
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32")
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(0x100000, False, parent)
    if not handle:
        sys.exit(14)

    def wait():
        if kernel.WaitForSingleObject(wintypes.HANDLE(handle), -1) == 0:
            os._exit(14)
    threading.Thread(target=wait, daemon=True).start()


def enhance(image, weights, digest, tile, pad):
    if not weights.is_file():
        sys.exit(10)
    data = weights.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        sys.exit(10)
    import torch
    import numpy as np
    import spandrel

    if not torch.cuda.is_available():
        sys.exit(11)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cuda.matmul.allow_tf32 = False
    try:
        with torch.inference_mode():
            state = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
            net = spandrel.ModelLoader().load_from_state_dict(state).eval().to("cuda")
            if net.scale != 4:
                sys.exit(10)
            w, h = image.size
            source = np.asarray(image)
            result = np.empty((h*4, w*4, 3), dtype=np.uint8)
            for y in range(0, h, tile):
                if os.getppid() != parent:
                    sys.exit(14)
                for x in range(0, w, tile):
                    left, top = max(0, x-pad), max(0, y-pad)
                    right, bottom = min(w, x+tile), min(h, y+tile)
                    region = source[top:bottom+pad, left:right+pad].copy()
                    tensor = torch.from_numpy(region).permute(2, 0, 1).unsqueeze(0).to("cuda", dtype=torch.float32)/255
                    # Discard the halo after inference, before stitching tiles.
                    out = net(tensor)[0, :, 4*(y-top):4*(bottom-top), 4*(x-left):4*(right-left)]
                    result[y*4:bottom*4, x*4:right*4] = out.permute(1, 2, 0).clamp(0, 1).mul(255).round().byte().cpu().numpy()
                    del tensor, out
            stats["peakVram"] = torch.cuda.max_memory_reserved()
            return Image.fromarray(result)
    except torch.cuda.OutOfMemoryError:
        sys.exit(12)


if __name__ == "__main__":
    from PIL import Image
    parent = os.getppid()
    if os.name == "nt":
        watch_parent()
    stats = {}
    params = json.loads(sys.argv[1])
    if "weights" in params:
        lock = reserve_gpu(Path(sys.argv[3]))
    with Image.open(io.BytesIO(sys.stdin.buffer.read())) as im:
        if im.size != (2560, 1440) or im.mode != "RGB" or im.format != "PNG":
            sys.exit(13)
        im.load()
        base = enhance(im, Path(sys.argv[2]), params["weights"], params["tile"], params["pad"]) if "weights" in params else im
        output = base.resize((params["width"], params["height"]), Image.Resampling.LANCZOS, reducing_gap=None)
        output.info.clear()
        output.save(sys.stdout.buffer, format="PNG", compress_level=params["compression"], optimize=False)
    try:
        import psutil
        stats["peakRam"] = getattr(psutil.Process().memory_info(), "peak_wset", None)
    except ImportError:
        pass
    print(json.dumps(stats), file=sys.stderr)
