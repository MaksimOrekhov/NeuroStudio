"""NS-094. Stage directions in MakeHuman coordinates, centimetres / 10."""
from copy import deepcopy
from art_review import collection
from studio import validate

def arm(x,y,z,dx,dy,dz,side=1,pole=None,thumb=None):
    return dict(target=[side*x,y,z],pole=pole or [side,-1,-.38],hand=[side*dx,dy,dz],thumb=thumb or [-side,.2,.3],exact_lengths=True)

def expand():
    pack=collection()
    pack["version"]=5
    def from_pose(i):return deepcopy(pack["poses"][i-1])
    def hand(i,k):return from_pose(i)["skeleton"]["arms"][k]
    def opposite(a):
        b=deepcopy(a)
        for k,v in b.items():
            if isinstance(v,list):v[0]*=-1
        return b
    hip=arm(1.95,1.42,.65,-.42,-.49,1,-1,[-1,0,-.8],[0,1,.25])
    neck=hand(12,"R")
    hair=hand(1,"R")
    low=hand(12,"L")
    up=dict(upper=[.74,1,.05],lower=[-.21,1,.16],hand=[-.33,1,.21],thumb=[-.2,0,1])
    sweep=dict(upper=[1,-.66,-.13],lower=[1,-.19,.47],hand=[1,-.33,.16],thumb=[0,1,.3])
    cheek=arm(1.58,4.94,1.77,-.45,1,-.23,-1)
    brow=arm(1.74,7.16,1.56,-.92,.17,.1,-1,[-1,0,1],[0,-1,.2])
    def add(i,name,spine,l,r,hands,angles,cat=None,legs=None,legtext=None):
        p=from_pose(i)
        cfg=p["skeleton"]
        cfg.pop("finger_angles",None)
        cfg.update(spine=spine,arms={"L":l or hand(i,"L"),"R":r or hand(i,"R")})
        if legs:cfg["legs"].update(legs)
        p.update(id=name.lower().replace(" ","-"),name=name,category=cat or p["category"],hands=hands,legs=legtext or p["legs"],
            head="Turned to follow the gesture" if abs(spine[3])>15 else "Nearly frontal",torso="Soft twist",gesture=hands,
            revision=1,trials=[],risks=["Check gesture, support and silhouette"],status="experimental",description=name+", "+hands)
        p.update(family=p["category"],tags=[p["category"],name],support=cfg["support"]["mode"])
        cfg["support"]["contacts"]=p["support"]
        for v,a in zip(p["views"],angles,strict=True):
            v.update(angles=list(a),status="experimental")
        pack["poses"].append(p)
        return cfg
    add(1,"Curtain Call",[2,-10,5,21,-4],sweep,hip,"L sweeps outward, R at waist",[(16,3),(-20,6),(47,9)])
    add(12,"Morning Stretch",[-6,8,-9,-18,-11],up,hand(3,"R"),"L reaches skyward, R at waist",[(-18,1),(24,2),(-58,7)],"standing")
    add(1,"Quiet Resolve",[1,6,-5,-22,4],opposite(hip),hand(3,"R"),"Hands framing the waist",[(8,7),(-27,1),(31,12)])
    add(5,"Last Light",[0,10,19,34,13],opposite(cheek),opposite(low),"L raised palm, R trailing",[(-29,4),(12,2),(-62,8)])
    add(12,"First Snow",[-3,-12,7,9,13],opposite(neck),opposite(sweep),"L to collar, R open wide",[(4,9),(-26,5),(36,2)],"standing")
    add(1,"Afterglow",[0,-6,4,0,4],up,hair,"R behind head, L stretching upward",[(17,2),(-24,4),(62,8)])
    add(9,"Into The Wind",[9,-14,6,9,4],sweep,hand(9,"R"),"R swinging forward, L balances stride",[(-19,4),(-42,15),(-75,5)])
    add(9,"Sprinter",[16,9,0,5,0],dict(upper=[.32,-1,.78],lower=[-.54,.74,1],hand=[-.22,.44,1],thumb=[0,1,-.1]),dict(upper=[-.4,-1,-1],lower=[-.25,-1,.16],hand=[0,-1,.4],thumb=[0,0,1]),"L leading, R pulled behind",[(56,3),(-22,8),(85,0)])
    add(10,"Balcony",[5,-18,-15,-6,9],None,opposite(sweep),"L supporting, R gesturing",[(23,9),(-26,12),(67,4)],legs={"R":[[-.09,-.232,1],[-.27,-1,.46],-16,37]},legtext="Right ankle forward")
    add(2,"Invitation",[4,4,-9,21,5],None,opposite(sweep),"L supports, R invites",[(18,12),(-26,8),(51,11)])
    add(10,"Windblown",[5,-18,-15,-6,9],None,brow,"L braced, R shades eyes",[(-29,7),(14,17),(-62,9)],legs={"L":[[.05,-.09,1],[.12,-1,.43],10,40]},legtext="Both toes pointed forward")
    add(6,"Side Saddle",[-34,0,0,28,9],None,None,"Palms behind",[(21,18),(-31,11),(64,22)],legs={"L":[[.4,.74,1],[.1,-.76,1],23,-18],"R":[[-.16,.11,1],[.1,-.145,1],-9,-45]},legtext="L knee raised, R straight")
    add(6,"Rest Stop",[-34,0,0,-9,-5],None,None,"Palms supporting",[(5,19),(45,7),(-52,12)],legs={"L":[[.18,.88,1],[.13,-1,1],10,-22],"R":[[-.17,.69,1],[-.16,-.87,1],-18,-18]},legtext="Both knees raised")
    add(6,"Sand Dune",[-34,0,0,16,6],None,opposite(sweep),"L supporting, R reaches outward",[(-21,18),(43,9),(-58,17)],legs={"L":[[.62,.12,1],[.3,-.17,1],22,-40],"R":[[-.08,.32,1],[.16,-.37,1],-11,-29]},legtext="Legs open obliquely")
    add(3,"Water Music",[-3,5,4,12,6],dict(upper=[.22,-1,.19],lower=[.24,.47,1],hand=[.12,.24,1],thumb=[-.9,.2,.1]),dict(upper=[-.19,-1,.32],lower=[-.07,.31,1],hand=[.21,.06,1],thumb=[1,.25,.1]),"Both hands suspended over water",[(27,11),(-19,15),(68,0)])
    add(3,"Watchtower",[-5,26,5,73,-4],up,hip,"L raised, R waist",[(-57,6),(-133,12),(-26,4)])
    add(3,"Held Breath",[9,-14,7,-24,8],arm(1.7,4.81,2.14,-.27,1,-.2),opposite(low),"L raised, R lowered",[(16,13),(54,3),(-19,19)])
    add(3,"Reaching Out",[12,0,-6,12,-5],sweep,opposite(low),"L reaching sideways, R to thigh",[(24,11),(-11,14),(51,6)],legs={"L":[[.09,.09,1],[.14,-1,-.1],15,0]},legtext="Half kneel, left foot planted")
    add(11,"Siesta",[-4,-4,3,-23,4],None,opposite(sweep),"L over waist, R resting outward",[(74,66),(-76,52),(52,38)],legs={"L":[[.2,-1,.05],[.16,-1,-.1],10,52]},legtext="Legs stretched apart")
    add(11,"Cloud Study",[-4,-4,3,14,2],opposite(cheek),None,"L near cheek, R overhead",[(70,45),(-63,62),(93,34)],legs={"R":[[-.27,-1,1.02],[-.13,-1,-1.23],-12,65]},legtext="Both knees lifted")
    add(8,"Poolside",[76,0,0,16,2],None,None,"Resting on forearms",[(-62,22),(68,14),(85,6)],legs={"L":[[.11,-.08,-1],[.05,1,-.37],10,66],"R":[[-.11,-.09,-1],[-.12,.64,-1],-9,90]},legtext="Heels raised at different heights")
    add(7,"Doorway",[-12,-7,11,26,-3],hand(1,"L"),opposite(sweep),"L trailing, R stretched sideways",[(-18,1),(22,7),(54,4)])
    add(7,"Rain Check",[-12,-7,11,26,-3],opposite(cheek),None,"L palm near face, R folded",[(-11,7),(23,3),(55,12)],legs={"L":[[.09,-1,.3],[.03,-1,.1],8,0]},legtext="Feet apart")
    add(7,"Street Light",[-12,-7,11,26,-3],up,opposite(low),"L arm up, R hanging loose",[(8,1),(-36,4),(43,7)])
    add(7,"Slow Farewell",[-12,-7,11,26,-3],sweep,neck,"L sweeping out, R at neck",[(29,3),(-17,8),(57,14)],legs={"L":[[.26,-1,.37],[.27,-1,-.04],13,6]},legtext="Open stance")
    add(12,"Scent Of Spring",[-6,21,-10,-14,15],opposite(cheek),neck,"L beside cheek, R near collarbone",[(11,5),(26,16),(55,3)])
    add(12,"Silent Wish",[0,-6,4,-12,4],opposite(neck),hair,"L at collar, R lifting hair",[(-9,6),(-39,2),(22,12)])
    add(12,"Under The Moon",[-6,21,-10,-14,15],opposite(hip),arm(1.48,4.78,1.98,-.6,.68,-.44,-1,thumb=[0,.7,-.6]),"R hand frames face, L by hip",[(13,7),(-26,12),(-53,2)])
    validate(pack)
    return pack
