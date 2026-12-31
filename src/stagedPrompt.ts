/** Apply only to a staged single-subject prompt. Preserve physical objects and editorial intent. */
export function reconcileStaging(positive:string,profile:string,x=0){
 const changes:{before:string;after:string;reason:string}[]=[];
 const wallpaper=profile==="mobile"||profile==="desktop";
 const rule=(pattern:RegExp,after:string,reason:string)=>{
  positive=positive.replace(pattern,before=>{changes.push({before,after,reason});return after});
 };
 if(profile==="desktop"&&Math.abs(x)>.05){
  const side=x<0?"right":"left";
  rule(new RegExp("\\bon the "+side+"(?: side(?: of the (?:frame|image))?)?[,]?\\s+(?=she\\b|an? (?:adult )?woman\\b|the (?:woman|heroine)\\b)","gi"),"","Contradicts the horizontal map offset");
 }
 if(wallpaper){
  rule(/\b(?:her\s+)?(?:eyes?|head|face)\s+(?:are\s+|is\s+)?(?:placed\s+|positioned\s+)?(?:near|at|in|on)\s+(?:the\s+)?(?:upper third|top third|top of the (?:frame|image)|top(?=\s*[,.;]|$))(?: of the (?:frame|image))?\b/gi,"","Placement comes from the control map");
  rule(/\b(?:quiet |large |wide |ample )?(?:negative space|(?:empty|blank) (?:space|area))(?=\s*(?:above|below|on the (?:right|left)|[,.;]|$))/gi,"continuous scenery","Keep environment connected");
  rule(/(?:^|(?<=[,;.]))\s*(?:split screen|character sheet|multiple views|blank panel)\s*(?=[,;.]|$)/gi," continuous scene","Single staged composition");
 }
 if(changes.length)positive=positive.replace(/\s+([,;.])/g,"$1").replace(/([,;.])(?:\s*[,;])+/g,"$1").replace(/[,;]\s*\./g,".").replace(/^[,;.]+\s*/,"").trim();
 return {positive,changes};
}
