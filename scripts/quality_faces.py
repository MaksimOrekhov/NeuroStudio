"""Offline YuNet CPU adapter. Input is a downsampled PNG on stdin."""
import hashlib
import json
from pathlib import Path
import sys

def detect(image, model):
    import cv2 as cv
    cv.setNumThreads(1)
    cv.ocl.setUseOpenCL(False)
    detector = cv.FaceDetectorYN.create(str(model), "", (320, 320), .45, .35)
    hits = []
    for size in (320, 480, 640, 960):
        scale = size / max(image.shape[:2])
        view = cv.resize(image, None, fx=scale, fy=scale)
        h, w = view.shape[:2]
        detector.setInputSize((w, h))
        faces = detector.detect(view)[1]
        if faces is None:
            continue
        for face in faces:
            x, y, a, b = face[:4] / [w, h, w, h]
            hits.append((float(face[-1]), ("scale", size), x, y, a, b))
    # Dark backgrounds can conceal a second, much larger face. Only surface
    # low-confidence hits corroborated by contrast and rotation as a warning.
    if image.mean() < 100 and image.shape[0] > image.shape[1]:
        h,w = image.shape[:2]
        for channel, angle in ((0,-20),(0,0),(0,20),(1,-20),(1,0),(1,20)):
            center = (w/2, h/4)
            matrix = cv.getRotationMatrix2D(center,angle,.72)
            view = cv.warpAffine(image[:,:,channel],matrix,(w,h))
            detector.setInputSize((w,h))
            candidates = detector.detect(cv.cvtColor(view,cv.COLOR_GRAY2BGR))[1]
            if candidates is None:
                continue
            for f in candidates:
                x,y,a,b = map(float, f[:4])
                cx,cy = cv.invertAffineTransform(matrix) @ [x+a/2,y+b/2,1]
                if a/w > .18 and cy/h < .32 and f[-1] > (.60 if channel else .50):
                    hits.append((float(f[-1]), ("channel", channel, angle),
                                 (cx-a/1.44)/w, (cy-b/1.44)/h, a/.72/w, b/.72/h))
    return group_hits(hits)


def group_hits(hits):
    groups = []
    for confidence, view, x, y, w, h in sorted(hits, reverse=True):
        enhanced = view[0] == "channel"
        for g in groups:
            dx = abs(x + w/2 - g["x"] - g["w"]/2)
            dy = abs(y + h/2 - g["y"] - g["h"]/2)
            if dx < .38 * min(w, g["w"]) and dy < .38 * min(h, g["h"]):
                if confidence >= .72 or enhanced:
                    g["votes"].add(view)
                break
        else:
            if confidence >= .80 or enhanced:
                groups.append(dict(x=x,y=y,w=w,h=h,confidence=confidence,votes={view}))
    # A weaker, touching detection can be a lock of hair. Retain the box
    # for human inspection, but do not count it as a definite duplicate.
    result = []
    for g in groups:
        if len(g["votes"]) < 2:
            continue
        face = dict(g, votes=len(g["votes"]))
        for other in result:
            if other.get("uncertain") or face["confidence"] >= .87 or face["votes"] >= 4:
                continue
            if all(.65 < face[k]/other[k] < 1.5 for k in ("w","h")) and all(
                abs(face[p]+face[k]/2-other[p]-other[k]/2) < max(face[k],other[k])
                for p,k in (("x","w"),("y","h"))
            ):
                face["uncertain"] = True
                break
        result.append(face)
    return result

if __name__ == "__main__":
    import cv2 as cv
    import numpy as np
    path = Path(sys.argv[1])
    if hashlib.sha256(path.read_bytes()).hexdigest() != "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4":
        raise ValueError("Unexpected YuNet model")
    frame = cv.imdecode(np.frombuffer(sys.stdin.buffer.read(), np.uint8), cv.IMREAD_COLOR)
    print(json.dumps(detect(frame, path)))
