"""One camera, two technical maps and a display-only studio print."""

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

from rendering import controls, render
from studio import PROFILES, phone_crop, require

STYLES = {
    "pearl": ((18, 19, 25), (54, 54, 63), (0.975, 0.97, 1)),
    "lavender": ((17, 17, 27), (51, 50, 68), (0.87, 0.826, 1)),
    "porcelain": ((21, 21, 24), (63, 61, 65), (1, 0.989, 0.96)),
}


def finish(gray, style, points, prop):
    w, h = gray.size
    dark, light, tint = STYLES[style]
    mask = gray.getchannel(0).point(lambda i: 255 if i else 0)
    box = mask.getbbox()
    require(box, "empty projection")
    left, top, right, bottom = box
    x = np.linspace(-1, 1, w, dtype="f")[None, :]
    y = np.linspace(0, 1, h, dtype="f")[:, None]
    glow = np.exp(-1.28 * (x + 0.10) ** 2 - 2.9 * (y - 0.52) ** 2)
    floor = np.exp(-(((y - bottom / h + 0.008) / 0.088) ** 2)) * (
        0.62 + 0.52 * np.exp(-2 * x * x)
    )
    bg = Image.merge(
        "RGB",
        tuple(
            Image.fromarray((a + (b - a) * glow + 44 * floor).astype("uint8"))
            for a, b in zip(dark, light)
        ),
    )

    def shade(points, radius, opacity):
        shadow = Image.new("L", (w, h))
        draw = ImageDraw.Draw(shadow)
        r = max(1, radius)
        for u, v, _ in points:
            draw.ellipse(
                (u - 2 * r, v - 0.48 * r, u + 2 * r, v + 0.48 * r), fill=opacity
            )
        bg.paste(
            (5, 6, 12),
            (0, 0, w, h),
            shadow.filter(ImageFilter.GaussianBlur(radius * 0.64)),
        )

    if prop == "wall":
        edge = round(points["wall"][0])
        if edge > 0:
            shadeX = np.exp(-(((np.arange(w) - edge) / (0.21 * h)) ** 2))
            panel = Image.fromarray(np.uint8(24 + shadeX * 39)[None, :]).resize((w, h))
            bg.paste(
                Image.merge("RGB", (panel, panel, panel.point(lambda i: i + 7))).crop(
                    (0, 0, min(w, edge), h)
                ),
                (0, 0),
            )
    if prop == "seat":
        shade([points[str(i)] for i in range(4, 8)], h * 0.043, 123)
        draw = ImageDraw.Draw(bg)
        corners = [tuple(points[str(i)][:2]) for i in range(8)]
        draw.polygon(corners[:4], fill=(112, 111, 125))
        for i in range(4):
            j = (i + 1) % 4
            if corners[i][0] < corners[j][0]:
                draw.polygon(
                    [corners[i], corners[j], corners[j + 4], corners[i + 4]],
                    fill=(56, 55, 66) if i % 2 else (68, 67, 79),
                )
        shade(points["contact"], h * 0.019, 210)
        shade([points["seat"]], h * 0.054, 220)
    ground = points["ground"]
    shade(ground, h * 0.038, 92)
    shade(ground, h * 0.007, 183)
    # Gentle shading gradient and contact darkening on the lower body.
    luminance = np.asarray(gray.getchannel(0)) * (
        1.09 - 0.26 * (y - top / h) * h / max(1, bottom - top)
    )
    color = Image.merge(
        "RGB",
        tuple(
            Image.fromarray(np.clip(luminance * k, 0, 255).astype("uint8"))
            for k in tint
        ),
    )
    bg.paste(color, mask=mask)
    return bg


def anchors(mesh):
    y = mesh[:, 1].min()
    points = {"wall": np.array([-1.69, 4, -1.59]), "seat": np.array([0, -1.043, 0])}
    for i, (x, z) in enumerate(
        [(-2.95, 2.08), (4.06, 2.08), (4.06, -1.6), (-2.95, -1.6)]
    ):
        points[str(i)] = np.array([x, -1.043, z])
        points[str(i + 4)] = np.array([x, y, z])
    points["contact"] = mesh[(np.abs(mesh[:, 1] + 1.043) < 0.08) & (mesh[:, 2] < 2.08)]
    points["ground"] = mesh[mesh[:, 1] < y + 0.095]
    return points


def project(mesh, joints, v, size, frame, matte=False, multiplier=1):
    w, h = size
    pts = dict(joints)
    raw, z = render(
        mesh,
        *v["angles"],
        w * multiplier,
        h * multiplier,
        v["scale"],
        frame=frame,
        matte=matte,
        joints=pts,
    )
    return raw, z, pts


def preview(mesh, v, size, frame, style="pearl"):
    k = 2 if max(size) <= 1300 else 1
    raw, _, points = project(mesh, anchors(mesh), v, size, frame, True, k)
    im = finish(raw, style, points, v.get("prop"))
    if k > 1:
        im = im.resize(size, Image.Resampling.LANCZOS)
    return ImageOps.mirror(im) if frame["mirror"] else im


def inspect_projection(z, pts, frame):
    h, w = z.shape
    mask = z > -1e5
    require(mask.any(), "empty projection")
    rows = np.where(mask.any(1))[0]
    cols = np.where(mask.any(0))[0]
    margins = [cols[0] / w, rows[0] / h, 1 - (cols[-1] + 1) / w, 1 - (rows[-1] + 1) / h]
    warnings = []
    if min(margins) <= 0:
        warnings.append("silhouette touches frame")
    if w * 16 == h * 9:
        l, _, r, _ = phone_crop((w, h), frame["focus"])
        left, right = (
            (w - 1 - cols[-1], w - 1 - cols[0])
            if frame["mirror"]
            else (cols[0], cols[-1])
        )
        if left < l or right >= r:
            warnings.append("silhouette clipped by phone crop")
    if frame["mirror"]:
        margins[0], margins[2] = margins[2], margins[0]
    visibility = {}
    for name in [
        "head",
        "wrist.L",
        "wrist.R",
        "foot.L",
        "foot.R",
        "finger3-2.L",
        "finger3-2.R",
    ]:
        x, y, d = pts[name]
        ix, iy = round(x), round(y)
        if not (0 <= ix < w and 0 <= iy < h):
            state = "outside"
        elif z[iy, ix] - d > max(w, h) * (0.088 if name == "head" else 0.043):
            state = "possibly hidden"
        else:
            state = "in frame"
        if state != "in frame":
            warnings.append(name + " " + state)
        visibility[name] = [1 - x / w if frame["mirror"] else x / w, y / h, state]
        if name == "head" and w * 16 == h * 9 and y / h < 0.25:
            warnings.append("check clock near head")
    return dict(margins=margins, landmarks=visibility, warnings=warnings)


def maps(mesh, joints, v, profile, frame, settings):
    size = PROFILES[profile]["control"]
    ss = settings["ss"]
    im, z, pts = project(mesh, joints, v, size, frame, multiplier=ss)
    report = inspect_projection(z, pts, frame)
    ratio = min(size) / 768
    a, b, _ = controls(
        im,
        z,
        size,
        {
            **settings,
            "width": settings["width"] * ratio,
            "depth_jump": settings["depth_jump"] * ratio,
        },
    )
    if frame["mirror"]:
        a, b = ImageOps.mirror(a), ImageOps.mirror(b)
    return dict(rgb=a, outline=b, preview=preview(mesh, v, size, frame)), report
