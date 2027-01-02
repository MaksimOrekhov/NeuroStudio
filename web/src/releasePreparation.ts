import type { Privacy } from "../../src/releaseDraft";
import type { Point } from "../../src/releaseMetadata";

export interface VisionSelection {
  target:number;
  field:string;
  refresh:boolean;
  onlyEmpty?:boolean;
}

// No selection exists until the dialog is shown. Returning to manual mode discards it.
export function confirmedSelection(selection:VisionSelection | undefined, privacy:Privacy, agreed:boolean) {
  if (!selection || privacy==="private" || (privacy!=="public" && !agreed)) return null;
  return { ...selection, consent:privacy==="public"?"selected":"sensitive" };
}

export function manualValue(field:string,input:string) {
  const text=input.trim();
  if (!text) return null;
  const values=text.split(",").map(s=>s.trim());
  if (field==="tags" || field==="palette") return values;
  if (field==="portrait" || field==="landscape") {
    // Invalid numbers become null over JSON and are rejected by the server.
    return values.map(n=>n?Number(n):NaN) as Point;
  }
  return text;
}
