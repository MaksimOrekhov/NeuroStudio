import numpy as np
from PIL import Image


def bend(a, b, c):
    u, v = b - a, c - b
    return float(
        np.degrees(
            np.arccos(np.clip(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))
        )
    )


def anatomy(p):
    result = {}
    for s in [".L", ".R"]:
        for label, chain in [
            ("elbow", ["upperarm01", "lowerarm01", "wrist"]),
            ("knee", ["upperleg01", "lowerleg01", "foot"]),
        ]:
            degrees = bend(*(p.at(k + s) for k in chain))
            if not 0 <= degrees < 180:
                raise ValueError(label + s)
            result[label + s] = degrees
    return result


def compare(actual, expected, diff):
    a, b = [np.array(Image.open(path).convert("RGB")) for path in (actual, expected)]
    if a.shape != b.shape:
        raise ValueError("dimensions")
    delta = np.abs(a.astype(int) - b)
    mask = a.any(2)
    changed = delta.any(2)
    if changed.any():
        a[changed] = [255, 0, 50]
        Image.fromarray(a).save(diff)
    return {
        "size": list(mask.shape[::-1]),
        "area": int(mask.sum()),
        "silhouette_xor": int((mask ^ b.any(2)).sum()),
        "pixels": int(changed.sum()),
        "max_delta": int(delta.max()),
    }
