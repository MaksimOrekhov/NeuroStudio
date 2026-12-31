import type { ResolvedSettings } from "../../../src/composition";
import { choose, layout, resolve, supports, type Catalog, type Choice, type Scene, type View } from "./core";

import {trialMethod} from "./research";
export const algorithm = "studio-1";
export const model = "crimson-oath-v03";
export type Control = {
  profile: import("./core").Profile;
  native?: boolean;
  trial?:boolean;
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
  return supports(v, s.profile) && v.art === "accepted" && v.geometry === "Ready" && v.anima &&
    /^[a-f0-9]{64}\.png$/.test(v.files[methodOf(s)]);
}
export function candidates(pack: Catalog, s: Control) {
  if (s.profile !== "portrait" && s.profile !== "landscape") return [];
  if(s.trial&&pack.version===6)return pack.poses.map(p=>({...p,views:p.views.filter(v=>
    supports(v,s.profile)&&!!trialMethod(p.id,p.revision,v,s.profile))})).filter(p=>p.views.length);
  return pack.poses.filter(p => p.art === "accepted" && p.views.some(v => eligible(v, s)));
}
// A lock protects the choice. It does not change the provenance of that choice.
export function seriesMode(rows: Scene[]): Control["mode"] {
  const locked = rows.some(r => r.locked);
  if (locked) return rows.every(r => r.locked) ? "manual" : "mixed";
  if (!rows.some(r => r.origin === "auto")) return "manual";
  return rows.some(r => r.origin === "manual") ? "mixed" : "auto";
}
export function migrateOrigins(rows: Scene[], seed?: number) {
  for (const row of rows) {
    if (!row.choice) {
      row.locked = false;
      delete row.origin;
      delete row.selectionSeed;
      delete row.reason;
    } else if (row.origin === undefined) {
      // Old unlocked rows in a seeded draft must pass strict Auto validation.
      row.origin = !row.locked && Number.isSafeInteger(seed) ? "auto" : "manual";
      if (row.origin === "auto") row.selectionSeed = seed;
    }
  }
}
export function checkControl(pack: Catalog, s: Control, models: readonly string[], wallpapers=false, research=false) {
  if(s?.trial!==undefined&&(!research||s.trial!==true||pack.version!==6||s.method!=='recommended'))atFrame(0,'Для исследовательского Auto нужны каталог v6 и рекомендованный адаптер.');
  if (!s || !(wallpapers?["portrait","landscape","mobile","desktop"]:["portrait","landscape"]).includes(s.profile) ||
    (s.native!==undefined && (typeof s.native!=="boolean" || !["mobile","desktop"].includes(s.profile))) || !["manual", "auto", "mixed"].includes(s.mode) ||
    !["recommended", "rgb", "outline"].includes(s.method) || !Array.isArray(s.rows) ||
    s.rows.length !== models.length || models.length < 1 || models.length > 4 ||
    (s.repeats !== undefined && typeof s.repeats !== "boolean"))
    atFrame(0, "Проверьте режим, формат и число активных сцен (1–4).");
  if (s.mode === "mixed" && !s.rows.some(r => r?.locked)) atFrame(0,"Закрепите ручной кадр или заполните свободные кадры заново.");
  const ids = new Set<string>();
  const used = new Set(s.rows.filter(r => r?.locked).map(r => r.choice?.pose));
  s.rows.forEach((row, i) => {
    if (models[i] !== model) atFrame(i, "Для этой модели нет проверенного профиля. Выберите Crimson Oath v0.3.");
    if (!row || typeof row.id !== "string" || !/^[\w-]{1,64}$/.test(row.id) || ids.has(row.id) ||
      typeof row.locked !== "boolean" || (row.locked && s.mode === "auto")) atFrame(i, "Проверьте ID сцены и закрепление.");
    ids.add(row.id);
    const c = row.choice;
    if (!c) return atFrame(i, "Назначьте позу.");
    if (c.profile !== s.profile) atFrame(i, "Ориентация назначения не совпадает с форматом серии.");
    const pose = pack.poses.find(p=>p.id===c.pose);
    if (!pose || pose.revision!==c.revision || c.pack!==pack.id || c.version!==pack.version)
      return atFrame(i, "Не найдена ревизия позы или версия каталога.");
    const view = pose.views.find(v=>v.id===c.view);
    if (!view) return atFrame(i, "Не найден выбранный ракурс.");
    if (!view.formats.includes(s.profile)) return atFrame(i, "Ракурс не поддерживает выбранный формат.");
    if (c.mirror && !view.mirror) return atFrame(i, "Ракурс нельзя отражать.");
    const item = resolve(pack, c);
    if (!item || typeof c.profile !== "string" || (c.profile!=="mobile" && c.top !== 0) || !/^[a-f0-9]{64}\.png$/.test(item.v.files[methodOf(s)]))
      return atFrame(i, "Проверьте ревизию, ракурс, карту, формат, зеркало и кадрирование.");
    const { p, v } = item;
    // The pre-R1 Manual contract did not have an origin. Never infer Auto from display text.
    if (row.origin !== undefined && row.origin !== "manual" && row.origin !== "auto")
      atFrame(i, "Неизвестный источник назначения.");
    const automatic = row.origin === "auto";
    if (s.mode !== "manual" && !row.locked && !automatic)
      atFrame(i, "Свободный кадр требует подбора. Закрепите вручную или подберите заново.");
    if (automatic && (s.algorithm !== algorithm || !Number.isSafeInteger(s.seed) || s.seed! < 0 ||
        !Number.isSafeInteger(row.selectionSeed) || row.selectionSeed! < 0))
      atFrame(i, "Подберите позы заново для текущей версии алгоритма.");
    if (automatic) {
      if (s.profile==="mobile" || s.profile==="desktop" || (s.trial?!trialMethod(p.id,p.revision,v,s.profile):p.art !== "accepted" || !eligible(v, s)) || layout(v, c).corners.some(pair => pair.some(x => x < 0 || x > 1)) || c.zoom !== 1 || c.x || c.y || c.mirror)
        atFrame(i, "Нет допуска Auto для этой позы, композиции или ракурса.");
      if (!row.locked && used.has(p.id) && !s.repeats) atFrame(i, "Разрешите повторы или выберите другую позу.");
      used.add(p.id);
    }
  });
  if (seriesMode(s.rows) !== s.mode) atFrame(0, "Режим серии не соответствует назначениям.");
}
function tie(key: string) {
  let n = 2166136261;
  for (const ch of key) n = Math.imul(n ^ ch.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 16), 2246822507);
  return ((n ^ (n >>> 13)) >>> 0) / 4294967296;
}
const themes: Record<string, RegExp> = {
  motion: /шага|под[иі]ум|динами|walk|runway|flowing/i, lying: /сон|шелк|шёлк|dream|silk|quiet/i,
  portrait: /портрет|украш|portrait|jewel/i, chair: /бархат|velvet|сидя|seated/i,
  standing: /плать|gown|standing/i, wall: /стен|wall/i, kneeling: /колен|kneel/i,
};
export function fitsFamily(family: string, pose = "") {
  const match = pose.replaceAll("_", " ").toLowerCase();
  if (/^sitting on the floor/.test(match)) return family === "floor";
  if (/^sitting on a (chair|bench)/.test(match)) return family === "chair";
  if (/^leaning against a wall/.test(match)) return family === "wall";
  if (/^walking/.test(match)) return family === "motion";
  if (/^kneeling/.test(match)) return family === "kneeling";
  if (/^lying/.test(match)) return family === "lying";
  if (/^standing/.test(match)) return ["standing", "portrait", "wall"].includes(family);
  return true;
}
// Soft preferences only. Manual locks and brief constraints take precedence.
const clusters = [
  ["standing-raised","morning-stretch","afterglow"],
  ["weight-shift","quiet-resolve","last-light"],
  ["graceful-gesture","scent-of-spring","silent-wish","under-the-moon"],
  ["balcony","invitation","side-seat"], ["windblown","side-saddle","rest-stop"],
  ["doorway","street-light","slow-farewell"], ["prone-rest","poolside"]
];
export function relatedPose(a: string, b?: string) {
  return !!b && (a===b || clusters.some(group=>group.includes(a) && group.includes(b)));
}
export function selectSeries(pack: Catalog, s: Control, models: readonly string[], theme = "", history: RecentPose[] = [], requirements: ResolvedSettings[] = [], favorites:readonly string[] = []) {
  const rows = allocate(pack,s,models,theme,history,requirements,candidates(pack,s),v=>!!s.trial||eligible(v,s),favorites);
  checkControl(pack, { ...s, mode: seriesMode(rows), rows }, models,false,!!s.trial);
  return rows;
}

// Offline review only. Never return an executable Control or change acceptance.
export function simulateSeries(pack: Catalog, s: Control, models: readonly string[], shortlist: string[]) {
  const keys=new Set(shortlist);
  const pool=pack.poses.map(p=>({...p,views:p.views.filter(v=>
    keys.has(p.id+"/"+v.id) && v.geometry==="Ready" && supports(v,s.profile)
  )})).filter(p=>p.views.length);
  return allocate(pack,s,models,"",[],[],pool,()=>true).map(r=>({
    pose:r.choice!.pose,view:r.choice!.view,locked:r.locked
  }));
}
function allocate(pack: Catalog,s: Control,models:readonly string[],theme:string,history:RecentPose[],
 requirements:ResolvedSettings[],pool:Catalog["poses"],allowed:(v:View)=>boolean,favorites:readonly string[]=[]){
  const rows = s.rows.slice();
  const fixed = rows.filter(r => r.locked);
  const used = new Set(fixed.map(r => r.choice?.pose));
  const angles = new Set(fixed.map(r => resolve(pack, r.choice)?.v.angles[0]));
  const families = new Set(fixed.map(r => resolve(pack, r.choice)?.p.category));
  // Allocate scarce positions first, then choose cameras independently.
  const open = rows.flatMap((r, i) => {
    const req = requirements[i];
    const compatible = pool.filter(p => fitsFamily(p.category, req?.pose) &&
      (!req?.framing || ["full_body", "wide_environmental_composition"].includes(req.framing)) &&
      !req?.excludedCrops?.includes("full_body"));
    return r.locked ? [] : [{ r, i, compatible }];
  }).sort((a, b) => a.compatible.length - b.compatible.length);
  const selected = open.map(({ r, i, compatible }) => {
    if (models[i] !== model) atFrame(i, "Для Auto нужен Crimson Oath v0.3.");
    const fresh = compatible.filter(p => !used.has(p.id));
    const options = fresh.length ? fresh : s.repeats ? compatible : [];
    if (!options.length) atFrame(i, "Недостаточно поз. Доступно " + compatible.length + ". Выберите Manual или Free" + (compatible.length ? " либо разрешите повторы." : "."));
    const score = (p: typeof pool[number]) => {
      const recent = history.slice(0, 16).filter(h => h.pose === p.id);
      // Only influence ranking. A mention of clothes or props is not a hard constraint.
      const support=/wall|стен|колонн|двер/iu.test(theme)&&/wall|vertical/i.test(p.support);
      const skirt=/long (dress|skirt)|платье в пол|длинн.{0,6}юбк/iu.test(theme);
      const object=/букет|зонт|сумк|bouquet|umbrella|handbag/iu.test(theme);
      const soft=s.trial?Number(support)*.6+Number(favorites.includes(p.id))*.3
        -Number(skirt&&/kneel|dynamic|running/i.test(p.category))*.55
        -Number(object&&/both palms|both hands|folded/i.test(p.hands??""))*.55:0;
      return soft + tie(s.seed + ":" + i + ":" + p.id) - recent.length * 1.4
        - ([...used].some(id=>relatedPose(p.id,id)) ? 4 : 0)
        - history.slice(0,4).filter(h=>h.pose!==p.id && relatedPose(p.id,h.pose)).length * .6
        - history.slice(0, 8).filter(h => h.family === p.category).length * .45
        + recent.reduce((a, h) => a + ((h.rating ?? 3) - 3) * .12, 0)
        - (families.has(p.category) ? 2 : 0) - (r.choice?.pose === p.id ? 1 : 0)
        + (themes[p.category]?.test(theme) ? 1.2 : 0);
    };
    const p = options.sort((a, b) => score(b) - score(a))[0];
    const repeat = used.has(p.id);
    used.add(p.id); families.add(p.category);
    return { i, p, repeat };
  });
  for (const { i, p, repeat } of selected) {
    const rank = (v: View) => tie(s.seed + ":" + i + ":" + p.id + ":" + v.id) - (angles.has(v.angles[0]) ? 2 : 0)
      - v.projection.warnings.length * .3 + (v.id === p.recommended ? 0.2 : 0);
    const v = p.views.filter(allowed).sort((a, b) => rank(b) - rank(a))[0];
    const reason = [repeat ? "Повтор разрешён" : "Новая поза в серии",
    !angles.has(v.angles[0]) ? "новый угол" : "совместимый угол",
    themes[p.category]?.test(theme) ? "по теме" : "",
    s.trial&&favorites.includes(p.id)?"из избранного":"",
    history.slice(0, 16).some(h => h.pose === p.id) ? "уже использована недавно" : ""].filter(Boolean).join(" · ");
    rows[i] = { id: rows[i].id, locked: false, origin: "auto", selectionSeed: s.seed, choice: choose(pack, p, s.profile, v), reason };
    angles.add(v.angles[0]);
  }
  return rows;
}
export function visible(v: View, c: Choice) {
  const { point, corners } = layout(v, c);
  const marks = Object.entries(v.projection.landmarks).map(([name, [x, y, state]]) => {
    const [u, w] = point(x, y);
    const label = c.mirror ? name.replace(/\.[LR]$/, t => t === ".L" ? ".R" : ".L") : name;
    return { label, state, inside: u >= 0 && u <= 1 && w >= 0 && w <= 1 };
  });
  return { marks, corners };
}
