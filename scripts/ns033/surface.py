"""Offline orthographic mannequin renderer. Requires numpy, scipy and Pillow.
The fit is supplied separately. No depth image or skeleton is used as the control texture.
Coordinates: x right, y down, +z toward viewer. One unit = 1/540 of the canvas width.
"""
from pathlib import Path
import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter, distance_transform_edt
from PIL import Image

S = 1440 / 540
H, W = 2176, 1440
BG = -10000.


class Body:
    def __init__(self):
        self.z = np.full((H, W), BG, np.float32)

    def loft(self, start, end, rings, blend=8, face=None):
        """Sweep elliptical sections along a projected axis.
        A ring is (fraction, width radius, z, depth radius, lateral offset).
        Orthographic scan conversion samples the front half of each section.
        """
        x, y = start
        dx, dy = np.subtract(end, start)
        length = np.hypot(dx, dy)
        dx, dy = dx / length, dy / length
        data = np.array([(*r[:4], r[4] if len(r) > 4 else 0) for r in rings])
        extent = max(data[:, 1]+abs(data[:, 4])) + 2
        def bbox(a, b):
            return slice(max(0, int((min(a,b)-extent)*S)), int((max(a,b)+extent)*S)+1)
        rect = bbox(y,end[1]), bbox(x,end[0])
        v, u = np.ogrid[rect[0].start:min(H,rect[0].stop),rect[1].start:min(W,rect[1].stop)]
        u, v = (u+.5)/S-x, (v+.5)/S-y
        t = (u*dx+v*dy)/length
        width, depth, radius, offset = PchipInterpolator(data[:,0], data[:,1:], extrapolate=False)(t).transpose(2,0,1)
        lateral = u*dy-v*dx-offset
        a = lateral/np.maximum(width, .00001)
        z = depth+radius*np.sqrt(np.maximum(0,1-a*a))
        if face is not None:
            # Relief features on the turned cranium in local coordinates.
            q = (lateral/face[0]-face[1]) / (1-.32*abs(face[1]))
            def g(i,j,w,h):
                return np.exp(-((q-i)/w)**2-((t-j)/h)**2)
            sculpt = .14*g(0,.57,.13,.14)+.13*g(0,.655,.16,.043)
            for sign in (-1,1):
                sculpt += (.07*g(sign*.39,.43,.32,.052)-.13*g(sign*.39,.514,.28,.052)
                           +.07*g(sign*.39,.524,.19,.021)+.052*g(sign*.46,.60,.28,.095))
            sculpt += .05*g(0,.75,.24,.026)+.055*g(0,.789,.22,.025)-.03*g(0,.77,.24,.009)
            z += face[0]*sculpt
        buf = self.z[rect]
        # Smooth shared joints only when the two surfaces meet at similar z.
        if blend:
            z = np.maximum(buf,z)+np.maximum(blend-np.abs(buf-z),0)**2/(4*blend)
        np.maximum(buf,z,out=buf,where=np.abs(a)<=1)

    def oval(self,x,y,z,w,h,d,angle=0,blend=10,yaw=None):
        a = np.radians(angle)
        b,c = np.sin(a)*h,np.cos(a)*h
        rings = []
        for t in np.linspace(0,1,39):
            k = 2*np.sqrt(t*(1-t))
            jaw = 1 if yaw is None else 1-.28*max(0,(t-.55)/.45)
            rings.append((t,w*k*jaw,z,d*k,0 if yaw is None else yaw*w*.36*t))
        self.loft((x-b,y-c),(x+b,y+c),rings,blend,None if yaw is None else (w,yaw))

    def bone(self,a,b,widths,blend=7,ratio=1):
        """Tapered segment with rounded caps and optional elbow/calf profiles."""
        p,q = np.array(a[:2]),np.array(b[:2])
        size = np.linalg.norm(q-p)
        r,s = widths[0],widths[-1]
        rings = [(-r,0,a[2],0),(-.7*r,.714*r,a[2],.714*r*ratio)]
        for t,w in zip(np.linspace(0,1,len(widths)),widths):
            rings.append((size*t,w,a[2]*(1-t)+b[2]*t,w*ratio))
        rings.extend([(size+.7*s,.714*s,b[2],.714*s*ratio),(size+s,0,b[2],0)])
        self.loft(p-(q-p)*r/size,q+(q-p)*s/size,
                  [((t+r)/(size+r+s),w,z,d) for t,w,z,d in rings],blend)

    def hand(self,a,b,w,side,curve=0):
        """Wrist to metacarpals, four articulated digits and opposed thumb."""
        self.bone(a,b,[.71*w,.93*w,w],7,.67)
        v=np.array(b[:2])-a[:2]
        v=v/np.linalg.norm(v)
        def loc(s,t,z=0):
            xy=np.array(b[:2])+w*(s*v+t*np.array([-v[1],v[0]]))
            return *xy,b[2]+z*w
        for i,k in enumerate([1.56,1.76,1.63,1.23]):
            t=side*(.66-.44*i)
            p=loc(.35,t)
            for j,h in enumerate([.46,.78,1]):
                q=loc(.46+k*h,t*(1+.12*h)+curve*h*h,-.09*h*h)
                self.bone(p,q,[w*(.224-.022*j),w*(.2-.015*j)],1)
                p=q
        self.bone(loc(-.6,.47*side,.10),loc(.06,1.02*side,.22),[.32*w,.26*w],2)
        self.bone(loc(.06,1.02*side,.22),loc(.62,1.16*side,.1),[.26*w,.2*w],1)

    def render(self, path):
        path=Path(path)
        # Structured front mesh. Drop triangles spanning a discontinuity.
        z=self.z
        valid=z>BG
        fx=np.diff(z,axis=1,append=z[:,-1:])
        fy=np.diff(z,axis=0,append=z[-1:,:])
        edge=(abs(fx)>5)|(abs(fy)>5)
        side=valid[:-1,:-1]&~edge[:-1,:-1]&~edge[1:,:-1]&~edge[:-1,1:]
        y,x=np.nonzero(side)
        i=y*W+x
        triangles=np.array([i,i+1,i+W,i+1,i+W+1,i+W],dtype=np.int32).T.reshape(-1,3)
        np.savez_compressed(path/'surface.npz',z=z,triangles=triangles,units=S,background=BG)
        # Tangents of incident grid triangles, ignoring jumps at occlusion edges.
        def slope(f,axis):
            f=np.where(abs(f)>8,0,f)
            return gaussian_filter((f+np.roll(f,1,axis))*(-S/2),1.25)
        nx,ny=slope(fx,1),slope(fy,0)
        nz=1/np.sqrt(1+nx*nx+ny*ny)
        nx*=nz
        ny*=nz
        key=np.maximum(0,-.43*nx-.73*ny+.53*nz)
        spec=np.maximum(0,-.245*nx-.418*ny+.874*nz)**34
        rim=np.maximum(0,.92*nx-.35*ny-.15*nz)**3
        shade=.29+.75*key
        rgb=np.stack([shade*c+spec*91+rim*r for c,r in zip([223,180,111],[64,95,160])],2)
        rgb[~valid]=0
        # 4 px at a 768 px short side. No artificial stroke on frame borders.
        dist=distance_transform_edt(~edge)
        stroke=np.clip(4*W/768/2+.5-dist,0,1)[:,:,None]
        for name,img in [('mesh',rgb),('outline',rgb*(1-stroke)+stroke*[39,100,221])]:
            Image.fromarray(np.uint8(img.clip(0,255))).save(path/(name+'.png'))
