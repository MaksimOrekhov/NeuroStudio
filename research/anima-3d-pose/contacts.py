"""Check prescribed loads, including a frictionless vertical wall, in rig units."""
import numpy as np
from scipy.optimize import linprog
from scipy.spatial import ConvexHull


def plane_warning(category, side, gaps, loads):
    if category == "floor" and "hand"+side in loads:
        if abs(gaps["hand"+side]) > 0.12:
            return "palm gap " + side
    if category == "kneeling":
        if "foot"+side in loads and abs(gaps["foot"+side]) > 0.12:
            return "foot gap " + side
        if "knee"+side in loads and abs(gaps["knee"+side]) > 0.15:
            return "knee gap " + side


def wall_balance(sole, back, center, mu=0.4):
    """Minimum horizontal thrust / body weight. Torques about the floor origin.

    Normal force and two tangential components per floor vertex, +Z thrust
    on the back. Inscribed friction diamond. COP must stay 0.05 inside
    the same ground polygon as the freestanding test. No adhesive forces.
    """
    if len(sole) < 3 or not len(back):
        return None
    hull = ConvexHull(sole[:, [0, 2]])
    floor = sole[hull.vertices].copy()
    floor[:, 1] = 0
    count = len(floor)
    pos = np.vstack((floor.repeat(3, axis=0), back))
    force = np.vstack((np.tile(np.eye(3), (count, 1)), np.tile([0, 0, 1], (len(back), 1))))
    # Weight is unit vertical downward at center.
    A = np.hstack((force, np.cross(pos, force))).T
    b = np.r_[0, 1, 0, -center[2], 0, center[0]]
    friction = np.kron(np.eye(count), [[x,-mu,z] for x in (-1,1) for z in (-1,1)])
    polygon = hull.equations
    cop = np.zeros((len(polygon), len(pos)))
    cop[:, 1:3*count:3] = polygon[:, :2] @ floor[:, [0,2]].T
    cost = np.r_[np.zeros(count*3),np.ones(len(back))]
    result = linprog(cost, np.vstack((np.pad(friction, ((0,0),(0,len(back)))),cop)),
                     np.r_[np.zeros(4*count),-polygon[:,2]-.05], A,b,
                     bounds=[(None,None),(0,None),(None,None)]*count+[(0,None)]*len(back))
    if not result.success or result.fun <= 0 or np.max(np.abs(A @ result.x-b)) > 1e-6:
        return None
    return dict(thrust=float(result.fun), friction=mu, residual=float(np.max(np.abs(A @ result.x-b))),
                wallHeight=float(np.dot(result.x[count*3:],back[:,1])/result.fun))
