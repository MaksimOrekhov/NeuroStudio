"""Offline Pose Studio v1 contract. No rig, network, GPU or application imports."""

import hashlib
import json
import math
import re
from copy import deepcopy
from pathlib import Path

RIG = "default-110@a8bc2d54ff0ac92e78ff71431b1023eda42bf482"
MODEL = "crimson-oath-v03"
METHODS = {"rgb": "anima_3dpose_6200", "outline": "anima_3dpose_outline_7000"}
STATES = ("draft", "accepted", "fix", "rejected", "disabled", "experimental")


def require(test, reason):
    if not test:
        raise ValueError(reason)


def token(value):
    require(
        isinstance(value, str)
        and re.fullmatch("[a-z0-9][a-z0-9-]{0,62}", value)
        and not re.fullmatch("con|prn|aux|nul|com[0-9]|lpt[0-9]", value),
        "unsafe ID",
    )
    return value


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fingerprint(obj):
    return digest(json.dumps(obj, sort_keys=True, allow_nan=False).encode())


def load(path):
    return json.loads(Path(path).read_text("utf8"))


def write(path, obj):
    path.write_text(
        json.dumps(obj, indent=2, ensure_ascii=False, allow_nan=False) + "\n", "utf8"
    )


def profile(first, final, origin, verified=False):
    w, h = first
    div = math.gcd(w, h)
    return dict(
        ratio=[w // div, h // div],
        control=list(first),
        first=list(first),
        second=list(final) if origin == "premium" else None,
        final=list(final),
        origin=origin,
        tested=verified,
    )


QHD = (2560, 1440)
MOBILE = (1440, 2560)
PROFILES = {
    "portrait": profile((768, 1152), (1536, 2304), "premium", True),
    "landscape": profile((1152, 768), (2304, 1536), "premium", True),
    "mobile": profile((720, 1280), MOBILE, "premium"),
    "mobile-native": profile(MOBILE, MOBILE, "original"),
    "desktop": profile((1280, 720), QHD, "premium"),
    "desktop-native": profile(QHD, QHD, "original"),
    "fhd": profile(QHD, (1920, 1080), "lanczos3"),
    "uhd": profile(QHD, (3840, 2160), "upscaled"),
}


def desktop_original(actual):
    # Eligibility for the next Bridge check only. Never attest pixel provenance here.
    return (
        all(actual.get(k) == list(QHD) for k in ("first", "final"))
        and actual.get("origin") == "original"
        and actual.get("second", "missing") is None
    )


def framing(top=0, side=0, focus=0.5, zoom=1, x=0, y=0, mirror=False):
    require(
        all(
            type(v) in (int, float) and math.isfinite(v)
            for v in [top, side, focus, zoom, x, y]
        ),
        "framing numbers",
    )
    require(
        0 <= top < 0.9
        and 0 <= side < 0.45
        and 0 <= focus <= 1
        and 0.1 <= zoom <= 4
        and max(abs(x), abs(y)) <= 1
        and type(mirror) is bool,
        "framing range",
    )
    return dict(top=top, side=side, focus=focus, zoom=zoom, x=x, y=y, mirror=mirror)


def phone_crop(size, focus=0.5):
    w, h = size
    width = min(w, round(h * 9 / 19.5))
    left = max(0, min(w - width, round(w * focus - width / 2)))
    return [left, 0, left + width, h]


def unique(items):
    index = {}
    for item in items:
        key = token(item["id"])
        require(key not in index, "duplicate " + key)
        index[key] = item
    return index


def vector(v, n=3):
    require(
        isinstance(v, list)
        and len(v) == n
        and all(type(x) in (float, int) and math.isfinite(x) for x in v),
        "invalid vector",
    )


def validate_pose(p):
    token(p["id"])
    require("size" not in p and "size" not in p["skeleton"], "sizes belong to profiles")
    require(
        p["rig"] == RIG and type(p["revision"]) is int and p["revision"] > 0,
        "geometry version",
    )
    for key in (
        "name",
        "description",
        "category",
        "family",
        "gesture",
        "hands",
        "legs",
        "torso",
        "head",
        "mood",
        "difficulty",
        "support",
        "source",
        "rights",
        "risks",
        "clothing",
        "tags",
        "crops",
    ):
        require(p.get(key), "missing " + key)
    require(p["status"] in STATES, "pose status")
    views = unique(p["views"])
    require(p["recommended"] in views, "missing recommended view")
    for v in views.values():
        require(v["status"] in STATES and type(v["mirror"]) is bool, "view status")
        require(
            "size" not in v and v.get("prop") in (None, "seat", "wall"),
            "view parameters",
        )
        vector(v["angles"], 2)
        require(
            all(abs(a) <= 360 for a in v["angles"]) and 0 < v["scale"] <= 1, "camera"
        )
        require(
            v["default"] in v["formats"]
            and set(v["formats"]) <= PROFILES.keys()
            and set(v["formats"]) | set(v["excluded"]) == set(PROFILES)
            and not set(v["formats"]) & set(v["excluded"]),
            "profile binding",
        )
        require(all(v["excluded"].values()), "exclusion reason")
    for trial in p["trials"]:
        require(
            trial["view"] in views
            and trial["profile"] in views[trial["view"]]["formats"]
            and trial["method"] in METHODS
            and trial["model"]
            and trial["result"],
            "trial binding",
        )
    cfg = p["skeleton"]
    require(
        cfg["support"]["contacts"]
        and cfg["support"]["mode"] in ("soles", "seat", "knees", "side", "free"),
        "support",
    )
    require(
        cfg["render"]
        == {
            "shader": "violet-v1",
            "ss": 3,
            "outline": [181, 255, 0],
            "width": 4,
            "depth_jump": 34,
        },
        "unsupported technical shader",
    )
    require(
        cfg["support"]["y"] is None or type(cfg["support"]["y"]) in (float, int),
        "plane",
    )
    if cfg["support"].get("flatten") or cfg["support"]["mode"] in (
        "side",
        "knees",
        "seat",
    ):
        require(cfg["support"]["y"] is not None, "missing support plane")
    vector([cfg["roll"], cfg["finger_convergence"]], 2)
    require(
        0 <= cfg["finger_convergence"] <= 1 and abs(cfg["roll"]) <= 360, "rig range"
    )
    for value in cfg["clavicle"].values():
        vector(value, 2)
    for value in cfg.get("finger_angles", {}).values():
        vector(value)
    vector(cfg["spine"], 3 if len(cfg["spine"]) == 3 else 5)
    for s in "LR":
        leg = cfg["legs"][s]
        vector(leg[0])
        vector(leg[1])
        vector(leg[2:], len(leg) - 2)
        require(len(leg) in (3, 4), "leg")
        arm = cfg["arms"][s]
        for k in ["hand", "thumb"] + (
            ["target", "pole"] if "target" in arm else ["upper", "lower"]
        ):
            vector(arm[k])
    fingerprint(p)


def validate(pack):
    require(
        pack["schema"] == 1 and type(pack["version"]) is int and pack["version"] > 0,
        "pack version",
    )
    token(pack["id"])
    require(pack["producer"] and pack["rights"], "provenance")
    for p in unique(pack["poses"]).values():
        validate_pose(p)


def resolve(pack, scene, mode, manual=None, automatic=None):
    """Resolve a stable scene before writing its positive. No implicit fallback."""
    require(mode in ("free", "manual", "auto", "mixed"), "mode")
    if mode == "free":
        return None
    if mode == "auto":
        manual = None
    choice = (
        manual
        if manual is not None
        else automatic if mode in ("auto", "mixed") else None
    )
    if choice is None and mode == "mixed":
        return None
    require(choice is not None, "Не назначена поза")
    require(scene and scene == choice["scene"], "Изменилась сцена")
    validate(pack)
    p = unique(pack["poses"]).get(choice["pose"])
    require(
        p
        and type(choice["revision"]) is int
        and type(choice["version"]) is int
        and p["revision"] == choice["revision"]
        and choice["pack"] == pack["id"]
        and choice["version"] == pack["version"],
        "Нет запрошенной ревизии",
    )
    v = unique(p["views"]).get(choice["view"])
    require(v, "Нет такого ракурса")
    size = choice["profile"]
    require(size in v["formats"], v["excluded"].get(size, "Неизвестный формат"))
    require(choice["model"] == MODEL, "Для модели нет проверенного профиля")
    require(choice["method"] in METHODS, "Нужна карта RGB или Outline")
    values = choice.get("framing", {})
    require(
        isinstance(values, dict) and values.keys() <= framing().keys(), "framing fields"
    )
    frame = framing(**values)
    require(not frame["mirror"] or v["mirror"], "Зеркало запрещено для ракурса")
    for item in (p, v):
        require(
            item["status"] not in ("disabled", "rejected", "fix", "draft"),
            "Поза или вид недоступны",
        )
        if manual is None:
            require(item["status"] == "accepted", "Для Auto нужна приёмка")
    require(v.get("geometry") in ("Ready", "Review"), "Нет пригодной геометрии")
    if manual is None:
        require(v["geometry"] == "Ready", "Вид требует проверки")
    require(PROFILES[size]["tested"], "Профиль пока только для CPU-проверки")
    return deepcopy(
        {
            **{
                k: choice[k]
                for k in (
                    "scene",
                    "pack",
                    "version",
                    "pose",
                    "revision",
                    "view",
                    "profile",
                    "model",
                    "method",
                )
            },
            "framing": frame,
            "angles": v["angles"],
            "scale": v["scale"],
            "adapter": METHODS[choice["method"]],
            "reason": "manual" if manual is not None else "auto",
        }
    )


def snapshot(assignment, asset):
    require(
        asset["kind"] == assignment["method"]
        and asset["size"] == PROFILES[assignment["profile"]]["control"],
        "Неверная карта",
    )
    for k in (
        "pack",
        "version",
        "pose",
        "revision",
        "view",
        "profile",
        "framing",
        "angles",
        "scale",
    ):
        require(asset[k] == assignment[k], "Карта для другого назначения: " + k)
    require(re.fullmatch("[0-9a-f]{64}", asset["sha256"]), "digest")
    return deepcopy(
        dict(
            schema=1,
            assignment=assignment,
            control=asset,
            profile=PROFILES[assignment["profile"]],
        )
    )


def bind(plan, scene, assignment):
    require(isinstance(scene, str) and scene, "scene")
    result = deepcopy(plan)
    if assignment is None and scene not in result.get("poseStudio", {}):
        return result
    # Keep a scene-local epoch across Free -> reassignment of the same pose.
    epochs = result.setdefault("poseEpochs", {})
    epochs[scene] = epochs.get(scene, 0) + 1
    if assignment is None:
        del result["poseStudio"][scene]
        if not result["poseStudio"]:
            del result["poseStudio"]
        return result
    require(assignment["scene"] == scene, "scene binding")
    result.setdefault("poseStudio", {})[scene] = deepcopy(assignment)
    return result


def open_composition(draft, scene, caller):
    """C receives an isolated transaction. Renderer overlays never enter a snapshot."""
    require(caller in ("A", "B") and scene, "caller or scene")
    original = draft.get("poseStudio", {}).get(scene)
    require(original and original["scene"] == scene, "missing scene binding")
    return dict(
        scene=scene,
        caller=caller,
        base=fingerprint(
            [scene, caller, original, draft.get("poseEpochs", {}).get(scene, 0)]
        ),
        assignment=deepcopy(original),
        viewportZoom=1,
        guides={},
    )


def return_composition(draft, edit, apply=False, *, pack=None):
    scene = edit["scene"]
    require(edit["caller"] in ("A", "B"), "return context")
    if not apply:
        return edit["caller"], deepcopy(draft)
    original = draft.get("poseStudio", {}).get(scene)
    require(
        original
        and edit["base"] == open_composition(draft, scene, edit["caller"])["base"],
        "scene changed while editing",
    )
    change = edit["assignment"]
    editable = {"view", "profile", "framing"}
    require(
        change.keys() == original.keys()
        and all(change[k] == original[k] for k in original.keys() - editable),
        "immutable assignment",
    )
    if "pose" in original:
        require(pack is not None, "pack required")
        updated = restore_assignment(pack, scene, change)
    else:
        # Legacy framing-only transaction, without a catalog binding.
        require(set(original) == {"scene", "framing"}, "incomplete assignment")
        updated = dict(scene=scene, framing=framing(**change["framing"]))
    return edit["caller"], bind(draft, scene, updated)


def confirm_series(draft, scene_ids):
    result = deepcopy(draft)
    require(len(set(scene_ids)) == len(scene_ids), "duplicate scene")
    for scene, a in result.get("poseStudio", {}).items():
        require(scene in scene_ids and a["scene"] == scene, "lost scene")
    return result


def restore_assignment(pack, scene, saved):
    """Revalidate persisted selections, recomputing all derived camera data."""
    mode = saved["reason"]
    require(mode in ("manual", "auto"), "assignment reason")
    return resolve(
        pack, scene, mode, **{("manual" if mode == "manual" else "automatic"): saved}
    )


def auto_available(pack, scene, choice):
    """Apply the exact same acceptance gates as a real Auto request."""
    try:
        resolve(pack, scene, "auto", automatic=choice)
    except ValueError:
        return False
    return True
