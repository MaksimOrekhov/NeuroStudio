import {execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
import sharp from "sharp";

export interface Face {x:number;y:number;w:number;h:number;confidence:number;votes:number;uncertain?:boolean}
function valid(f:Face){
 return f && [f.x,f.y,f.w,f.h,f.confidence,f.votes].every(Number.isFinite) &&
  f.w>0 && f.h>0 && f.x<1 && f.y<1 && f.x+f.w>0 && f.y+f.h>0 &&
  f.confidence>=0 && f.confidence<=1 && Number.isInteger(f.votes) && f.votes>=2 &&
  (f.uncertain===undefined || typeof f.uncertain==="boolean");
}
let active=false;
export async function faces(bytes:Buffer,timeout=12000):Promise<Face[]|null>{
 const python=process.env.NEUROSTUDIO_QC_PYTHON,model=process.env.NEUROSTUDIO_QC_YUNET;
 if(!python||!model||active)return null;
 active=true;
 try{
  const png=await sharp(bytes,{limitInputPixels:32_000_000}).resize(960,960,{fit:"inside",withoutEnlargement:true}).png().toBuffer();
  const script=fileURLToPath(new URL("../scripts/quality_faces.py",import.meta.url));
  return await new Promise(resolve=>{
   const child=execFile(python,["-I","-B",script,model],{windowsHide:true,timeout,killSignal:"SIGKILL",maxBuffer:65536},(error,out)=>{
    if(error)return resolve(null);
    try{const parsed=JSON.parse(out);resolve(Array.isArray(parsed)&&parsed.every(valid)?parsed:null)}catch{resolve(null)}
   });
   child.stdin?.on("error",()=>{}).end(png);
  });
 }catch{return null}finally{active=false}
}
export function concerns(found:Face[]|null,profile?:string,head?:number[]){
 if(!found?.length)return [{code:"unknown",message:found?"Лицо не подтверждено. Проверьте ракурс.":"Детектор лиц недоступен"}];
 const flags=[];
 const confirmed=found.filter(f=>!f.uncertain);
 if(confirmed.length<found.length)flags.push({code:"unknown",message:"Рядом с лицом неоднозначная область. Проверьте волосы и детали фона."});
 found=confirmed;
 if(!found.length)return flags;
 if(found.length>1)flags.push({code:"faces",message:"Несколько лиц или изображений на фоне. Проверьте замысел."});
 if(profile==="wallpaper"&&found.some(f=>f.x<.1||f.x+f.w>.9||f.y<.05||f.y+f.h>.94))
  flags.push({code:"face-edge",message:"Рамка лица заходит под элементы экрана или за край при кадрировании 20:9"});
 if(profile==="desktop"&&found.some(f=>f.y+f.h>.92||f.y<.03||f.x<.03||f.x+f.w>.97))
  flags.push({code:"face-edge",message:"Рамка лица близко к краю экрана или панели задач"});
 if(profile==="wallpaper"&&found.some(f=>f.x<.81&&f.x+f.w>.19&&f.y<.215&&f.y+f.h>.11))
  flags.push({code:"face-clock",message:"Лицо пересекается с центральными часами"});
 if(head&&found.every(f=>Math.hypot(f.x+f.w/2-head[0],f.y+f.h/2-head[1])>Math.max(.13,f.h)))
  flags.push({code:"head-shift",message:"Лицо смещено относительно карты"});
 return flags;
}
