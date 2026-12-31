/** Advisory only. Compare explicit, unambiguous English attributes across frames.
 * A missing cue or a multicolour description is not evidence of drift. */
export function identityAudit(frames:readonly {frame:number;positive:string}[]) {
  const values = frames.map(({frame,positive})=>{
    const text=positive.toLowerCase();
    const single=(pattern:RegExp)=>{
      const matches=[...new Set(Array.from(text.matchAll(pattern),m=>m[1]))];
      return matches.length===1 ? matches[0] : undefined;
    };
    return {
      frame,
      hair:single(/\b(copper(?:-red)?|auburn|blonde?|black|brown|red|silver|white|pink|blue|green|purple)(?: (?:wavy|curly|straight|silky|short|long|chin-length)){0,2} (?:hair|bob|braid|ponytail)\b/g)?.replace(/^copper-red$/,"copper").replace(/^blond$/,"blonde"),
      eyes:single(/\b(blue|brown|green|grey|gray|amber|hazel|violet|red|golden)(?: (?:bright|almond-shaped|wide|expressive)){0,2} eyes\b/g)?.replace(/^grey$/,"gray"),
      length:single(/\b(chin-length|waist-length|shoulder-length)(?: [a-z-]+){0,3} (?:hair|bob|braid|ponytail)\b/g),
    };
  });
  const review=(["hair","eyes","length"] as const).filter(k=>new Set(values.map(v=>v[k]).filter(Boolean)).size>1);
  return {values,review};
}
