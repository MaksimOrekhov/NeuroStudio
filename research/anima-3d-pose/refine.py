"""Version six staging. Keep historical inputs and the old twelve ID bindings intact."""
import copy
from expansion import expand
def trial(n,k):
 p=copy.deepcopy(expand()['poses'][n-1])
 c=p['skeleton'];a=c['arms'];b=c['legs'];s=c['spine']
 def arm(side,x,y,z,hand,pole):
  a[side]=dict(target=[x,y,z],pole=pole,hand=hand,thumb=[0,1,.1],exact_lengths=True)
 if n==3:
  s[3]=[76,83][k];a['R']['target']=[-2.08,1.72,-.06];a['R']['hand']=[.12,-.38,1]
 if n==9:
  a['R']['hand']=[.08,-1,.58];a['L']['hand']=[.09,-1,-.28];a['R']['lower']=[.21,-1,.84+k*.24]
 if n==10:b['L'][1][0]=.27+.11*k;b['R'][0][0]=-.22
 if n in [11,31]:
  a['L']['target']=[1.11,1.9,2.10+.19*k];a['L']['hand']=[-1,-.2,-.26]
  b['R']=[[-.29-.11*k,-1,.01],[-.18,-1,-.06],-17,61]
  if n==11:b['L']=[[.33,-1,1.39+.22*k],[.14,-1,-1.45-.18*k],12,57]
  else:b['L']=[[.25,-1,.06],[.35,-1,-.11],10,52]
 if n in [14,18]:a['L']['upper']=[1.36+.44*k,1,.11]
 if n in [18,39]:arm('R',-2.14-.35*k,6.42,-.22,[1,.32,-.35],[-1,-.5,.4])
 if n==24:
  b['L']=[[.31,.86,1],[.28,-.89,.93],21,-20]
  b['R']=[[-.54-.25*k,.09,1],[-.34,-.15,1],-20,-35]
 if n==35:
  arm('R',-1.66-.18*k,3.54,2.13,[-.27,1,.05],[-1,-1,-.1])
  a['R']['thumb']=[1,0,0];a['L']['target'][2]=2.13;a['L']['hand']=[.25,1,.04];a['L']['thumb']=[-1,0,0]
 if n==1 and 'target' in a['R']:a['R']['target'][0]-=.42+.17*k
 if n in [2,22,25,27,28,29]:
  if n==27:a['L']['upper'][0]+=.16+.18*k
  if n==29:b['R'][1][0]=-.47-.19*k
  if n==28:b['L'][1][0]=.34+.31*k
 return p

groups=[[3,11,14,18,24,31,35,39], [1,2,9,10,22,25,27,29], [3,7,26,28,30,34,35,36,37], [7,36]]
angles={3:(135,22),11:(80,62),14:(-20,5),18:(18,9),24:(-22,32),31:(82,72),35:(-12,7),39:(-10,9),
        1:(20,5),2:(0,18),9:(-20,5),10:(20,18),22:(0,5),25:(0,32),27:(60,18),29:(-40,5),
        7:(-40,5),26:(0,18),28:(-55,22),30:(20,18),34:(-20,18),36:(40,5),37:(-20,5)}
def revised(n,k=0):
 p=trial(n,1 if n==1 else k)
 if n in [7,36]:
  spread=.08 if n==7 else .21
  p["skeleton"]["legs"]["L"]=[[spread,-1,.37],[.32-spread,-1,-.04],13,6]
  p["legs"]="Staggered stance, left foot forward"
 support=p["skeleton"]["support"]
 if n in [7,34,35,36,37]:
  support.update(wallLoad=True)
  p["support"]="wall and feet"
 if n==26:
  support.update(loads=["hand.L"])
  p["support"]="pelvis and left palm"
 if n==30:
  support.update(loads=["foot.L","knee.R"])
  p["support"]="left sole and right knee"
 if n==35:
  p.update(hands="both palms raised to glass",description="Rain Check, both palms raised to glass")
 p.update(revision=p['revision']+1,status="experimental",trials=[])
 for v in p["views"]:v.update(status="experimental")
 p["views"][0]["angles"]=list(angles[n])
 return p
def batch(group):
 pack=expand()
 pack.update(version=6,poses=[revised(n) for n in group])
 return pack
