"""Candidate geometry diagnostics and pelvis-relative comparisons."""

from pathlib import Path

import numpy as np

from studio import METHODS, MODEL, PROFILES, load, require, validate
from validation import anatomy, bend

# label, category, hands, legs, torso, head, support, character, risk, alternate cameras
CAT = [
    (
        "Raised reach",
        "standing",
        "R behind head, L down",
        "apart",
        "upright",
        "forward",
        "soles",
        "calm",
        "hidden hand",
        [[-26, 4], [38, 6]],
    ),
    (
        "Crossed seat",
        "chair",
        "R at knee, L on seat",
        "R above L",
        "lean",
        "left in frame",
        "bench",
        "poised",
        "knee contact",
        [[-18, 9], [48, 16]],
    ),
    (
        "Kneeling turn",
        "kneeling",
        "L thigh, R waist",
        "folded",
        "back twist",
        "over shoulder",
        "shins",
        "assertive",
        "far elbow",
        [[-111, 7], [-151, 15]],
    ),
    (
        "Side recline",
        "lying",
        "L near head",
        "bent and straight",
        "side",
        "right in frame",
        "side and elbow",
        "relaxed",
        "head support",
        [[24, 18], [-29, 11]],
    ),
    (
        "Weight shift",
        "standing",
        "relaxed at sides",
        "L forward",
        "slight bend",
        "towards L",
        "R foot",
        "poised",
        "balance",
        None,
    ),
    (
        "Floor seat",
        "floor",
        "behind torso",
        "ankles crossed",
        "lean back",
        "forward",
        "palms and pelvis",
        "relaxed",
        "fingers and heel",
        None,
    ),
    (
        "Wall lean",
        "wall",
        "folded",
        "L toe forward",
        "lean back",
        "turned",
        "wall and foot",
        "reserved",
        "forearms and wall",
        None,
    ),
    (
        "Prone lift",
        "lying",
        "forearms forward",
        "extended",
        "arched",
        "raised",
        "forearms and hips",
        "alert",
        "neck extension",
        None,
    ),
]


def pilot():
    root = Path(__file__).parent
    poses = []
    for i, (
        label,
        category,
        hands,
        legs,
        torso,
        head,
        support,
        mood,
        risk,
        checks,
    ) in enumerate(CAT, 1):
        cfg = load(root / ("poses" if i <= 4 else "candidates") / f"{i}.json")
        cam = cfg.pop("camera")
        ref = cfg.pop("reference", "NS-033")
        slug = cfg.pop("id")
        cfg.pop("name")
        family = cfg.pop("family")
        result = cfg.pop("review")
        default = "landscape" if i in (4, 8) else "portrait"
        views = []
        for j, angles in enumerate(
            [[cam["azimuth"], cam["elevation"]], *(checks or cam["checks"])]
        ):
            excluded = {}
            if i in (4, 8) or (i == 6 and j == 2):
                excluded = {
                    k: "Long horizontal support becomes too small in portrait; use landscape"
                    for k in ("portrait", "mobile", "mobile-native")
                }
            if i == 6 and j == 2:
                primary = "landscape"
            else:
                primary = default
            views.append(
                dict(
                    id=["main", "alt-a", "alt-b"][j],
                    angles=angles,
                    scale=cam["scale"],
                    mirror=i != 7,
                    prop={2: "seat", 7: "wall"}.get(i),
                    status="accepted" if i <= 4 and not j else "experimental",
                    formats=[k for k in PROFILES if k not in excluded],
                    excluded=excluded,
                    default=primary,
                )
            )
        trials = (
            [
                dict(
                    view="main",
                    model=MODEL,
                    profile=default,
                    method=k,
                    result="observed once",
                    pairNotes=result,
                )
                for k in METHODS
            ]
            if i <= 4
            else []
        )
        poses.append(
            dict(
                id=slug,
                name=label,
                description=f"{torso}, {hands}, {legs}",
                category=category,
                family=family,
                gesture=hands,
                hands=hands,
                legs=legs,
                torso=torso,
                head=head,
                support=support,
                mood=mood,
                risks=[risk],
                tags=[category, torso, support],
                difficulty="complex" if i in (3, 4, 6, 7, 8) else "moderate",
                clothing="unrestricted; check folds around " + support,
                crops=["full-body"],
                source=ref,
                rights="Original rig directions; MakeHuman assets CC0; external reference only",
                revision=1,
                rig=cfg.pop("rig"),
                skeleton=cfg,
                status=views[0]["status"],
                recommended="main",
                views=views,
                trials=trials,
            )
        )
    pack = dict(
        id="studio-pilot",
        schema=1,
        version=1,
        producer="NeuroStudio",
        rights="Local research. See individual sources.",
        poses=poses,
    )
    validate(pack)
    return pack


JOINTS = ["upperarm01", "lowerarm01", "wrist", "upperleg01", "lowerleg01", "foot"]


def feature(joints, angles, roll):
    pts = np.array([joints[k + "." + s] for s in "LR" for k in JOINTS])
    mid = (pts[3] + pts[9]) / 2
    height = np.linalg.norm(pts[3] - pts[4]) + np.linalg.norm(pts[4] - pts[5])
    pts = np.vstack([pts, joints["head"], joints["spine01"]])
    return dict(
        points=((pts - mid) / height).tolist(), angles=list(angles.values()), roll=roll
    )


def distance(a, b, mirror=False):
    x, y = [np.array(p["points"]) for p in (a, b)]
    angles = np.array(b["angles"])
    if mirror:
        y = np.vstack([y[6:12], y[:6], y[12:]]) * [-1, 1, 1]
        angles = np.roll(angles, 2)
    return float(
        np.linalg.norm(x - y, axis=1).mean()
        + np.abs(angles - a["angles"]).mean() / 360
        + abs(a["roll"] - b["roll"]) / 360
    )


def geometry(p):
    from pose import fit_mesh, solve, support_margin
    from rig import Z, hits, names, weights

    cfg = p["skeleton"]
    pose = solve(cfg)
    mesh = fit_mesh(pose, cfg)
    support = cfg["support"]
    plane = support["y"]
    if support.get("supine"):
        from rig import X

        mesh = mesh @ X(-90).T
    if plane is None:
        plane = mesh[:, 1].min()
    if "seatFront" in support:
        # Soft compression at the loaded pelvis and palm. Fade beyond the bench.
        height = mesh[:, 1] - plane
        blend = np.clip((support["seatFront"] + 0.27 - mesh[:, 2]) / 0.27, 0, 1)
        mesh[:, 1] += blend * 0.04 * np.logaddexp(0, -height / 0.04)
    if support.get("flatten"):
        mesh[:, 1] = np.where(
            mesh[:, 1] < plane + 0.08,
            plane + 0.08 * np.exp(np.minimum(0, (mesh[:, 1] - plane - 0.08) / 0.08)),
            mesh[:, 1],
        )
    require(
        np.isfinite(mesh).all() and not len(hits(mesh)),
        "Invalid: intersection or nonfinite vertices",
    )
    joints = {k: pose.at(k) for k in names}
    angles = anatomy(pose)
    warnings = []
    for key, angle in angles.items():
        if angle > 155:
            warnings.append(key + " deep flexion")

    def angle(*keys):
        return bend(*(joints[k] for k in keys))

    spine = angle("spine05", "spine03", "neck01")
    neck = angle("spine01", "neck01", "head")
    twist = abs(cfg["spine"][-2] - (cfg["spine"][1] if len(cfg["spine"]) == 5 else 0))
    if spine > 45 or neck > 45 or twist > 65:
        warnings.append("spine or neck rotation")
    world = {k: Z(cfg["roll"]) @ v for k, v in joints.items()}
    if support.get("supine"):
        world = {k: X(-90) @ j for k, j in world.items()}
    from scipy.spatial import cKDTree

    torso = cKDTree(
        mesh[
            weights[
                :, [n.startswith(("spine", "pelvis", "breast")) for n in names]
            ].sum(1)
            > 0.25
        ]
    )
    hand_distance = {}
    shoulder_angles = {}
    gaps = {}
    for side in [".L", ".R"]:
        shoulder = angle("lowerarm01" + side, "upperarm01" + side, "upperleg01" + side)
        shoulder_angles[side] = shoulder
        if shoulder < 35:
            warnings.append("raised shoulder " + side)
        for tag, parts in [
            ("foot", ("toe", "foot")),
            ("hand", ("wrist", "metacarpal", "finger")),
            ("knee", ("lowerleg", "upperleg")),
            ("arm", ("upperarm", "lowerarm")),
        ]:
            mask = (
                weights[
                    :, [k.startswith(parts) and k.endswith(side) for k in names]
                ].sum(1)
                > 0.25
            )
            if tag == "hand":
                hand_distance[side] = float(torso.query(mesh[mask])[0].min())
                if hand_distance[side] < 0.04:
                    warnings.append("check palm against torso " + side)
            gaps[tag + side] = float(mesh[mask, 1].min() - plane)
        if p["category"] == "standing" and abs(gaps["foot" + side]) > 0.12:
            warnings.append("foot gap " + side)
        from contacts import plane_warning
        loads = support.get("loads", ("hand.L","hand.R","knee.L","knee.R"))
        warning = plane_warning(p["category"], side, gaps, loads)
        if warning:
            warnings.append(warning)
    pelvis = abs(world["upperleg01.L"][1] - world["upperleg01.R"][1])
    if pelvis > 0.6 and not cfg["roll"]:
        warnings.append("pelvic tilt")
    if support["mode"] == "seat":
        pelvis_mask = (
            weights[:, [n.startswith(("pelvis", "upperleg01")) for n in names]].sum(1)
            > 0.25
        )
        ground = mesh[pelvis_mask & (mesh[:, 2] < 2.1), 1].min()
        if "hand.L" in support.get("loads", ("hand.L",)) and abs(gaps["hand.L"]) > 0.14:
            warnings.append("seat hand gap")
    else:
        ground = mesh[:, 1].min()
    if p["id"] == "prone-rest" and max(gaps["arm.L"], gaps["arm.R"]) > 0.26:
        warnings.append("forearm support")
    if p["id"] == "side-recline" and min(gaps["arm.L"], gaps["arm.R"]) > 0.18:
        warnings.append("elbow support")
    if p["category"] == "wall" and max(abs(gaps["foot.L"]), abs(gaps["foot.R"])) > 0.15:
        warnings.append("foot clearance")
    require(abs(ground - plane) < 0.4, "Invalid: ground missed")
    if "wallZ" in support:
        gaps["wall"] = float(mesh[mesh[:, 1] > 2, 2].min() - support["wallZ"])
        if abs(gaps["wall"]) > 0.1:
            warnings.append("wall gap")
    margin = support_margin(mesh, cfg)
    reaction = None
    if support.get("wallLoad") and abs(gaps["wall"]) <= 0.1 and margin < 0.05:
        from contacts import wall_balance
        from rig import f
        triangles = mesh[f]
        volume = (triangles[:,0] * np.cross(triangles[:,1], triangles[:,2])).sum(1)
        center = (volume[:,None] * triangles.sum(1)).sum(0) / (4 * volume.sum())
        floor = mesh[mesh[:,1] < plane + .13]
        back = mesh[(mesh[:,1] > 2) & (abs(mesh[:,2]-support["wallZ"]) <= .1)]
        reaction = wall_balance(floor, back - [0,plane,0], center)
    if margin < 0.05 and not reaction:
        warnings.append(
            "small support margin"
            if margin >= 0
            else "balance requires additional support"
        )
    return (
        mesh,
        world,
        dict(
            feature=feature(joints, angles, cfg["roll"]),
            bend=angles,
            shoulders=shoulder_angles,
            handTorsoDistance=hand_distance,
            intersections=0,
            spine=spine,
            neck=neck,
            twist=twist,
            pelvis=pelvis,
            margin=margin,
            **({"wallReaction":reaction} if reaction else {}),
            gaps=gaps,
            warnings=warnings,
        ),
    )
