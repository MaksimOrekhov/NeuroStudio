import subprocess
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as nd
from scipy.spatial.transform import Rotation


def render(m, az, el, width, height, scale):
    """Orthographic rotation, isotropic fit with margins, smooth area-weighted normals."""
    a = (
        m
        @ (
            Rotation.from_euler("x", el, degrees=True).as_matrix()
            @ Rotation.from_euler("y", az, degrees=True).as_matrix()
        ).T
    )
    from rig import N, f

    t = a[f]
    fn = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    ns = np.zeros_like(a)
    for j in range(3):
        np.add.at(ns, f[:, j], fn)
    ns /= np.maximum(1e-8, np.linalg.norm(ns, axis=1, keepdims=True))
    box = np.ptp(a, axis=0)
    sc = min(width / box[0], height / box[1]) * scale
    a -= (a.max(0) + a.min(0)) / 2
    a = a * [sc, -sc, sc] + [width / 2, height / 2, 0]
    raw = np.c_[a, ns].astype("f").tobytes() + f.astype("I").tobytes()
    rgb = subprocess.check_output(
        [
            "node",
            str(Path(__file__).with_name("raster.cjs")),
            str(N),
            str(width),
            str(height),
        ],
        input=raw,
    )

    split = width * height * 3
    return Image.frombytes("RGB", (width, height), rgb[:split]), np.frombuffer(
        rgb[split:], "f"
    ).reshape(height, width)


def controls(A0, z, size, settings):
    W, H = size
    radius = settings["ss"] * settings["width"]
    a0 = np.array(A0)
    inside = z > -1e5
    edge = np.zeros_like(inside)
    for axis in [0, 1]:
        for shift in [-1, 1]:
            nb = np.roll(z, shift, axis)
            edge |= inside & (nb > -1e5) & (z - nb > settings["depth_jump"])
    stroke = inside & (
        (nd.distance_transform_edt(inside) <= radius)
        | (nd.distance_transform_edt(~edge) <= radius / 2)
    )
    b0 = a0.copy()
    b0[stroke] = settings["outline"]

    def reduce(rgb):
        return Image.fromarray(rgb).resize((W, H), Image.Resampling.BOX)

    a = reduce(a0)
    b = reduce(b0)
    assert np.array_equal(np.array(a).any(2), np.array(b).any(2))

    c = np.array(a)
    c[np.any(c != np.array(b), 2)] = [255, 50, 80]
    return a, b, Image.fromarray(c)


def export(m, cfg, out):
    cam = cfg["camera"]
    settings = cfg["render"]
    w, h = cam["size"]
    ss = settings["ss"]
    view = cam["azimuth"], cam["elevation"]
    rgb, z = render(m, *view, w * ss, h * ss, cam["scale"])
    for tag, img in zip(["A", "B", "overlay"], controls(rgb, z, (w, h), settings)):
        img.save(out / (tag + ".png"))
    w, h = cam["tile"]
    sheet = Image.new("RGB", (3 * w, h))
    for j, angle in enumerate([view, *cam["checks"]]):
        sheet.paste(render(m, *angle, w, h, cam["scale"])[0], (w * j, 0))
    sheet.save(out / "angles.png")
