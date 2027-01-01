import {reactive} from "vue";
export const preferred=reactive(new Map<string,string>());
export function preferredUnavailable(id:string,file:string){
 return preferred.get(id+"/"+file)==="invalid";
}
export function isRetryVersion(value:unknown):value is string {
 return typeof value==="string" && /^retry-[12](?:-(?:gentle|balanced))?$/.test(value);
}
export function premiumImageUrl(id:string,file:string,profile:string,thumbnail=false,sha256?:string){
 const query=new URLSearchParams({profile,[thumbnail?"thumbnail":"image"]:"1"});
 if(sha256)query.set("sha256",sha256);
 return "/api/premium/"+encodeURIComponent(id)+"/"+encodeURIComponent(file)+"?"+query;
}
export function preferredUrl(id:string,file:string){
 const profile=preferred.get(id+"/"+file);
 if(isRetryVersion(profile))return "/api/quality/selected/"+encodeURIComponent(id)+"/"+encodeURIComponent(file)+"?choice="+encodeURIComponent(profile);
 return profile&&profile!=="invalid"?premiumImageUrl(id,file,profile):"";
}
