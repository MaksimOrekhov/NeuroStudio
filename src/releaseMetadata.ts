export type Point = [number,number];
export type Value = string | string[] | Point;
export interface ThemeAdvice {
  reason: string;
  confidence: "high" | "medium" | "low";
  review: boolean;
}
export interface Field {
  rejected?:boolean;
  rejectedLocal?:boolean;
  accepted?:boolean;
  stale?:boolean;
  advice?: ThemeAdvice;
  staleVision?: boolean;
  suggestion?: Value;
  local?: Value;
  vision?: Value;
  manual?: Value;
}
export const effective = (field?: Field) => field?.manual ?? field?.vision ?? field?.local;
export const origin = (field?: Field) => field?.manual !== undefined ? "manual" : field?.vision !== undefined ? "vision" : "local";
export const releaseFields = ["title","description","theme"];
export const workFields = ["title","alt","tags","light","hair","portrait","landscape","palette"];
export const applicableFields = (mode?:string) => mode==="scenery" ? workFields.filter(k=>k!=="hair") : workFields;
export interface Catalog {
  themes:string[];
  themeDescriptions?: Record<string,string>;
  collectionThemes?: {
    field: "themes";
    primary: "theme";
    primaryFirst: boolean;
    unique: boolean;
    legacy: Record<string,string>;
  };
  colors:Record<string,string>;
  hair:string[];
  lighting:string[];
  ratios:number[];
  tags?:string[];
}
// A theme edit is one ordered decision. A scalar is the original single-theme draft format.
export function themeList(value: unknown): string[] {
  return typeof value === "string" ? [value] :
    Array.isArray(value) && value.every(v => typeof v === "string") ? value : [];
}
export function themeIssue(value: unknown, c?: Catalog) {
  const keys = themeList(value);
  if (!keys.length || keys.some(k => !k || k.trim() !== k)) return "Выберите основную тему.";
  if (new Set(keys).size !== keys.length) return "Уберите повторяющиеся темы.";
  if (keys.length > 1 && !c?.collectionThemes?.primaryFirst)
    return "Этот сайт принимает одну тему. Оставьте одну или обновите подключение.";
  if (c && keys.some(k => !c.themes.includes(k))) return "Выберите темы из актуального словаря сайта.";
}
export interface WorkMeta {
  sha256:string;
  width:number;
  height:number;
  ratio:number;
  dominant:string[];
  accents:string[];
  center:Point;
  subject?:Point;
  regions?: import("./clockZone").Region[];
  rawLandscape?:Point;
  faces?:number;
  uncertain?:boolean;
  cropRisk?:boolean;
  fields:Record<string,Field>;
  warnings:string[];
}
export interface Metadata {
  schema:1;
  contract: {version:1; sha:string; catalog:Catalog} | null;
  fields:Record<string,Field>;
  works:Record<number,WorkMeta>;
  savedEdits?:Record<number,Record<string,Field>>;
  localKey?:string;
  localCover?:{frame:number;reason:string};
  recommended?:number;
  state:"local"|"partial"|"review"|"complete";
  stats:{at:string; ms:number; requests:number; tokens:number|null; cached:boolean};
  error?:string;
}
export const previewEdge = 768;
export const chunkSize = 8;
export function choices(c:Catalog | undefined, field:string) {
  if (!c) return;
  if (field === "theme") return c.themes;
  if (field === "hair") return c.hair;
  if (field === "light") return c.lighting;
  if (field === "palette") return Object.keys(c.colors);
  if (field === "tags") return c.tags;
}

// Studio v1 initialFrame at zoom 1, including its 14% portrait offset.
export function crop(width:number,height:number,ratio:number,[x,y]:Point,portrait:boolean) {
  const h = Math.max(1,Math.round(Math.min(height,width/ratio)));
  const w = Math.max(1,Math.round(Math.min(width,height*ratio)));
  // Wide gallery covers use CSS object-position, not a centered phone crop.
  if (!portrait) return {width:w,height:h,x:Math.round((width-w)*x),y:Math.round((height-h)*y)};
  return { width:w,height:h,x:Math.max(0,Math.min(width-w,Math.round(x*width-w/2))),
    y:Math.max(0,Math.min(height-h,Math.round(y*height+(portrait ? .14*h : 0)-h/2))) };
}
