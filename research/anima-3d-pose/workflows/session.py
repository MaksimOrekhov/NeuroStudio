"""Single local ComfyUI job with an exclusive submission marker. No CLI."""

import json
import time
import urllib.request
from pathlib import Path

from .pair import require, verify


class Session:
    def __init__(self, port, folder):
        self.base = f"http://127.0.0.1:{port}/"
        self.folder = Path(folder)
        self.client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def api(self, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        with self.client.open(self.base + path, data=data, timeout=60) as response:
            return json.load(response)

    def submit_once(self, label, graph, trace):
        require(not any(self.api("queue").values()), "busy queue")
        offset = trace.stat().st_size
        with (self.folder / (label + ".sent")).open("x") as marker:
            marker.write(str(time.time()))
        reply = self.api("prompt", {"prompt": graph})
        require(not reply.get("node_errors"), str(reply))
        pid = reply["prompt_id"]
        for _ in range(600):
            history = self.api("history/" + pid).get(pid)
            if history:
                break
            time.sleep(1)
        require(
            history and history["status"]["status_str"] == "success",
            "inspect local server log",
        )
        actual = history["prompt"][2]
        (self.folder / (label + "-executed.json")).write_text(
            json.dumps(actual, indent=2), "utf8"
        )
        verify(graph, actual)
        messages = history["status"]["messages"]
        seconds = (messages[-1][1]["timestamp"] - messages[0][1]["timestamp"]) / 1000
        with trace.open("rb") as stream:
            stream.seek(offset)
            records = [json.loads(line) for line in stream]
        return history["outputs"], {
            "seconds": seconds,
            "trace": records,
            "prompt_id": pid,
        }
