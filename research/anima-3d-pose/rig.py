"""Pose CC0 MakeHuman mesh with hierarchical transforms. Coordinates Y up, Z forward."""

import hashlib
import json
import os
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

d = Path(os.environ["MAKEHUMAN_DATA"])
for path, digest in json.loads(
    (Path(__file__).parent / "config/assets.json").read_text()
).items():
    if hashlib.sha256((d / path).read_bytes()).hexdigest() != digest:
        raise ValueError(path)


def read(p):
    return json.loads((d / p).read_text("utf8"))


b = read("rigs/default.mhskel")
w = read("rigs/default_weights.mhw")
v = []
faces = []
body = False
for row in (d / "3dobjs/base.obj").read_text().splitlines():
    if row.startswith("v "):
        v.append(row.split()[1:4])
    if row.startswith("g "):
        body = row.strip() == "g body"
    if body and row.startswith("f "):
        f = [int(t.split("/")[0]) - 1 for t in row.split()[1:]]
        for i in range(2, len(f)):
            faces.append([f[0], f[i - 1], f[i]])
v = np.array(v, float)
f = np.array(faces)
for skin in ["african", "asian", "caucasian"]:
    path = d / "targets/macrodetails" / (skin + "-female-young.target")
    a = np.loadtxt(path)
    v[a[:, 0].astype(int)] += a[:, 1:] / 3
bones = b["bones"]


def point(k, part="head"):
    return v[b["joints"][bones[k][part]]].mean(0)


names = list(bones)
N = f.max() + 1
weights = np.zeros((N, len(names)))
for j, k in enumerate(names):
    for i, wt in w["weights"].get(k, []):
        if i < N:
            weights[i, j] = wt

assert N == 13380 and len(f) == 26756 and weights.sum(1).min() > 0.95


def unit(vec):
    return np.array(vec) / np.linalg.norm(vec, axis=-1, keepdims=True)


def frame(u, t):
    x = unit(u)
    z = unit(np.cross(x, t))
    return np.array([x, np.cross(z, x), z]).T


def rot(axis, angle):
    return Rotation.from_euler(axis, angle, degrees=True).as_matrix()


def X(a):
    return rot("x", a)


def Y(a):
    return rot("y", a)


def Z(a):
    return rot("z", a)


I = X(0)


class Pose:
    def __init__(self):
        self.r = {}
        self.head = {}
        self.mat = {}

    def bone(self, k):
        if k not in self.mat:
            par = bones[k]["parent"]
            p, t = self.bone(par) if par else (I, np.zeros(3))
            h = point(k)
            self.head[k] = p @ h + t
            r = self.r.get(k, p)
            self.mat[k] = (r, self.head[k] - r @ h)
        return self.mat[k]

    def at(self, k):
        self.bone(k)
        return self.head[k]

    def spine(self, lean, turn, tilt):
        for i in range(5):
            self.r["spine0" + str(5 - i)] = X(lean * (0.68 + 0.08 * i))
        for i in range(4):
            self.r[["neck01", "neck02", "neck03", "head"][i]] = (
                X(lean * (1 - (i + 1) * 0.18))
                @ Y(turn * (i + 1) / 4)
                @ Z(tilt * (i + 1) / 4)
            )

    def leg(self, s, a, b, yaw=0, pitch=0):
        side = "." + s
        for k, n, target in [("upperleg", "lowerleg01", a), ("lowerleg", "foot", b)]:
            r = (
                frame(target, Y(yaw)[:, 0])
                @ frame(point(n + side) - point(k + "01" + side), [1, 0, 0]).T
            )
            for j in ["01", "02"]:
                self.r[k + j + side] = r
        self.r["foot" + side] = Y(yaw) @ X(pitch)

    def arm(self, s, upper, lower, hand, thumb):
        """Set world directions. Only twist is distributed over the two forearm bones."""
        side = "." + s
        U, L, W = [point(n + side) for n in ("upperarm01", "lowerarm01", "wrist")]
        A = frame(upper, lower) @ frame(L - U, W - L).T
        B = frame(lower, upper) @ frame(W - L, L - U).T
        H = (
            frame(hand, thumb)
            @ frame(
                point("finger3-1" + side) - W,
                point("finger2-1" + side) - point("finger5-1" + side),
            ).T
        )
        mid = Rotation.from_matrix(H @ B.T).as_rotvec()
        axis = unit(lower)
        mid = axis * (mid @ axis)
        self.r.update(
            {
                "upperarm01" + side: A,
                "upperarm02" + side: A,
                "lowerarm01" + side: B,
                "lowerarm02" + side: Rotation.from_rotvec(0.57 * mid).as_matrix() @ B,
                "wrist" + side: H,
            }
        )

    def skin(self):
        """Dual quaternion skinning with hemisphere correction and a linear component."""
        R, T = map(np.array, zip(*(self.bone(k) for k in names)))
        # Dual quaternion blending with hemisphere correction and a linear component near joints.
        q = Rotation.from_matrix(R).as_quat()
        a = q[:, :3]
        b = q[:, 3:]
        dual = 0.5 * np.c_[T * b + np.cross(T, a), -(T * a).sum(1)]
        ind, j = np.nonzero(weights)
        w = weights / weights.sum(1, keepdims=True)
        W = w.copy()
        W[ind, j] *= np.where((q[w.argmax(1)[ind]] * q[j]).sum(1) < 0, -1, 1)
        rq = W @ q
        norm = np.linalg.norm(rq, axis=1, keepdims=True)
        rq /= norm
        a, b = rq[:, :3], rq[:, 3:]
        dq = W @ dual / norm
        t = 2 * (b * dq[:, :3] - dq[:, 3:] * a + np.cross(a, dq[:, :3]))
        base = v[:N]
        dqs = base + 2 * np.cross(a, np.cross(a, base) + b * base) + t
        lin = (
            np.einsum("ijk,ik->ij", (w @ R.reshape(-1, 9)).reshape(-1, 3, 3), base)
            + w @ T
        )
        return dqs * 0.55 + lin * 0.45


def hits(m):
    """Find strict edge/triangle crossings between faces without shared vertices."""
    a = m[f]
    c = a.mean(1)
    r = np.linalg.norm(a - c[:, None], axis=-1).max(1)
    buckets = np.floor(np.log2(np.maximum(r, 1e-6))).astype(int)
    groups = [np.where(buckets == i)[0] for i in np.unique(buckets)]
    pairs = []
    for i, h in enumerate(groups):
        for j, g in enumerate(groups[: i + 1]):
            a1 = cKDTree(c[h]).sparse_distance_matrix(
                cKDTree(c[g]), r[h].max() + r[g].max(), output_type="ndarray"
            )
            x, y = h[a1["i"]], g[a1["j"]]
            keep = (a1["v"] < r[x] + r[y]) & ((i != j) | (x < y))
            pairs.append(np.array([x[keep], y[keep]]))
    x, y = np.hstack(pairs)
    keep = ~(f[x, :, None] == f[y, None, :]).any((1, 2))
    x, y = x[keep], y[keep]

    def dot(a, b):
        return (a * b).sum(1)

    def test(x, y):
        o, A, B = a[y].transpose(1, 0, 2)
        u, v = A - o, B - o
        result = np.zeros(len(x), bool)
        for j in range(3):
            D = a[x, (j + 1) % 3] - a[x, j]
            h = np.cross(D, v)
            det = dot(u, h)
            inv = 1 / np.where(np.abs(det) < 1e-10, np.inf, det)
            t = a[x, j] - o
            q = np.cross(t, u)
            p = dot(t, h) * inv
            s = dot(D, q) * inv
            l = dot(v, q) * inv
            result |= (p > 0) & (s > 0) & (p + s < 1) & (l > 0) & (l < 1)
        return result

    keep = test(x, y) | test(y, x)
    print("pairs", keep.sum(), end=" ")
    return np.unique(f[np.r_[x[keep], y[keep]]])


edges = np.r_[f[:, 0:2], f[:, 1:3], f[:, ::2]]
A = csr_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(N, N))
A = A + A.T
A = A.multiply(1 / np.asarray(A.sum(1))).tocsr()


def smooth(m, limit=18):
    """Apply bounded Laplacian fairing only around folds that intersect."""
    for i in range(limit):
        idx = hits(m)
        if not len(idx):
            break
        fac = np.zeros(N)
        fac[idx] = 1
        for _ in range(2):
            fac = np.maximum(fac, 0.92 * (A @ fac))
        for _ in range(7):
            m += 0.58 * fac[:, None] * (A @ m - m)
    if len(idx) and len(hits(m)):
        raise ValueError("unresolved intersection")
    return m


def contact(m):
    """Report minimum vertical hand clearance to projected thigh and shin triangles."""
    for s in [".L", ".R"]:

        def verts(keys, s=s):
            return (
                weights[:, [n.startswith(keys) and n.endswith(s) for n in names]].sum(1)
                > 0.25
            )

        t = m[f[verts(("upperleg", "lowerleg"))[f].all(1)]]
        a, b, c = t.transpose(1, 0, 2)
        u, v = b - a, c - a
        det = u[:, 0] * v[:, 2] - v[:, 0] * u[:, 2]
        for k in ["wrist", "metacarpal", *["finger" + str(h) for h in range(1, 6)]]:
            gap = 5
            for x, y, z in m[verts(k)]:
                dx, dz = x - a[:, 0], z - a[:, 2]
                h = (dx * v[:, 2] - dz * v[:, 0]) / det
                j = (dz * u[:, 0] - dx * u[:, 2]) / det
                keep = (h >= 0) & (j >= 0) & (h + j <= 1)
                if keep.any():
                    gap = min(
                        gap, y - (a[:, 1] + h * u[:, 1] + j * v[:, 1])[keep].max()
                    )
            print(k, round(float(gap), 3), end=" ")
        print()
