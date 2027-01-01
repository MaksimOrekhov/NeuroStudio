"""Audit an isolated NeuroStudio quality experiment. No network or GPU required."""
import argparse
import csv
import hashlib
import json
import struct
from pathlib import Path


def load(path):
    return json.loads(path.read_bytes())


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def check_graph(graph, history, prompt_id, label):
    prompt = history["prompt"]
    require(prompt[1] == prompt_id, label + " prompt ID")
    executed = prompt[2]
    for node in executed.values():
        node.pop("is_changed", None)
    require(executed == graph, label + " graph")
    status = history["status"]
    require(status["completed"] and status["status_str"] == "success", label + " incomplete")
    samplers = [n for n in graph.values() if n["class_type"] == "KSampler"]
    require(len(samplers) == 1, label + " sampler count")
    return samplers[0]["inputs"]["seed"]


def check_experiment(root):
    prompts = set()
    jobs = set()
    with (root / "experiments.csv").open(encoding="utf-8-sig", newline="") as stream:
        for index, row in enumerate(csv.DictReader(stream), 1):
            name = row["id"]
            require(name not in jobs and name not in ("", ".", "..") and Path(name).name == name,
                    "invalid job ID")
            jobs.add(name)
            folder = root / "ledger" / name
            pid = load(folder / "id.json")
            require(pid and pid not in prompts and pid == row["promptId"], name + " duplicate ID")
            prompts.add(pid)
            job = load(folder / "job.json")
            require(name == job["id"] and job["index"] == int(row["index"]) == index,
                    name + " job order")
            seed = check_graph(load(folder / "graph.json"), load(folder / "history.json"), pid, name)
            require(str(seed) == row["seed"], name + " seed")
            image = folder / "image.png"
            require(digest(image) == row["sha256"], name + " image checksum")
            with image.open("rb") as stream:
                header = stream.read(24)
            require(header[:8] == b"\x89PNG\r\n\x1a\n" and header[12:16] == b"IHDR",
                    name + " PNG header")
            require(struct.unpack(">II", header[16:]) == (int(row["width"]), int(row["height"])),
                    name + " dimensions")
    require(jobs and jobs == {p.name for p in (root / "ledger").iterdir() if p.is_dir()},
            "ledger coverage")
    return len(jobs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    print("Verified jobs", check_experiment(parser.parse_args().root))
