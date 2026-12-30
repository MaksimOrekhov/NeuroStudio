import { resolve } from "../web/src/poses/core.ts";
import { atFrame, visible, type Control } from "../web/src/poses/control.ts";
import { catalog } from "./poseControl.ts";
import type { ResolvedSettings } from "./composition.ts";

const drape:Record<string,string>={
  chair:"Match seat height to pelvis and supporting palm. Let the hem follow bent or crossed knees; consider slit and fabric tension.",
  kneeling:"Settle fabric around bent knees and respect folded footwear.",
  lying:"Let hair and fabric spread with gravity across the resting surface.",
  motion:"Carry the stride into hair, trailing fabric and light.",
  portrait:"Keep the face readable and separate gesture, jewelry and shoulders.",
  wall:"Place a wall at the contact side and respect the supporting limb.",
  floor:"Ground the pelvis and supporting arm, pool the hem on the floor.",
};
const conflicts:[RegExp,string[]][]=[
  [/^(walking|шагает|идёт|идет)$/i,["motion"]],
  [/^(standing(?: naturally| with weight on one leg)?|стоит|стоя)$/i,["standing","portrait","wall"]],
  [/^(kneeling|на коленях)$/i,["kneeling"]],
  [/^(lying(?: on (the )?(side|back|bed))?|лёжа|лежит)$/i,["lying"]],
  [/^(sitting|seated|sitting on a (chair|bench or ledge)|сидя|сидит)$/i,["chair","floor"]],
  [/^sitting on the floor$/i,["floor"]],
  [/^leaning against a wall$/i,["wall"]],
];
export function conflict(family:string,text:string,i:number,cropped:boolean,settings?:ResolvedSettings) {
  const tokens=[settings?.pose,settings?.framing,...text.split(/[,;\n.]/)].filter(Boolean)
    .map(t=>t!.trim().replaceAll("_"," ").replace(/^(?:поза|pose)\s*[:=-]\s*/i,""));
  for(const t of tokens) if (conflicts.some(([re,allowed])=>re.test(t) && !allowed.includes(family)) ||
    (cropped && /^(full body|в полный рост)$/i.test(t)) || (!cropped && /^(face close up|chest up|waist up|head and shoulders)$/i.test(t)) ||
    (cropped && settings?.excludedCrops?.includes("portrait") && t==="portrait"))
    atFrame(i,"Постановка противоречит указанию «"+t+"». Проверьте бриф и композицию.");
}
export function direction(s:Control) {
  const lines=s.rows.map((row,i)=>{
    const c=row.choice!, {p,v}=resolve(catalog(),c)!;
    const {marks,corners}=visible(v,c);
    const swap=(t="")=>c.mirror?t.replace(/\b(left|right)\b/gi,m=>m.toLowerCase()==="left"?"right":"left"):t;
    const [a,b]=corners;
    const margins=[Math.min(a[0],b[0]),a[1],1-Math.max(a[0],b[0]),1-b[1]];
    const crop=margins.some(x=>x<0);
    return JSON.stringify({frame:i+1,sceneId:row.id,body:p.name,family:p.category,head:swap(p.head),arms:swap(p.hands),
      legs:swap(p.legs),support:swap(p.support),mood:p.mood,orientation:s.profile,
      yaw:v.angles[0]*(c.mirror?-1:1),elevation:v.angles[1],mirrored:c.mirror,
      shot:crop?(c.zoom>=2?"portrait crop":"partial crop"):"full figure",
      freeSpace:["left","top","right","bottom"].filter((_,j)=>margins[j]>.15),
      outside:marks.filter(m=>!m.inside).map(m=>m.label),visible:marks.filter(m=>m.inside).map(m=>m.label),
      risks:[...p.risks,...v.projection.warnings].map(swap),styling:drape[p.category]});
  });
  return {ids:s.rows.map(r=>r.id),text:`Fixed staging for every collection. Echo each sceneId on its frame only, never in the positive.
Use the geometry as physical context. Describe visible details naturally, omit invisible body parts, numbers and technical labels.
Respect compatible brief, gaze and expression. Avoid invented props, habitual fabric grabs, awkward fingers and face markings.
Design believable contact, cloth tension, hair and shadow. Styling notes are possibilities, not wardrobe assignments.
Vary silhouette within the pose, styling, palette, materials, expression and lighting around one concept.
Free permits surprise. Same Heroine preserves identity, Thematic explores different looks, Transformation evolves progressively.
${lines.join("\n")}`};
}
