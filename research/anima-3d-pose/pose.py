import numpy as np
from rig import Pose, Rotation, X, Y, Z, f, names, point, smooth, unit, weights
from scipy.spatial import ConvexHull


def solve(cfg):
    p = Pose()

    def spine(lean, tw, bend, head, tilt):
        for i in range(5):
            k = (i + 1) / 5
            p.r["spine0" + str(5 - i)] = (
                Z(bend * k) @ Y(tw * k) @ X(lean * (1.3 - 0.6 * k))
            )
        for i, key in enumerate(["neck01", "neck02", "neck03", "head"]):
            k = (i + 1) / 4
            p.r[key] = (
                Z(bend + (tilt - bend) * k)
                @ Y(tw + (head - tw) * k)
                @ X(lean * (1 - k) * 0.7)
            )

    if len(cfg["spine"]) == 3:
        p.spine(*cfg["spine"])
    else:
        spine(*cfg["spine"])
    for k, (z, y) in cfg["clavicle"].items():
        p.r[k] = Z(z) @ Y(y)
    for s, leg in cfg["legs"].items():
        p.leg(s, *leg)
    for s, arm in cfg["arms"].items():
        if "target" in arm:
            key = "upperarm01." + s
            u = p.at(key)
            w = np.asarray(arm["target"])
            v = unit(w - u)
            r = np.linalg.norm(w - u)
            a, b, floor = 2.324, 2.096, 0.035
            if arm.get("exact_lengths"):
                elbow = point("lowerarm01." + s)
                a, b, floor = (
                    np.linalg.norm(elbow - point(key)),
                    np.linalg.norm(point("wrist." + s) - elbow),
                    0,
                )
            h = (a * a - b * b + r * r) / (2 * r)
            ax = np.array(arm["pole"])
            e = u + h * v + unit(ax - (ax @ v) * v) * np.sqrt(max(floor, a * a - h * h))
            upper, lower = e - u, w - e
            p.mat.pop(key)
        else:
            upper, lower = arm["upper"], arm["lower"]
        p.arm(s, upper, lower, arm["hand"], arm["thumb"])
    if cfg["finger_convergence"]:
        for s in "LR":
            for i in [2, 3, 4, 5]:
                k = "finger" + str(i) + "-1." + s
                u = unit(point(k, "tail") - point(k))
                mid = unit(point("finger3-1." + s, "tail") - point("finger3-1." + s))
                p.r[k] = (
                    p.r["wrist." + s]
                    @ Rotation.from_rotvec(
                        cfg["finger_convergence"] * np.cross(u, mid)
                    ).as_matrix()
                )

    for bone, angles in cfg.get("finger_angles", {}).items():
        p.r[bone] = (
            p.bone(bone)[0]
            @ Rotation.from_euler("xyz", angles, degrees=True).as_matrix()
        )
        p.mat.clear()
    return p


def fit_mesh(p, cfg):
    m = p.skin()
    if cfg["roll"]:
        m = m @ Z(cfg["roll"]).T
    mode = cfg["support"]["mode"]
    plane = cfg["support"]["y"]
    if mode == "soles":
        m[:, 1] -= 0.09109948 * np.clip((-m[:, 1] - 2) / 5, 0, 1) * (m[:, 0] < 0)
        return smooth(m, 6)
    m = smooth(m)

    def compress(x, y0):
        return np.where(
            x < y0 + 0.08, y0 + 0.08 * np.exp(np.minimum(0, (x - y0 - 0.08) / 0.08)), x
        )

    if mode == "seat":
        w = weights[
            :,
            [
                k.startswith(("finger", "wrist", "lowerarm02", "metacarpal"))
                and k.endswith(".R")
                for k in names
            ],
        ].sum(1)
        m[:, 1] -= 0.158 * w
        hand = weights[
            :,
            [
                k.startswith(("finger", "wrist", "metacarpal")) and k.endswith(".L")
                for k in names
            ],
        ].sum(1)
        # The historical seat correction lifts the supporting palm onto the
        # bench. A hand already placed on the thigh needs no bench offset.
        if "hand.L" in cfg["support"].get("loads", ("hand.L",)):
            m[:, 1] += 0.20 * hand
    elif mode == "knees":
        m[:, 1] = compress(m[:, 1], plane)
    elif mode == "side":
        m[:, 1] += np.interp(
            m[:, 0], [-9, -5, 0, 3, 6, 8], [-0.2, -0.08, 0, -0.08, -0.18, -0.18]
        )
        m[:, 1] = compress(m[:, 1], plane)

    elif mode != "free":
        raise ValueError(mode)
    return smooth(m)


def support_margin(m, cfg):
    plane = cfg["support"]["y"]
    if plane is None:
        plane = m[:, 1].min()
    t = m[f]
    vol = (t[:, 0] * np.cross(t[:, 1], t[:, 2])).sum(1)
    center = (vol[:, None] * t.sum(1)).sum(0) / 4 / vol.sum()

    support = m[:, 1] < plane + 0.13
    if cfg["support"]["mode"] == "seat":
        support &= (m[:, 2] < 2.1) | (m[:, 1] < -5.3)
    h = ConvexHull(m[support][:, [0, 2]])

    return float(-max(h.equations[:, :2] @ center[[0, 2]] + h.equations[:, 2]))
