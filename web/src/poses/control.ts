import type { ResolvedSettings } from "../../../src/composition";
import { choose, lookupPose, layout, profiles, resolve, supports, type Catalog, type Choice, type Pose, type Scene, type View } from "./core";
import { fitWallpaper } from "./wallpaper";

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
export type RecentPose = { pose: string; family: string; rating?: number; profile?:Control["profile"]; series?:string; position?:number };
export const methodOf = (s: Control) => s.method === "outline" ? "outline" : "rgb";
export const atFrame = (i: number, message: string): never => { throw Error("Кадр " + (i + 1) + ". " + message); };
export function eligible(v: View, s: Control) {
  return supports(v, s.profile) && v.art === "accepted" && v.geometry === "Ready" && v.anima &&
    /^[a-f0-9]{64}\.png$/.test(v.files[methodOf(s)]);
}
export function candidates(pack: Catalog, s: Control) {
  if (s.trial) {
    if(pack.version !== 6 || s.native || s.method !== "recommended") return [];
    return pack.poses.map(p=>({...p,views:p.views.filter(v=>
      supports(v,s.profile)&&!!trialMethod(p.id,p.revision,v,s.profile))})).filter(p=>p.views.length);
  }
  if (s.profile !== "portrait" && s.profile !== "landscape") return [];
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
    const pose = lookupPose(pack,c.pose);
    if (!pose || pose.revision!==c.revision || c.pack!==pack.id || c.version!==pack.version)
      return atFrame(i, "Не найдена ревизия позы или версия каталога.");
    const view = pose.views.find(v=>v.id===c.view);
    if (!view) return atFrame(i, "Не найден выбранный ракурс.");
    if (!view.formats.includes(s.profile)) return atFrame(i, "Ракурс не поддерживает выбранный формат.");
    if (c.mirror && !view.mirror) return atFrame(i, "Ракурс нельзя отражать.");
    const item = resolve(pack, c);
    const adapter = s.trial && row.origin==="auto" ? trialMethod(pose.id,pose.revision,view,s.profile,row.locked) : methodOf(s);
    if (!item || typeof c.profile !== "string" || (c.profile!=="mobile" && c.top !== 0) || !adapter || !/^[a-f0-9]{64}\.png$/.test(item.v.files[adapter]))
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
      const wallpaper = s.profile==="mobile" || s.profile==="desktop";
      const expected = automaticChoice(pack,p,v,s.profile);
      const matches=(e:Choice)=>c.zoom===e.zoom && c.x===e.x && c.y===e.y && c.top===e.top;
      const legacyFit=s.profile==="mobile" && !matches(expected) && matches(automaticChoice(pack,p,v,s.profile,true));
      if ((wallpaper && (!s.trial || s.native)) || (!s.trial && (p.art !== "accepted" || !eligible(v,s))) ||
          layout(v,c).corners.some(pair=>pair.some(x=>x<0 || x>1)) ||
          (!matches(expected) && !legacyFit) || c.mirror)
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
  ["elegant-contrapposto","weight-shift","quiet-resolve","last-light"],
  ["soft-portrait","graceful-gesture","scent-of-spring","silent-wish","under-the-moon"],
  ["graceful-seat","balcony","invitation","side-seat"], ["windblown","side-saddle","rest-stop"],
  ["lounge-elegance","side-recline","dreaming"], ["relaxed-floor-seat","floor-recline"],
  ["quiet-confidence","doorway","street-light","slow-farewell"], ["prone-rest","poolside"]
];
export function relatedPose(a: string, b?: string) {
  return !!b && (a===b || clusters.some(group=>group.includes(a) && group.includes(b)));
}
function automaticChoice(pack: Catalog, p: Pose, v: View, profile: Control["profile"],legacyMobile=false) {
  const c = choose(pack,p,profile,v);
  if (profile==="mobile") {
    const fit=fitWallpaper(v,c,{legacyMobile});
    return {...fit,zoom:Math.min(.88,fit.zoom)};
  }
  if (profile!=="desktop") return c;
  if (p.category==="lying" || v.default==="landscape") return fitWallpaper(v,c,{placement:"center"});
  c.x=p.id==="wall-rest" ? .15 : 0;
  c.zoom=.94;
  return fitWallpaper(v,c,{pinned:{x:true,zoom:true}});
}
// Compare the projected figure in source pixels, relative to its longest
// dimension. Measure direct and reflected poses so a mirror is not novelty.
export function projectionSimilarity(a: View, b: View) {
  function normalized(v: View) {
    const [w,h]=profiles[v.default].control;
    const [l,t,r,d]=v.projection.margins;
    const width=w*(1-l-r), height=h*(1-t-d), unit=Math.max(width,height);
    const coords=(name:string) => {
      const joint=v.projection.landmarks[name];
      return joint && [((joint[0]-l)*w-width/2)/unit, ((joint[1]-t)*h-height/2)/unit];
    };
    return {coords, aspect: (width-height)/unit};
  }
  const first=normalized(a), second=normalized(b);
  const compare=(mirror:boolean) => {
    let distance=0, count=0;
    for (const key of ["head","wrist.L","wrist.R","foot.L","foot.R"]) {
      const left=first.coords(key);
      const right=second.coords(mirror?key.replace(/\.[LR]$/,s=>s===".L"?".R":".L"):key);
      if (!left || !right) continue;
      distance+=Math.hypot(left[0]-(mirror?-1:1)*right[0],left[1]-right[1]);
      count++;
    }
    if (count<3) return 0;
    const delta=distance/count+Math.abs(first.aspect-second.aspect)*.15;
    return Math.max(0,1-5*delta);
  };
  return Math.max(compare(false),compare(true));
}
function contextScore(p: Pose, theme: string) {
  const wall=/wall|стен|колонн|двер/iu.test(theme);
  const seat=/диван|скамь|кресл|стул|bench|chair|sofa|couch/iu.test(theme);
  const skirt=/long (dress|skirt)|gown|платье в пол|длинн.{0,8}(юбк|плать)/iu.test(theme);
  const object=/букет|зонт|сумк|bouquet|umbrella|handbag/iu.test(theme);
  const shoes=/boot|heel|shoe|обув|туфл|сапог|каблук/iu.test(theme);
  const portrait=/eyes|smile|expression|глаза|улыбк|выражени/iu.test(theme);
  const hands=p.hands??"";
  return Number(wall && p.category==="wall")*.65 + Number(seat && p.category==="chair")*.65
    - Number(skirt && ["kneeling","motion","floor"].includes(p.category))*.55
    - Number(skirt && /waist|hip|sweep|thigh/i.test(hands))*.4
    - Number(object && /both palms|both hands|folded|supporting|palms behind/i.test(hands))*.55
    - Number(shoes && ["kneeling","lying"].includes(p.category))*.5
    + Number(portrait && p.category==="portrait")*.4;
}
function compatiblePose(p:Pose,req?:ResolvedSettings) {
  return fitsFamily(p.category,req?.pose) &&
    (!req?.framing || ["full_body","wide_environmental_composition"].includes(req.framing)) &&
    !req?.excludedCrops?.includes("full_body");
}
export function selectionReport(pack:Catalog,s:Control,requirements:ResolvedSettings[]=[],history:RecentPose[]=[]) {
  const views=pack.poses.flatMap(p=>p.views);
  const supported=views.filter(v=>supports(v,s.profile));
  const pool=candidates(pack,s);
  const locked=new Set(s.rows.filter(r=>r.locked).map(r=>r.choice?.pose));
  const open=s.rows.flatMap((r,i)=>r.locked ? [] : [pool.filter(p=>compatiblePose(p,requirements[i]) && !locked.has(p.id))]);
  const unused=new Set(open.flat().map(p=>p.id));
  return {total:views.length,supported:supported.length,ready:supported.filter(v=>v.geometry==="Ready").length,
    pool:pool.length,unique:unused.size,counts:open.map(row=>row.length),limited:open.length>0 && unused.size<=open.length,
    previous:previousSequence(history,s.profile)};
}
function previousSequence(history:RecentPose[],profile:Control["profile"]) {
  const series=history.find(h=>h.profile===profile && h.series)?.series;
  const order=new Map<number,string>();
  if(series) for (const h of history) {
    if(h.series===series && h.profile===profile && h.position!==undefined && !order.has(h.position))
      order.set(h.position,h.pose);
  }
  return [...order].sort(([a],[b])=>a-b).map(([,id])=>id);
}
export function selectSeries(pack: Catalog, s: Control, models: readonly string[], theme = "", history: RecentPose[] = [], requirements: ResolvedSettings[] = [], favorites:readonly string[] = []) {
  const rows = allocate(pack,s,models,theme,history,requirements,candidates(pack,s),v=>!!s.trial||eligible(v,s),favorites);
  // The trusted backend separately checks the actual feature flags.
  checkControl(pack, { ...s, mode: seriesMode(rows), rows }, models,!!s.trial,!!s.trial);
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
  const previous=previousSequence(history,s.profile);
  const recentOrders=[...new Set(history.filter(h=>h.profile===s.profile && h.series).map(h=>h.series))]
    .slice(1,4).map(series=>previousSequence(history.filter(h=>h.series===series),s.profile));
  const fixed = rows.filter(r => r.locked);
  const used = new Set(fixed.map(r => r.choice?.pose));
  const angles = new Set(fixed.map(r => resolve(pack, r.choice)?.v.angles[0]));
  const families = new Set(fixed.map(r => resolve(pack, r.choice)?.p.category));
  const picked = fixed.flatMap(row=> {
    const entry=resolve(pack,row.choice);
    return entry?[entry]:[];
  });
  // Allocate scarce positions first, ranking only views that survived the hard filters.
  const open = rows.flatMap((r, i) => {
    const req = requirements[i];
    const compatible = pool.filter(p => compatiblePose(p,req));
    return r.locked ? [] : [{ r, i, compatible }];
  }).sort((a, b) => a.compatible.length - b.compatible.length);
  for (const { r, i, compatible } of open) {
    if (models[i] !== model) atFrame(i, "Для Auto нужен Crimson Oath v0.3.");
    const fresh = compatible.filter(p => !used.has(p.id));
    const permitted = fresh.length ? fresh : s.repeats ? compatible : [];
    // Never change a lock or relax a brief to vary the previous collection.
    const alternatives=permitted.filter(p=>p.id!==previous[i]);
    let options=alternatives.length ? alternatives : permitted;
    // Break short cycles even when every pose from a small pool must be used.
    // With four candidates and four slots, excluding three previous orders
    // forces the same fourth permutation on every cycle. Keep the last
    // collection distinct and let the seed vary older placements instead.
    for (const order of (pool.length <= rows.length ? [] : recentOrders)) {
      const novel=options.filter(p=>p.id!==order[i]);
      if(novel.length)options=novel;
    }
    if (!options.length) atFrame(i, "Недостаточно поз. Доступно " + compatible.length + ". Выберите Manual или Free" + (compatible.length ? " либо разрешите повторы." : "."));
    const rank = (p: Pose, v: View) => {
      const similar=s.trial ? Math.max(0,...picked.map(item=>projectionSimilarity(v,item.v))) : 0;
      const sameDirection=s.trial ? picked.filter(item=>Math.sign(item.v.angles[0])===Math.sign(v.angles[0])).length : 0;
      return tie(s.seed + ":" + i + ":" + p.id + ":" + v.id) - (angles.has(v.angles[0]) ? 2 : 0)
        - v.projection.warnings.length * .3 + (v.id === p.recommended ? 0.2 : 0)
        - similar*2 - sameDirection*.2;
    };
    const score = (p: typeof pool[number], v: View) => {
      const recent = history.slice(0, 16).filter(h => h.pose === p.id);
      const confirmed=s.profile==="portrait" && ["standing-raised","seated-cross","wall-rest"].includes(p.id);
      const soft=s.trial ? contextScore(p,theme)+Number(favorites.includes(p.id))*.3 + Number(confirmed)*.45
        + rank(p,v)*.5 - picked.filter(item=>item.p.id===p.id).length*2
        - Number(picked.at(-1)?.p.id===p.id)*3 : 0;
      const last=pack.poses.find(q=>q.id===previous[i]);
      const gesture=last?.hands && p.hands===last.hands ? .55 : 0;
      const lastView=last?.views.find(x=>x.id===last.recommended);
      const similar=lastView ? projectionSimilarity(v,lastView) : 0;
      return soft + tie(s.seed + ":" + i + ":" + p.id) - recent.length * 1.4
        - gesture - similar*.65 - Number(last?.category===p.category)*.45
        - ([...used].some(id=>relatedPose(p.id,id)) ? 4 : 0)
        - history.slice(0,4).filter(h=>h.pose!==p.id && relatedPose(p.id,h.pose)).length * .6
        - history.slice(0, 8).filter(h => h.family === p.category).length * .45
        + recent.reduce((a, h) => a + ((h.rating ?? 3) - 3) * .12, 0)
        - (families.has(p.category) ? 2 : 0) - (r.choice?.pose === p.id ? 1 : 0)
        + (themes[p.category]?.test(theme) ? 1.2 : 0);
    };
    const {p,v}=options.map(p=>{
      const v=p.views.filter(allowed).sort((a,b)=>rank(p,b)-rank(p,a))[0];
      return {p,v,score:score(p,v)};
    }).sort((a,b)=>b.score-a.score)[0];
    const repeat = used.has(p.id);
    used.add(p.id); families.add(p.category);
    picked.push({p,v});
    const reason = [repeat ? "Повтор разрешён" : "Новая поза в серии",
    !angles.has(v.angles[0]) ? "новый угол" : "совместимый угол",
    themes[p.category]?.test(theme) ? "по теме" : "",
    s.trial && s.profile==="desktop" && p.category!=="lying"
      ? "Экспериментально. Проверьте обувь у панели задач" : "",
    s.trial&&favorites.includes(p.id)?"из избранного":"",
    history.slice(0, 16).some(h => h.pose === p.id) ? "уже использована недавно" : ""].filter(Boolean).join(" · ");
    rows[i] = { id: rows[i].id, locked: false, origin: "auto", selectionSeed: s.seed, choice: automaticChoice(pack,p,v,s.profile), reason };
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
