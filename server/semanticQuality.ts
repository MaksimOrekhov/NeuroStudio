import {execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
import sharp from "sharp";

export interface Face {x:number;y:number;w:number;h:number;confidence:number;votes:number}
export async function faces(bytes:Buffer):Promise<Face[]|null>{
 const python=process.env.NEUROSTUDIO_QC_PYTHON,model=process.env.NEUROSTUDIO_QC_YUNET;
 if(!python||!model)return null;
 try{
  const png=await sharp(bytes,{limitInputPixels:32_000_000}).resize(960,960,{fit:"inside",withoutEnlargement:true}).png().toBuffer();
  const script=fileURLToPath(new URL("../scripts/quality_faces.py",import.meta.url));
  return await new Promise(resolve=>{
   const child=execFile(python,["-I","-B",script,model],{windowsHide:true,timeout:12000,maxBuffer:65536},(error,out)=>{
    if(error)return resolve(null);
    try{const parsed=JSON.parse(out);resolve(Array.isArray(parsed)?parsed:null)}catch{resolve(null)}
   });
   child.stdin?.on("error",()=>{}).end(png);
  });
 }catch{return null}
}
export function concerns(found:Face[]|null,profile?:string,head?:number[]){
 if(!found?.length)return [{code:"unknown",message:found?"Лицо не подтверждено. Проверьте ракурс.":"Детектор лиц недоступен"}];
 const flags=[];
 if(found.length>1)flags.push({code:"faces",message:"Несколько лиц или изображений на фоне. Проверьте замысел."});
 if(profile==="wallpaper"&&found.some(f=>f.x<.81&&f.x+f.w>.19&&f.y<.215&&f.y+f.h>.11))
  flags.push({code:"face-clock",message:"Лицо пересекается с центральными часами"});
 if(head&&found.every(f=>Math.hypot(f.x+f.w/2-head[0],f.y+f.h/2-head[1])>Math.max(.13,f.h)))
  flags.push({code:"head-shift",message:"Лицо смещено относительно карты"});
 return flags;
}
