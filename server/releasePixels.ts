import { clockWarning } from "../src/clockZone.ts";
import sharp from "sharp";
import { crop,effective,previewEdge,type Catalog,type WorkMeta,type Point } from "../src/releaseMetadata.ts";

export function preview(bytes:Buffer) {
  return sharp(bytes).rotate().flatten({background:"#ffffff"}).resize(previewEdge,previewEdge,
    {fit:"inside",withoutEnlargement:true}).toColourspace("srgb").jpeg({quality:84}).toBuffer();
}
type RGB = [number,number,number];
const distance = (a:RGB,b:RGB) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const hex = (rgb:RGB) => "#" + Buffer.from(rgb.map(Math.round)).toString("hex");
export const round = (n:number) => Math.round(n*100)/100;

// Compare hue on a circle. Very dark backgrounds carry little chromatic evidence.
function chroma([r,g,b]:RGB) {
  const max=Math.max(r,g,b), min=Math.min(r,g,b), delta=max-min;
  const hue=!delta ? 0 : (max===r ? (g-b)/delta : max===g ? 2+(b-r)/delta : 4+(r-g)/delta)*Math.PI/3;
  const s=delta/(max || 1);
  return {x:s*Math.cos(hue),y:s*Math.sin(hue),max,s};
}

function match(colors:{rgb:RGB;count:number;accent:number}[], c:Catalog) {
  const samples=Object.entries(c.colors).map(([name,value])=>({
    name,...chroma([...Buffer.from(value.slice(1),"hex")] as RGB)
  }));
  const votes=new Map<string,number>();
  for(const {rgb,count,accent} of colors) {
    const {x,y,max,s}=chroma(rgb);
    const score=(v:typeof samples[number])=>Math.hypot(x-v.x,y-v.y,.12*(max-v.max)/255);
    const nearest=samples.reduce((a,b)=>score(a)<score(b)?a:b);
    const weight=(count+accent/90)*Math.min(1,max/80)**3*(.25+s);
    votes.set(nearest.name,(votes.get(nearest.name)??0)+weight);
  }
  const sorted=[...votes].sort((a,b)=>b[1]-a[1]);
  return sorted.filter(([,score])=>score>=sorted[0][1]*.14).slice(0,3).map(([name])=>name);
}

export async function pixels(bytes:Buffer,sha256:string,c?:Catalog):Promise<WorkMeta> {
  const {width,height} = await sharp(bytes).metadata();
  const size = 80;
  const raw = await sharp(bytes).flatten({background:"#ffffff"}).resize(size,size,{fit:"fill"}).toColourspace("srgb").raw().toBuffer();
  const bins = new Map<number,{count:number;rgb:RGB;accent:number}>();
  const zones=Array.from({length:9},()=>({sum:0,count:0}));
  let total=0, sx=0, sy=0;
  for (let i=0;i<size*size;i++) {
    const x=(i%size+.5)/size, y=(Math.floor(i/size)+.5)/size;
    const rgb:RGB=[raw[i*3],raw[i*3+1],raw[i*3+2]];
    const zone=zones[Math.floor(y*3)*3+Math.floor(x*3)];
    zone.sum+=rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
    zone.count++;
    const key=rgb.reduce((k,v)=>k*8+(v>>5),0);
    const bin=bins.get(key) ?? {count:0,rgb:[0,0,0] as RGB,accent:0};
    bin.count++;
    const center=Math.exp(-5*((x-.5)**2+(y-.4)**2));
    let contrast=0;
    for (let j=0;j<3;j++) {
      bin.rgb[j]+=rgb[j];
      if (i>=size && i%size) contrast+=Math.abs(rgb[j]-raw[(i-1)*3+j])+Math.abs(rgb[j]-raw[(i-size)*3+j]);
    }
    const weight=(contrast+1)*center;
    sx+=weight*x; sy+=weight*y; total+=weight;
    bin.accent+=center*(Math.max(...rgb)-Math.min(...rgb)+1);
    bins.set(key,bin);
  }
  const colors=[...bins.values()].map(b=>({...b,rgb:b.rgb.map(v=>v/b.count) as RGB}));
  const selected:RGB[]=[];
  function take(order:typeof colors,n:number) {
    const values:string[]=[];
    for(const {rgb} of order) {
      if(selected.every(s=>distance(rgb,s)>48)) {selected.push(rgb); values.push(hex(rgb));}
      if(values.length>=n) break;
    }
    return values;
  }
  const dominant=take(colors.sort((a,b)=>b.count-a.count),3);
  const accents=take(colors.sort((a,b)=>b.accent-a.accent),2);
  const palette = c ? match(colors,c) : [];
  const center:Point=[round(sx/total),round(sy/total)];
  return {sha256,width,height,ratio:width/height,dominant,accents,center,luminance:zones.map(z=>Math.round(z.sum/z.count)),warnings:[],
    fields:{palette:{local:palette},portrait:{local:center},landscape:{local:center}}};
}

// A model's point is often the face itself. CSS object-position aligns the point
// at the same percentage in the viewport, which can cut off a high face.
export function wideFocus(w:Pick<WorkMeta,"width"|"height"|"subject">, proposed:Point):Point {
  if(!w.subject) return proposed;
  const rect=crop(w.width,w.height,16/9,proposed,false);
  const adjust=(size:number,shown:number,start:number,axis:0|1)=>{
    const position=w.subject![axis]*size;
    const fraction=(position-start)/shown;
    if(size===shown || (fraction>=.30 && fraction<=.74)) return proposed[axis];
    return round(Math.max(0,Math.min(1,(position-shown*(axis===0?.5:.43))/(size-shown))));
  };
  return [adjust(w.width,rect.width,rect.x,0),adjust(w.height,rect.height,rect.y,1)];
}

export function warnings(w:WorkMeta,c?:Catalog,mode?:"character"|"scenery") {
  const list=new Set<string>();
  if(!w.subject || w.uncertain) list.add("Проверьте фокус вручную");
  if(mode!=="scenery" && w.faces===0) list.add("Лицо не видно");
  if(mode!=="scenery" && w.faces && w.faces>1) list.add("Несколько лиц");
  if(w.cropRisk) list.add("Сложная композиция");
  const [x,y]=w.subject ?? w.center;
  for(const ratio of [...(c?.ratios ?? []).map(t=>9/t),16/9]) {
    const portrait=ratio<1;
    const focus=effective(w.fields[portrait?"portrait":"landscape"]) as Point;
    const rect=crop(w.width,w.height,ratio,focus,portrait);
    const u=(x*w.width-rect.x)/rect.width, v=(y*w.height-rect.y)/rect.height;
    if(Math.min(u,1-u,v,1-v)<.09) list.add(portrait?"Объект у края портретного кадра":"Объект у края альбомного кадра");
    if(portrait) {
      if(v>.88) list.add("Объект близко к нижней панели навигации");
      const warning=clockWarning(w.regions,w.width,w.height,rect);
      if(warning)list.add(w.regions?.length ? "9:"+(Math.round(900/ratio)/100)+" · "+warning : warning);
    }
  }
  return [...list];
}
