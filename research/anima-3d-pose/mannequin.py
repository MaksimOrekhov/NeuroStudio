"""Display shell only. Coordinates in MakeHuman decimetres."""

import numpy as np
from scipy.spatial.transform import Rotation
from rendering import fit_frame


def camera(mesh, view, size, frame):
    az, el = view["angles"]
    rot = Rotation.from_euler("yx", [az, el], degrees=True).as_matrix()
    projected = mesh @ rot.T
    scale, offset = fit_frame(np.ptp(projected, axis=0), *size, view["scale"], frame)
    center = (projected.max(0) + projected.min(0)) / 2
    center[:2] += np.array([size[0] / 2 - offset[0], offset[1] - size[1] / 2]) / scale
    return dict(
        rotation=rot.tolist(),
        target=(center @ rot).tolist(),
        span=max(size) / scale,
        size=size,
    )


def shell(mesh, collar=False):
    from rig import A, N, f, v

    rest = v[:N]
    x, y, z = rest.T
    # Diffuse local contour detail into a continuous suit without moving the rig.
    surface = mesh.copy()
    bodice = (
        np.clip((1.48 - abs(x)) * 4, 0, 1)
        * np.clip((z - 0.25) * 3, 0, 1)
        * np.clip(5.1 - y, 0, 1)
        * np.clip(y - 1.6, 0, 1)
    )
    hips = np.clip((1.3 - abs(x)) * 3, 0, 1) * np.clip(1 - abs(y + 0.14), 0, 1)
    # Implicit area-normalized diffusion avoids spikes at dense topology.
    from scipy.sparse import diags, eye
    from scipy.sparse.linalg import spsolve

    a, b, c = rest[f].transpose(1, 0, 2)
    area = np.bincount(
        f.ravel(), np.repeat(np.linalg.norm(np.cross(b - a, c - a), axis=1) / 6, 3)
    )
    strength = np.maximum(0.24 * bodice, 0.055 * hips)
    system = eye(N, format="csr") + diags(strength / area) @ (eye(N) - A)
    for _ in range(2):
        surface = spsolve(system, surface)
    surface += 0.28 * (A @ surface - surface)
    # Recover the posed skull frame, including global roll and support corrections.
    skull = y > 6.65
    a, b = rest[skull], mesh[skull]
    rot = Rotation.align_vectors(b - b.mean(0), a - a.mean(0))[0].as_matrix()

    def world(p):
        return (p - a.mean(0)) @ rot.T + b.mean(0)

    # Cut a single neck loop and loft a tapered, featureless oval from it.
    faces = f[(y[f] < 5.54).all(1)].tolist()
    edges = {(i, j) for tri in faces for i, j in zip(tri, tri[1:] + tri[:1])}
    border = {i: j for i, j in edges if (j, i) not in edges}
    loop = [min(border)]
    while border[loop[-1]] != loop[0]:
        loop.append(border[loop[-1]])
    assert len(loop) == len(border) == 48
    n = len(loop)
    angle = np.unwrap(np.arctan2(rest[loop, 2] - 0.26, rest[loop, 0]))
    t = np.arange(n) * np.sign(angle[-1] - angle[0]) * 2 * np.pi / n
    t += np.mean(angle - t)
    c = np.cos(t)
    s = np.sin(t)
    base = surface[loop]
    rings = [surface]

    def ring(coords):
        nonlocal loop
        start = sum(map(len, rings))
        nxt = list(range(start, start + n))
        for k in range(n):
            faces.append([loop[k], loop[k - 1], nxt[k - 1], nxt[k]])
        loop = nxt
        rings.append(coords)

    def oval(h, w, d, front):
        return world(np.c_[w * c, np.full(n, h), front + d * s])

    neck = oval(5.77, 0.423, 0.43, 0.305)
    for u, r in (
        (0.22, 1),
        (0.48, 1),
        (0.53, 1.035),
        (0.63, 1.035),
        (0.67, 1),
        (0.8, 1),
    ):
        line = base * (1 - u) + neck * u
        ring(line.mean(0) + (line - line.mean(0)) * (r if collar else 1))
    for params in [
        (5.79, 0.415, 0.43, 0.32),
        (5.85, 0.424, 0.51, 0.405),
        (5.93, 0.486, 0.675, 0.505),
        (6.12, 0.572, 0.788, 0.52),
        (6.4, 0.677, 0.887, 0.5),
        (6.73, 0.744, 0.938, 0.46),
        (7.02, 0.739, 0.882, 0.436),
        (7.30, 0.65, 0.748, 0.416),
        (7.52, 0.484, 0.544, 0.4),
        (7.67, 0.262, 0.29, 0.39),
        (7.715, 0.103, 0.112, 0.39),
    ]:
        ring(oval(*params))
    tip = sum(map(len, rings))
    for k in range(n):
        faces.append([loop[k], loop[k - 1], tip])
    vertices = np.vstack([*rings, world([[0, 7.724, 0.39]])])
    used = np.unique([i for face in faces for i in face])
    index = dict(zip(used.tolist(), range(len(used))))
    return vertices[used].tolist(), [[index[i] for i in face] for face in faces]
