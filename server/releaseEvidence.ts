import type { Evidence } from "./publication.ts";
import { Changed } from "./publicationGuard.ts";
import { isDeepStrictEqual as same } from "node:util";

export function catalogDifference(expected:Evidence["entry"], found:any) {
  const keys=(a:object,b:object)=>[...new Set([...Object.keys(a),...Object.keys(b)])]
    .filter(k=>!same(Reflect.get(a,k),Reflect.get(b,k)));
  if (!found?.release || !Array.isArray(found.works)) return "нет полной записи";
  const fields=keys(expected.release,found.release).map(k=>"release."+k);
  if (found.works.length!==expected.works.length) fields.push("количество работ");
  expected.works.forEach((w,i)=>{
    const other=found.works[i];
    if (w.id!==other?.id) fields.push("порядок работ №"+(i+1));
    else fields.push(...keys(w,other).map(k=>"№"+(i+1)+"."+k));
  });
  return fields.slice(0,8).join(", ") || "состав записи";
}

export function validateEvidence(proof:Evidence) {
  const {release,works}=proof.entry;
  const id=Reflect.get(release,"id");
  const paths=["#/collections/"+id,...works.map(w=>"#/wallpapers?art="+Reflect.get(w,"slug"))];
  const variants=works.flatMap(w=>Object.values(w.variants).map(v=>({url:Reflect.get(v,"url"),bytes:Reflect.get(v,"bytes")})));
  if (typeof id!=="string" || !/^[a-z0-9-]+$/.test(id) || !works.length || !works.some(w=>w.id===release.cover) ||
      !same(Reflect.get(release,"members"),works.map(w=>w.id)) ||
      !same(paths,proof.routes) || paths.some(p=>!/^(#\/collections\/|#\/wallpapers\?art=)[a-z0-9-]+$/.test(p)) ||
      variants.length!==works.length*3 || proof.assets.length!==variants.length ||
      new Set(proof.assets.map(a=>a.url)).size!==variants.length ||
      !proof.assets.every(a=>a.url.startsWith("./releases/"+id+"/") && /^[-a-z0-9_]+\.webp$/.test(a.url.split("/").pop()!) &&
        a.url.split("/").length===4 && /^[a-f0-9]{64}$/.test(a.sha256) &&
        variants.some(v=>v.url===a.url && v.bytes===a.bytes)))
    throw new Changed("Неполный proof. Сверьте состав работ, обложку, маршруты и WebP.");
}
