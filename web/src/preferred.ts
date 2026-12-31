import {reactive} from "vue";
export const preferred=reactive(new Map<string,string>());
export function premiumImageUrl(id:string,file:string,profile:string,thumbnail=false,sha256?:string){
 const query=new URLSearchParams({profile,[thumbnail?"thumbnail":"image"]:"1"});
 if(sha256)query.set("sha256",sha256);
 return "/api/premium/"+encodeURIComponent(id)+"/"+encodeURIComponent(file)+"?"+query;
}
export function preferredUrl(id:string,file:string){
 const profile=preferred.get(id+"/"+file);
 return profile?premiumImageUrl(id,file,profile):"";
}
