"""Build the two historical API graphs locally. No transport."""

import argparse
import json
import re
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ADAPTERS = {"A": "anima_3dpose_6200", "B": "anima_3dpose_outline_7000"}
SEEDS = [3306200700, 3327421581, 3326518063, 3329362419]
MODEL = "v.0.3 ANM Vetehine Crimson Oath.safetensors"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def pair(number, positive):
    require(1 <= number <= 4 and positive.strip(), "pose or positive")
    g = json.loads((ROOT / "workflows/anima-crimson-oath.api.json").read_text("utf8"))
    negative = re.search(
        r'export const ANIMA_NEGATIVE = "([^"]+)"',
        (ROOT / "src/negativePrompt.ts").read_text("utf8"),
    )[1]

    def inp(k):
        return g["90:" + str(k)]["inputs"]

    inp(75)["text"] = negative
    inp(77)["text"] = positive
    inp(78)["unet_name"] = MODEL
    width, height = (1152, 768) if number == 4 else (768, 1152)
    inp(74).update(width=width, height=height)
    del g["91"]
    g["46"]["inputs"]["filename_prefix"] = "pair"
    ks = inp(76)
    ks.update(seed=SEEDS[number - 1], model=["apply", 0])
    require(
        inp(89)["value"] is False
        and inp(79)["value"] == 35
        and inp(86)["value"] == 4
        and inp(74)["batch_size"] == 1,
        "profile",
    )
    for key, source in [(84, 78), (85, 79), (87, 86)]:
        require(
            inp(key)["switch"] == ["90:89", 0]
            and inp(key)["on_false"] == [f"90:{source}", 0],
            "booster path",
        )
    require(
        ks
        == {
            "seed": SEEDS[number - 1],
            "model": ["apply", 0],
            "steps": ["90:85", 0],
            "cfg": ["90:87", 0],
            "positive": ["90:77", 0],
            "negative": ["90:75", 0],
            "latent_image": ["90:74", 0],
            "denoise": 1,
            "sampler_name": "er_sde",
            "scheduler": "simple",
        },
        "sampler",
    )
    require(
        inp(71)["clip_name"] == "animij_s1_txt.safetensors"
        and inp(72)["vae_name"] == "qwen_image_vae.safetensors",
        "loaders",
    )
    result = {}
    for letter, weight in ADAPTERS.items():
        label = ("" if number == 1 else str(number)) + letter
        g["apply"] = node(
            "AnimaLLLiteApply_sdscripts",
            model=["90:84", 0],
            lllite_name=weight + ".safetensors",
            image=["map", 0],
            strength=1.0,
            start_percent=0.0,
            end_percent=1.0,
            preserve_wrapper=True,
        )
        g["map"] = node("LoadImage", image=label + ".png")
        result[letter] = deepcopy(g)
    return result


def verify(expected, executed):
    require(expected == executed, "executed graph differs from plan")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("number", type=int)
    parser.add_argument("positive", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--executed", type=Path)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    for letter, g in pair(args.number, args.positive.read_text("utf8")).items():
        label = str(args.number) + letter
        if args.executed:
            verify(
                g,
                json.loads(
                    (args.executed / (label + "-executed.json")).read_text("utf8")
                ),
            )
        (args.out / (label + ".json")).write_text(json.dumps(g, indent=2), "utf8")
