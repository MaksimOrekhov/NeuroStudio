"""Pose CC0 MakeHuman mesh with hierarchical transforms. Coordinates Y up, Z forward."""
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation
from scipy.spatial import cKDTree
from scipy.sparse import csr_matrix
import json
import subprocess
from PIL import Image
d = Path('mh/makehuman/data')

def read(p):
    return json.loads((d / p).read_text('utf8'))
b = read('rigs/default.mhskel')
w = read('rigs/default_weights.mhw')
v = []
faces = []
body = False
for row in (d / '3dobjs/base.obj').read_text().splitlines():
    if row.startswith('v '):
        v.append(row.split()[1:4])
    if row.startswith('g '):
        body = row.strip() == 'g body'
    if body and row.startswith('f '):
        f = [int(t.split('/')[0]) - 1 for t in row.split()[1:]]
        for i in range(2, len(f)):
            faces.append([f[0], f[i - 1], f[i]])
v = np.array(v, float)
f = np.array(faces)
for skin in ['african', 'asian', 'caucasian']:
    path = d / 'targets/macrodetails' / (skin + '-female-young.target')
    a = np.loadtxt(path)
    v[a[:, 0].astype(int)] += a[:, 1:] / 3
bones = b['bones']

def point(k, part='head'):
    return v[b['joints'][bones[k][part]]].mean(0)
names = list(bones)
N = f.max() + 1
weights = np.zeros((N, len(names)))
for j, k in enumerate(names):
    for i, wt in w['weights'].get(k, []):
        if i < N:
            weights[i, j] = wt
assert N == 13380 and len(f) == 26756 and (weights.sum(1).min() > 0.95)

def unit(vec):
    return np.array(vec) / np.linalg.norm(vec, axis=-1, keepdims=True)

def frame(u, t):
    x = unit(u)
    z = unit(np.cross(x, t))
    return np.array([x, np.cross(z, x), z]).T

def rot(axis, angle):
    return Rotation.from_euler(axis, angle, degrees=True).as_matrix()

def X(a):
    return rot('x', a)

def Y(a):
    return rot('y', a)

def Z(a):
    return rot('z', a)
I = X(0)

class Pose:

    def __init__(self):
        self.r = {}
        self.head = {}
        self.mat = {}

    def bone(self, k):
        if k not in self.mat:
            par = bones[k]['parent']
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
            self.r['spine0' + str(5 - i)] = X(lean * (0.68 + 0.08 * i))
        for i in range(4):
            self.r[['neck01', 'neck02', 'neck03', 'head'][i]] = X(lean * (1 - (i + 1) * 0.18)) @ Y(turn * (i + 1) / 4) @ Z(tilt * (i + 1) / 4)

    def leg(self, s, a, b, yaw=0, pitch=0):
        side = '.' + s
        for k, n, target in [('upperleg', 'lowerleg01', a), ('lowerleg', 'foot', b)]:
            r = frame(target, Y(yaw)[:, 0]) @ frame(point(n + side) - point(k + '01' + side), [1, 0, 0]).T
            for j in ['01', '02']:
                self.r[k + j + side] = r
        self.r['foot' + side] = Y(yaw) @ X(pitch)

    def arm(self, s, upper, lower, hand, thumb):
        """Set world directions. Only twist is distributed over the two forearm bones."""
        side = '.' + s
        U, L, W = [point(n + side) for n in ('upperarm01', 'lowerarm01', 'wrist')]
        A = frame(upper, lower) @ frame(L - U, W - L).T
        B = frame(lower, upper) @ frame(W - L, L - U).T
        H = frame(hand, thumb) @ frame(point('finger3-1' + side) - W, point('finger2-1' + side) - point('finger5-1' + side)).T
        mid = Rotation.from_matrix(H @ B.T).as_rotvec()
        axis = unit(lower)
        mid = axis * (mid @ axis)
        self.r.update({'upperarm01' + side: A, 'upperarm02' + side: A, 'lowerarm01' + side: B, 'lowerarm02' + side: Rotation.from_rotvec(0.57 * mid).as_matrix() @ B, 'wrist' + side: H})

    def skin(self):
        """Dual quaternion skinning with hemisphere correction and a linear component."""
        R, T = map(np.array, zip(*(self.bone(k) for k in names)))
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
        a, b = (rq[:, :3], rq[:, 3:])
        dq = W @ dual / norm
        t = 2 * (b * dq[:, :3] - dq[:, 3:] * a + np.cross(a, dq[:, :3]))
        base = v[:N]
        dqs = base + 2 * np.cross(a, np.cross(a, base) + b * base) + t
        lin = np.einsum('ijk,ik->ij', (w @ R.reshape(-1, 9)).reshape(-1, 3, 3), base) + w @ T
        return dqs * 0.55 + lin * 0.45

def pose(n):
    p = Pose()
    if n == 1:
        p.spine(1, -14, -6)
        p.leg('L', [0.051, -1, 0.26], [0.074, -1, -0.13], 8)
        p.leg('R', [-0.204, -1, 0.19], [-0.117, -1, -0.025], -18)
        p.arm('L', [0.31, -1, -0.11], [0.047, -1, 0.29], [0.03, -1, 0.32], [0, 0, 1])
        p.arm('R', [-0.82, -0.39, 0.45], [0.035, 0.93, 0.35], [0.38, 0.83, 0.03], [1, -0.4, -0.17])
        return (p, 14, 2)
    if n == 2:
        p.spine(5, 26, 4)
        p.leg('L', [0.13, -0.109, 1], [0.12, -1, 0.28], 11)
        p.leg('R', [-0.075, -0.075, 1], [-0.06, -1, -0.12], -8)
        p.arm('L', [0.18, -1, 0.29], [-0.34, -0.934, 0.96], [-0.08, -0.225, 1], [-1, 0.35, 0])
        p.arm('R', [-0.16, -1, 0.35], [0.39, -0.906, 0.94], [0.14, -0.22, 1], [1, 0.35, 0])
        return (p, -33, 9)
    p.spine(-51, 44, -4)
    p.leg('L', [0.16, 0.69, 1], [0.1, -0.81, 1], 10, 0)
    p.leg('R', [-0.12, 0.02, 1], [0, -0.095, 1], -12, -48)
    p.arm('L', [0.23, -1, -0.48], [0.34, -1, -0.26], [1, 0.06, -0.31], [0.31, 0.25, 1])
    p.arm('R', [-0.48, -1, 0.1], [-0.22, -1, 0.415], [-0.4, 0.1, 1], [1, 0.31, 0.4])
    return (p, -23, 27)

def hits(m):
    """Find strict edge/triangle crossings between faces without shared vertices."""
    a = m[f]
    c = a.mean(1)
    r = np.linalg.norm(a - c[:, None], axis=-1).max(1)
    buckets = np.floor(np.log2(np.maximum(r, 1e-06))).astype(int)
    groups = [np.where(buckets == i)[0] for i in np.unique(buckets)]
    pairs = []
    for i, h in enumerate(groups):
        for j, g in enumerate(groups[:i + 1]):
            a1 = cKDTree(c[h]).sparse_distance_matrix(cKDTree(c[g]), r[h].max() + r[g].max(), output_type='ndarray')
            x, y = (h[a1['i']], g[a1['j']])
            keep = (a1['v'] < r[x] + r[y]) & ((i != j) | (x < y))
            pairs.append(np.array([x[keep], y[keep]]))
    x, y = np.hstack(pairs)
    keep = ~(f[x, :, None] == f[y, None, :]).any((1, 2))
    x, y = (x[keep], y[keep])

    def dot(a, b):
        return (a * b).sum(1)

    def test(x, y):
        o, A, B = a[y].transpose(1, 0, 2)
        u, v = (A - o, B - o)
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
    print('pairs', keep.sum(), end=' ')
    return np.unique(f[np.r_[x[keep], y[keep]]])
edges = np.r_[f[:, 0:2], f[:, 1:3], f[:, ::2]]
A = csr_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(N, N))
A = A + A.T
A = A.multiply(1 / np.asarray(A.sum(1))).tocsr()

def smooth(m):
    """Apply bounded Laplacian fairing only around folds that intersect."""
    for i in range(6):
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
        raise ValueError('unresolved intersection')
    return m

def contact(m):
    """Report minimum vertical hand clearance to projected thigh and shin triangles."""
    for s in ['.L', '.R']:

        def verts(keys):
            return weights[:, [n.startswith(keys) and n.endswith(s) for n in names]].sum(1) > 0.25
        t = m[f[verts(('upperleg', 'lowerleg'))[f].all(1)]]
        a, b, c = t.transpose(1, 0, 2)
        u, v = (b - a, c - a)
        det = u[:, 0] * v[:, 2] - v[:, 0] * u[:, 2]
        for k in ['wrist', 'metacarpal', *['finger' + str(h) for h in range(1, 6)]]:
            gap = 5
            for x, y, z in m[verts(k)]:
                dx, dz = (x - a[:, 0], z - a[:, 2])
                h = (dx * v[:, 2] - dz * v[:, 0]) / det
                j = (dz * u[:, 0] - dx * u[:, 2]) / det
                keep = (h >= 0) & (j >= 0) & (h + j <= 1)
                if keep.any():
                    gap = min(gap, y - (a[:, 1] + h * u[:, 1] + j * v[:, 1])[keep].max())
            print(k, round(float(gap), 3), end=' ')
        print()

def render(m, az, el, width, height):
    """Orthographic rotation, isotropic fit with margins, smooth area-weighted normals."""
    a = m @ (X(el) @ Y(az)).T
    t = a[f]
    fn = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    ns = np.zeros_like(a)
    for j in range(3):
        np.add.at(ns, f[:, j], fn)
    ns /= np.maximum(1e-08, np.linalg.norm(ns, axis=1, keepdims=True))
    box = np.ptp(a, axis=0)
    sc = min(width / box[0], height / box[1]) * 0.898
    a -= (a.max(0) + a.min(0)) / 2
    a = a * [sc, -sc, sc] + [width / 2, height / 2, 0]
    raw = np.c_[a, ns].astype('f').tobytes() + f.astype('I').tobytes()
    rgb = subprocess.check_output(['node', str(Path(__file__).with_name('raster.cjs')), str(N), str(width), str(height)], input=raw)
    return Image.frombytes('RGB', (width, height), rgb)

def export(n):
    p, az, el = pose(n)
    m = p.skin()
    if n == 3:
        m[:, 1] = np.where(m[:, 1] < -0.87, -1.016 + 0.146 * np.exp((m[:, 1] + 0.87) / 0.146), m[:, 1])
    m = smooth(m)
    if n == 2:
        contact(m)
    folder = Path(f'rebuilt/P{n}')
    folder.mkdir(parents=True, exist_ok=False)
    sheet = Image.new('RGB', (1350, 680))
    for i, (angle, e) in enumerate([(az, el), (0, 0), (-90, 0)]):
        sheet.paste(render(m, angle, e, 450, 680), (450 * i, 0))
    sheet.save(folder / 'angles.png')
    render(m, az, el, 2880, 4352).resize((1440, 2176), Image.Resampling.LANCZOS).save(folder / 'mesh.png')
    with open(folder / 'model.obj', 'w') as stream:
        np.savetxt(stream, m, fmt='v %.6f %.6f %.6f')
        np.savetxt(stream, f + 1, fmt='f %d %d %d')
    (folder / 'joints.json').write_text(json.dumps({k: x.tolist() for k, x in p.head.items()}, indent=2))
    print(folder)
if __name__ == '__main__':
    for n in (1, 2, 3):
        export(n)
