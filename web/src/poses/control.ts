import { choose, layout, resolve, supports, type Catalog, type Choice, type Scene, type View } from "./core";

export const algorithm = "studio-1";
export const model = "crimson-oath-v03";
export type Control = {
  profile: "portrait" | "landscape";
  mode: "manual" | "auto" | "mixed";
  method: "recommended" | "rgb" | "outline";
  seed?: number;
  algorithm?: string;
  repeats?: boolean;
  rows: Scene[];
};
export type RecentPose = { pose: string; family: string; rating?: number };
export const methodOf = (s: Control) => s.method === "outline" ? "outline" : "rgb";
export const atFrame = (i: number, message: string): never => { throw Error("Кадр " + (i + 1) + ". " + message); };
export function eligible(v: View, s: Control) {
  return supports(v,s.profile) && v.art === "accepted" && v.geometry === "Ready" && v.anima &&
    /^[a-f0-9]{64}\.png$/.test(v.files[methodOf(s)]);
}
export function candidates(pack: Catalog, s: Control) {
  return pack.poses.filter(p => p.art === "accepted" && p.views.some(v => eligible(v,s)));
}
export function checkControl(pack: Catalog, s: Control, models: readonly string[]) {
  if (!s || !["portrait","landscape"].includes(s.profile) || !["manual","auto","mixed"].includes(s.mode) ||
      !["recommended","rgb","outline"].includes(s.method) || !Array.isArray(s.rows) ||
      s.rows.length !== models.length || models.length < 1 || models.length > 4 ||
      (s.repeats !== undefined && typeof s.repeats !== "boolean"))
    atFrame(0,"Проверьте режим, формат X и число активных сцен (1–4).");
  if (s.mode !== "manual" && (s.algorithm !== algorithm || !Number.isSafeInteger(s.seed) || s.seed! < 0))
    atFrame(0,"Подберите позы заново для текущей версии алгоритма.");
  const ids = new Set<string>();
  const used = new Set(s.rows.filter(r=>r?.locked).map(r=>r.choice?.pose));
  s.rows.forEach((row,i)=>{
    if (models[i] !== model) atFrame(i,"Для этой модели нет проверенного профиля. Выберите Crimson Oath v0.3.");
    if (!row || typeof row.id !== "string" || !/^[\w-]{1,64}$/.test(row.id) || ids.has(row.id) ||
        typeof row.locked !== "boolean" || (row.locked && s.mode==="auto")) atFrame(i,"Проверьте ID сцены и закрепление.");
    ids.add(row.id);
    const c = row.choice;
    if (!c) return atFrame(i,"Назначьте позу.");
    if (c.profile !== s.profile) atFrame(i,"Ориентация назначения не совпадает с форматом серии.");
    const item = resolve(pack,c);
    if (!item || c.top !== 0 || !/^[a-f0-9]{64}\.png$/.test(item.v.files[methodOf(s)]))
      return atFrame(i,"Проверьте ревизию, ракурс, карту, формат, зеркало и кадрирование.");
    const {p,v} = item;
    const automatic = s.mode !== "manual" && !row.locked;
    if (automatic) {
      if (p.art !== "accepted" || !eligible(v,s) || c.zoom !== 1 || c.x || c.y || c.mirror)
        atFrame(i,"Нет допуска Auto для этой позы, композиции или ракурса.");
      if (used.has(p.id) && !s.repeats) atFrame(i,"Разрешите повторы или выберите другую позу.");
      used.add(p.id);
    }
  });
}
function tie(key: string) {
  let n=2166136261;
  for (const ch of key) n=Math.imul(n ^ ch.charCodeAt(0),16777619);
  n=Math.imul(n ^ (n>>>16),2246822507);
  return ((n ^ (n>>>13))>>>0)/4294967296;
}
const themes: Record<string,RegExp> = {
  motion:/шага|под[иі]ум|динами|walk|runway|flowing/i, lying:/сон|шелк|шёлк|dream|silk|quiet/i,
  portrait:/портрет|украш|portrait|jewel/i, chair:/бархат|velvet|сидя|seated/i,
  standing:/плать|gown|standing/i, wall:/стен|wall/i, kneeling:/колен|kneel/i,
};
export function selectSeries(pack: Catalog, s: Control, models: readonly string[], theme="", history: RecentPose[]=[]) {
  const pool=candidates(pack,s);
  const rows=s.rows.slice();
  const fixed=rows.filter(r=>r.locked);
  const used=new Set(fixed.map(r=>r.choice?.pose));
  const angles=new Set(fixed.map(r=>resolve(pack,r.choice)?.v.angles[0]));
  const families=new Set(fixed.map(r=>resolve(pack,r.choice)?.p.category));
  rows.forEach((r,i)=>{
    if (r.locked) return;
    if (models[i]!==model) atFrame(i,"Для Auto нужен Crimson Oath v0.3.");
    const fresh=pool.filter(p=>!used.has(p.id));
    const options=fresh.length ? fresh : s.repeats ? pool : [];
    if (!options.length) atFrame(i,"Недостаточно поз. Доступно "+pool.length+". Выберите Manual или Free"+(pool.length?" либо разрешите повторы.":"."));
    const score=(p:typeof pool[number])=>{
      const recent=history.slice(0,16).filter(h=>h.pose===p.id);
      return tie(s.seed+":"+i+":"+p.id) - recent.length*1.4
        - history.slice(0,8).filter(h=>h.family===p.category).length*.45
        + recent.reduce((a,h)=>a+((h.rating??3)-3)*.12,0)
        - (families.has(p.category)?2:0) - (r.choice?.pose===p.id?1:0)
        + (themes[p.category]?.test(theme)?1.2:0);
    };
    const p=options.sort((a,b)=>score(b)-score(a))[0];
    const rank=(v:View)=>tie(s.seed+":"+i+":"+p.id+":"+v.id) - (angles.has(v.angles[0])?2:0)
      - v.projection.warnings.length*.3 + (v.id===p.recommended?0.2:0);
    const v=p.views.filter(v=>eligible(v,s)).sort((a,b)=>rank(b)-rank(a))[0];
    const reason=[used.has(p.id)?"Повтор разрешён":"Новая поза в серии",
      !angles.has(v.angles[0])?"новый угол":"совместимый угол",
      themes[p.category]?.test(theme)?"по теме":"",
      history.slice(0,16).some(h=>h.pose===p.id)?"уже использована недавно":""].filter(Boolean).join(" · ");
    rows[i]={id:r.id,locked:false,choice:choose(pack,p,s.profile,v),reason};
    used.add(p.id); angles.add(v.angles[0]); families.add(p.category);
  });
  checkControl(pack,{...s,rows},models);
  return rows;
}
export function visible(v:View,c:Choice) {
  const {point,corners}=layout(v,c);
  const marks=Object.entries(v.projection.landmarks).map(([name,[x,y]])=>{
    const [u,w]=point(x,y);
    const label=c.mirror?name.replace(/\.[LR]$/,t=>t===".L"?".R":".L"):name;
    return {label,inside:u>=0 && u<=1 && w>=0 && w<=1};
  });
  return {marks,corners};
}
