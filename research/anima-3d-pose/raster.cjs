// Input: float32 screen x, y, depth and normals for each vertex, uint32 triangle indices.
const fs=require('node:fs')
let [N,W,H]=process.argv.slice(2).map(Number)
let b=fs.readFileSync(0),v=new Float32Array(b.buffer,b.byteOffset,N*6),f=new Uint32Array(b.buffer,b.byteOffset+24*N,(b.byteLength-24*N)/4)
const matte=process.argv[5]==="matte"
let z=new Float32Array(W*H).fill(-1e6),rgb=Buffer.alloc(W*H*3)
for(let i=0;i<f.length;i+=3){
 let a=f[i]*6,c=f[i+1]*6,d=f[i+2]*6,x=v[a],y=v[a+1],u=v[c]-x,h=v[c+1]-y,r=v[d]-x,s=v[d+1]-y
 let det=u*s-r*h
 if(Math.abs(det)<1e-8)continue
 let x1=Math.max(0,Math.ceil(x+Math.min(0,u,r))),x2=Math.min(W-1,x+Math.max(0,u,r))
 let y1=Math.max(0,Math.ceil(y+Math.min(0,h,s))),y2=Math.min(H-1,y+Math.max(0,h,s))
 for(let Y=y1;Y<=y2;Y++)for(let X=x1;X<=x2;X++){
  let t=((X-x)*s-(Y-y)*r)/det,p=((Y-y)*u-(X-x)*h)/det,q=1-t-p
  if(Math.min(t,p,q)<-1e-6)continue
  let k=X+Y*W,Z=q*v[a+2]+t*v[c+2]+p*v[d+2]
  if(Z<=z[k])continue
  z[k]=Z
  let nx=q*v[a+3]+t*v[c+3]+p*v[d+3],ny=q*v[a+4]+t*v[c+4]+p*v[d+4],nz=q*v[a+5]+t*v[c+5]+p*v[d+5]
  let norm=1/Math.sqrt(nx*nx+ny*ny+nz*nz)
  nx*=norm;ny*=norm;nz*=norm
  if(matte){
   // Broad soft box, camera fill, separate rim. Same depth and triangles.
   const diffuse=Math.max(0, .28-.39*nx+.52*ny+.52*nz)
   const bounce=Math.max(0,.68*nx+.24*ny+.32*nz)
   const edge=(1-Math.abs(nz))**3
   const value=Math.min(249,52+124*diffuse+43*bounce+52*edge)
   rgb[3*k]=rgb[3*k+1]=rgb[3*k+2]=value
   continue
  }
  let key=Math.max(0,-.42*nx+.74*ny+.524*nz),shine=96*Math.max(0,-.24*nx+.424*ny+.873*nz)**38
  let rim=Math.max(0,.925*nx+.27*ny-.265*nz)**2
  let l=.3+.77*key+.065*ny
  rgb[3*k]=Math.min(255,120*l+shine+94*rim)
  rgb[3*k+1]=Math.min(255,78*l+shine+123*rim)
  rgb[3*k+2]=Math.min(255,205*l+shine+185*rim)
 }
}
process.stdout.write(Buffer.concat([rgb,Buffer.from(z.buffer)]))
