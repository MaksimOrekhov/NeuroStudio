import unittest

import numpy as np
from contacts import plane_warning, wall_balance


class TestLoads(unittest.TestCase):
    def test_outstretched_hand_is_not_a_palm_support(self):
        gaps={"hand.L":0, "hand.R":1.88}
        self.assertIsNone(plane_warning("floor",".R",gaps,["hand.L"]))
        self.assertTrue(plane_warning("floor",".R",gaps,["hand.L","hand.R"]))
        gaps["hand.L"]=.121
        self.assertTrue(plane_warning("floor",".L",gaps,["hand.L"]))

    def test_half_kneel_requires_both_sole_and_opposite_knee(self):
        loads=["foot.L","knee.R"]
        gaps={"knee.L":.53,"knee.R":.01,"foot.L":.01}
        self.assertIsNone(plane_warning("kneeling",".L",gaps,loads))
        self.assertTrue(plane_warning("kneeling",".L",gaps,["knee.L"]))
        gaps.update({"foot.L":.121,"knee.R":.151})
        for side in (".L",".R"):
            self.assertTrue(plane_warning("kneeling",side,gaps,loads))

    def test_wall_supplies_compressive_force_only(self):
        sole=np.array([[x,0.,z] for x in [-1,1] for z in [1,2]])
        wall=np.array([[0,10.,-1]])
        center=np.array([0,5.,0])
        result=wall_balance(sole,wall,center)
        self.assertAlmostEqual(result["thrust"],.105)
        self.assertLess(result["residual"],1e-6)
        self.assertIsNone(wall_balance(sole,wall,center,.1))
        self.assertIsNone(wall_balance(sole,wall[:0],center))
        self.assertIsNone(wall_balance(sole,wall,np.array([0,5.,3.])))
        self.assertIsNone(wall_balance(sole,wall,np.array([2,5.,0.])))
