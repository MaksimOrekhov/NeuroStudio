import {reactive} from "vue";
export const preferred=reactive(new Map<string,string>());
export function preferredUrl(id:string,file:string){
 const profile=preferred.get(id+"/"+file);
 return profile?"/api/premium/"+encodeURIComponent(id)+"/"+encodeURIComponent(file)+"?image=1&profile="+profile:"";
}
