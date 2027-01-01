import {lstat,readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {safeImagePath} from "./collections.ts";

async function file(path:string){
 const stat=await lstat(path);
 if(!stat.isFile()||stat.size>64*1024*1024)throw Error("Некорректный файл");
 return readFile(path);
}
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
export async function retryReview(dir:string,id:string,name:string,n:number,withImage=false){
 const path=safeImagePath(dir,id,name);
 if(!path||(n!==1&&n!==2))throw Error("Нет исходника");
 const prefix=path+".retry-"+n;
 const raw=await file(prefix+".json").catch((e:NodeJS.ErrnoException)=>{
  if(e.code!=="ENOENT")throw e;
 });
 if(!raw)return;
 const op=JSON.parse(raw.toString());
 if(op.n!==n||op.source!==name||sha(await file(path))!==op.sourceSHA)throw Error("Изменился исходник");
 const info={n,state:op.state,reason:op.reason,level:op.level,seed:op.seed};
 if(!withImage||op.state!=="done"||op.level==="Failed")return {info};
 const bytes=await file(prefix+".png");
 if(sha(bytes)!==op.result)throw Error("Изменился результат");
 return {info,bytes};
}
