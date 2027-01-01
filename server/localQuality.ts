import {faces,concerns,type Face} from "./semanticQuality.ts";
import sharp from "sharp";
import {readFile} from "node:fs/promises";
import {crc32} from "node:zlib";
import {safeImagePath, type CollectionView} from "./collections.ts";
import {catalog} from "../src/poseControl.ts";
import {layout,resolve,upgrade} from "../web/src/poses/core.ts";

interface Sample {
 file:string; width?:number; height?:number; profile?:string;
 crown?:number; lateral?:boolean; head?:number[]; pose?:string; clipped?:boolean;
 screen?:string[];
 scenery?:boolean;
}
// libvips can decode a truncated PNG if the compressed pixels are still present.
function completePng(bytes:Buffer){
 if(bytes.subarray(0,8).toString("hex")!=="89504e470d0a1a0a")return false;
 for(let i=8;i+12<=bytes.length;){
  const end=i+12+bytes.readUInt32BE(i);
  if(end>bytes.length || crc32(bytes.subarray(i+4,end-4))!==bytes.readUInt32BE(end-4))return false;
  if(bytes.toString("latin1",i+4,i+8)==="IEND")return end===bytes.length && end===i+12;
  i=end;
 }
 return false;
}
export function qualityChecks(flags:{code:string}[],detected?:Face[]|null,composition=false){
 const has=(...codes:string[])=>flags.some(f=>codes.includes(f.code));
 const decoded=!has("decode");
 return {
  technical:!decoded||has("dimensions")?"Failed":has("format","alpha")?"Warning":"Pass",
  background:!decoded?"Not Checked":has("panel","edge","blank","exposure","high","low","blur")?"Warning":"Partial",
  face:detected===undefined?"Not Checked":has("faces")?"Warning":!detected?.length||has("unknown")?"Unknown":"Partial",
  composition:!decoded?"Not Checked":has("crop","screen","lateral","head","clock","clock-light","clock-detail","face-clock","head-shift","face-edge","clone","composition")?"Warning":composition?"Partial":"Not Checked",
  pose:"Not Checked",anatomy:"Not Checked",artistic:"Not Checked",
 } as const;
}
type Confidence="высокая"|"средняя"|"низкая";
type Flag={code:string; confidence:Confidence; message:string};
// Sample the core of the default white clock on the delivered image, independently
// of the projected head. White ink needs a sufficiently dark, calm background.
export function clockRisk(luma:Buffer){
 let light=0,busy=0,n=0;
 for(let y=29;y<=54;y++)for(let x=69;x<=186;x++){
  const i=256*y+x;
  if(luma[i]>=197)light++;
  if(Math.abs(luma[i]-luma[i-1])+Math.abs(luma[i]-luma[i-256])>55)busy++;
  n++;
 }
 return {light:light/n,busy:busy/n};
}
// A large white strip ending abruptly can be an intentional composition.
// Report the visible boundary for review without suppressing any image.
function whitePanel(pixels: Buffer, right: boolean) {
 const darkFraction = (column:number,cutoff:number)=>{
   const x=right?255-column:column;
   let count=0;
   for(let y=0;y<256;y++)if(pixels[256*y+x]<cutoff)count++;
   return count/256;
 };
 for(let x=0;x<192;x++){
   if(darkFraction(x,244)>.02)return x>=32 && darkFraction(x+4,226)>.30;
 }
 return false;
}

export async function scan(items:Sample[],load:(i:number)=>Promise<Buffer>){
 const prior:{pixels:Buffer;item:Sample}[]=[];
 const reports=[];
 for(const [i,item] of items.entries()){
  const flags:Flag[]=[];
  const flag=(code:string,confidence:Confidence,message:string)=>flags.push({code,confidence,message});
  try {
   const bytes=await load(i);
   if(!completePng(bytes))throw Error();
   const img=sharp(bytes,{limitInputPixels:32_000_000,failOn:"warning"});
   const {format,width,height}=await img.metadata();
   if(format!=="png")throw Error();
   // Full decode first, even if a preview exists. Compare luminance on the same grid.
   if((await img.metadata()).hasAlpha&&!(await img.clone().stats()).isOpaque)
    flag("alpha","высокая","Обнаружена прозрачность");
   const pixels=await img.removeAlpha().greyscale().resize(256,256,{fit:"fill"}).raw().toBuffer();
   let light=0,dark=0,edges=0;
   for(let j=0;j<pixels.length;j++){
    const v=pixels[j];
    if(v>250)light++;
    if(v<5)dark++;
    if(j>=256 && j%256)edges+=Math.abs(v-pixels[j-1])+Math.abs(v-pixels[j-256]);
   }
   if((item.width && item.width!==width)||(item.height && item.height!==height))
    flag("dimensions","высокая","Разрешение отличается от плана");
   if(item.profile==="wallpaper" && (width!==1440||height!==2560))
    flag("format","высокая","Для Mobile нужен финальный размер 1440×2560");
   if(item.profile==="desktop" && (width!==2560||height!==1440))
    flag("format","высокая","Этот исходник не подходит для выпуска Native QHD");
   if((item.profile==="desktop" && width>height) || (item.profile==="wallpaper" && height>width)){
    for(const right of [false,true])if(whitePanel(pixels,right))
      flag("panel","средняя","Проверьте резкую границу белого поля "+(right?"справа":"слева"));
   }
   // A nearly uniform edge with an abrupt transition across many scan lines.
   for(const axis of [0,1]) for(const flip of [false,true]){
    const at=(i:number,j:number)=>{const a=flip?255-i:i;return pixels[axis?256*a+j:256*j+a]};
    const black=at(0,128)<10;
    for(let i=0;i<190;i++){
     let flat=0,jump=0;
     for(let j=0;j<256;j++){
      const v=at(i,j);
      if(black?v<10:v>245)flat++;
      if(Math.abs(at(i+4,j)-v)>28)jump++;
     }
     if(flat<245)break;
     if(i>=20&&jump>=65){
      flag("edge","средняя","Резкий переход от "+(black?"чёрного":"белого")+" поля "+(axis?(flip?"снизу":"сверху"):(flip?"справа":"слева")));
      break;
     }
    }
   }
   if((item.profile==="wallpaper"||item.profile==="desktop")&&light/pixels.length>.25){
    // A clipped, almost textureless field spanning two adjoining edges.
    const corners=[0,224,224*256,224*257].filter(origin=>{
     let clipped=0;
     for(let y=0;y<32;y++)for(let x=0;x<32;x++)if(pixels[origin+y*256+x]>=253)clipped++;
     return clipped>1010;
    });
    if(corners.length>=2)flag("blank","средняя","Большое чисто белое поле до краёв обоев. Проверьте замысел");
   }
   if((light+dark)/pixels.length>.97)flag("exposure","средняя","Практически нет полутонов");
   if(light/pixels.length>.25)flag("high","средняя","Более четверти кадра почти белые");
   if(dark/pixels.length>.25)flag("low","средняя","Более четверти кадра почти чёрные");
   if(edges/(2*pixels.length)<1.9)flag("blur","низкая","Мало резких границ. Проверьте фокус и фон");
   if(item.profile==="wallpaper"&&process.env.NEUROSTUDIO_SEMANTIC_QC==="1"){
    const risk=clockRisk(pixels);
    if(risk.light>.33)flag("clock-light","средняя","Светлый фон под белыми часами по центру");
    if(risk.busy>.18)flag("clock-detail","низкая","Много резких деталей под часами по центру");
   }
   if(item.clipped)flag("crop","средняя","Карта обрезана. Сверьте кадрирование с замыслом");
   for(const risk of item.screen??[])flag("screen","низкая","По карте манекена · "+risk);
   if(item.lateral)flag("lateral","низкая","Проверьте свободную сторону широкого кадра на дублирование деталей");
   if(item.head){
    const [x,y]=item.head;
    if(x<.06||x>.94||y<.05||y>.95)flag("head","средняя","Голова на карте близко к границе или вне кадра");
    if(item.profile==="wallpaper" && y>=.11 && (item.crown??y)<.217 && Math.abs(x-.5)<.31)
      flag("clock","низкая","По карте лицо может попасть под часы");
   }
   let nearest="",distance=Infinity;
   for(const prev of prior){
    let delta=0;
    for(let k=0;k<pixels.length;k++)delta+=Math.abs(pixels[k]-prev.pixels[k]);
    if(delta<distance){nearest=prev.item.file;distance=delta;}
   }
   const mean=distance/pixels.length;
   if(mean<3)flag("clone","средняя","Почти совпадает яркость с "+nearest);
   else if(mean<14)flag("composition","низкая","Похожее распределение света с "+nearest);
   if(item.pose && prior.some(p=>p.item.pose===item.pose))
     flag("silhouette","низкая","Повтор постановки и ракурса по данным карты");
   prior.push({item,pixels});
   if(!item.scenery && process.env.NEUROSTUDIO_SEMANTIC_QC==="1"){
    const detected=await faces(bytes);
    for(const f of concerns(detected,item.profile,item.head))flag(f.code,f.code==="unknown"?"низкая":"средняя",f.message);
    reports.push({file:item.file,width,height,flags,faces:detected});
   }else reports.push({file:item.file,width,height,flags});
  }catch{reports.push({file:item.file,flags:[{code:"decode",confidence:"высокая",message:"Не удалось прочитать PNG целиком"}]});}
 }
 return reports.map((row,i)=>({...row,checks:qualityChecks(row.flags,row.faces,
  !!items[i].head || (items[i].profile==="wallpaper" && process.env.NEUROSTUDIO_SEMANTIC_QC==="1") ||
  (items[i].profile==="desktop" && !!row.faces?.length))}));
}
export type Policy="always"|"skip"|"defer"|"warn";
export function assess(flags:{code:string}[],policy:Policy){
 const has=(...codes:string[])=>flags.some(f=>codes.includes(f.code));
 const level=has("decode","dimensions")?"Failed":has("faces","face-clock","head-shift","blank","edge","panel","exposure","alpha","clone")||
    (has("high","low")&&has("blur"))?"Review":has("unknown")?"Unknown":flags.length?"Warning":"Pass";
 return {level,skip:level==="Failed"||policy==="defer"&&level!=="Pass"||policy==="skip"&&level==="Review"};
}
export async function reviewCollection(root:string,c:CollectionView,base=false,replacements?:ReadonlyMap<string,Buffer>){
 const items:Sample[]=[];
 for(const f of c.frames){
  if(!f.image||!safeImagePath(root,c.id,f.image))continue;
  const item:Sample={file:f.image,width:c.generation?.width,height:c.generation?.height,profile:c.generation?.resolutionProfile,scenery:c.generation?.contentMode==="scenery"};
  const s=f.poseControl;
  if(s?.scene?.choice){
   const x={...s.scene.choice};
   item.pose=[x.pose,x.revision,x.view].join("/");
   const pack=catalog();
   upgrade(pack,x);
   const match=resolve(pack,x);
   if(match && match.v.files[s.method]===s.sourceSha+".png"){
    const {point,corners}=layout(match.v,x);
    const [a,b]=match.v.projection.landmarks.head;
    item.head=point(a,b);
    item.crown=corners[0][1];
    item.lateral=x.profile==="desktop" && Math.abs(x.x)>.15;
    // A portrait is expected to omit the lower body. Warn only about
    // unexpected truncation or a missing head in that composition.
    const planned = s.framing && s.framing !== "full_body";
    if(x.profile==="desktop"||x.profile==="mobile"){
     const mobile=x.profile==="mobile";
     const bottom=mobile ? .94 : .92;
     const edge=mobile ? .10 : 0;
     const risks=new Set<string>();
     if(!planned && corners[1][1]>bottom)
      risks.add(mobile?"силуэт у нижней панели":"силуэт у панели задач");
     for(const [key,[a,b]] of Object.entries(match.v.projection.landmarks)){
      const [u,v]=point(a,b);
      if(!planned && /^(foot|wrist|finger)/.test(key) && (v>bottom||u<edge||u>1-edge))
       risks.add((key.startsWith("foot")?"стопы":"кисти")+" вне безопасной зоны "+(mobile?"20:9":"Desktop"));
      if(mobile && /^(wrist|finger)/.test(key) && u>.19 && u<.81 && v>.055 && v<.215)
       risks.add("кисть в зоне центральных часов");
      if(!mobile && v>0 && v<bottom && (x.x<0 ? u>.8 : u<.2) &&
         (key==="head" || (!planned && /^(wrist|finger|foot)/.test(key))))
       risks.add("проверьте зону значков "+(x.x<0?"справа":"слева"));
     }
     item.screen=[...risks];
    }
    item.clipped=planned ? corners[0][1]<0 || item.head[0]<0 || item.head[0]>1
      : corners.flat().some(v=>v<0||v>1);
   }
  }
  items.push(item);
 }
 if(base)for(const item of items){
  if(item.profile==="desktop"){item.width=1280;item.height=720}
  if(item.profile==="wallpaper"){item.width=720;item.height=1280}
 }
 const result=await scan(items,async i=>replacements?.get(items[i].file)??readFile(safeImagePath(root,c.id,items[i].file)!));
 if(base)for(const row of result){
  row.flags=row.flags.filter(f=>f.code!=='format');
  row.checks={...row.checks,technical:qualityChecks(row.flags).technical};
 }
 return result;
}
