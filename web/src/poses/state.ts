import { computed, reactive, ref, watch, shallowRef } from "vue";
import { resolveComposition } from "../../../src/composition";
import { seriesMode, migrateOrigins, algorithm, candidates, checkControl, selectSeries, selectionReport, type Control, type RecentPose } from "./control";
import { quality, app, order, form, go, guardPoseEditor, assigned, ui, toast } from "../store";
import {
  blank,
  copy,
  choose,
  resolve,
  assign,
  resize,
  hasAssignments,
  clearAssignments,
  validDraft,
  validChoice,
  preferred,
  upgrade,
  validate,
  type Choice,
  type Catalog,
  type Draft,
  type Pose,
  type Profile,
  type View,
  type Scene,
} from "./core";

const KEY = "neurostudio.pose.v1";
type Saved = { views?:Record<string,Choice>; profile?:Control["profile"]; method?:Control["method"]; repeats?:boolean; draft: Draft; stars: string[]; manual: boolean; selection?: Choice };
let snapshot: string | null = null;
let damaged = false;
function read(): Saved {
  try {
    snapshot = localStorage.getItem(KEY);
    const data = JSON.parse(snapshot || "null");
    if (data && validDraft(data.draft) && Array.isArray(data.stars) &&
      data.stars.every((id: unknown) => typeof id === "string")) {
      data.manual = data.manual === true && hasAssignments(data.draft);
      migrateOrigins(data.draft.scenes,data.draft.seed);
      if (!validChoice(data.selection)) delete data.selection;
      return data;
    }
    if (snapshot) {
      damaged = true;
      const stars = Array.isArray(data?.stars) ? data.stars.filter((s: unknown) => typeof s === "string") : [];
      return { draft: blank(form.frames), stars, manual: false };
    }
  } catch { damaged = !!snapshot; }
  return { draft: blank(form.frames), stars: [], manual: false };
}
export const saved = reactive(read());
export const pack = shallowRef<Catalog>({ id: "", version: 0, poses: [] });
export const loading = ref(false),
  failure = ref(""),
  broken = reactive(new Set<string>());
export const studio = reactive({
  work: null as Draft | null,
  gallery: true,
  active: saved.draft.scenes[0].id,
  selection: undefined as Choice | undefined,
  edit: undefined as Choice | undefined,
  base: "",
  query: "",
  group: "all",
  sort: "default",
  angle: "",
  profile: "",
  crop: "",
  compatible: false,
  quick: "all",
  scroll: 0,
  ribbon: 0,
  grid: 0,
  conflict: false,
});
export const draft = computed(() => studio.work ?? saved.draft);
export const scenes = computed(() => draft.value.scenes.slice(0, draft.value.count));
export const active = computed(() => scenes.value.find((s) => s.id === studio.active) ?? scenes.value[0]);
export const selected = computed(() => resolve(pack.value, studio.selection));
export const editing = computed(() => resolve(pack.value, studio.edit));
export const manualCount = computed(
  () => saved.draft.scenes.slice(0, saved.draft.count).filter((s) => s.choice).length,
);
export const enabled = computed(()=>app.status?.poseControl===true);
export const target = computed<Profile>(() =>
  form.resolutionProfile === "wallpaper"
    ? "mobile"
    : form.resolutionProfile === "desktop"
      ? "desktop"
      : enabled.value && saved.profile==="landscape" ? "landscape" : "portrait",
);
export function modelConflict(index: number) {
  return assigned.value[index] && assigned.value[index] !== "crimson-oath-v03";
}
export const compatible = (v: View) => v.formats.includes(target.value);
export const url = (v: View, kind: string) => "/poses/" + v.files[kind];
export const dirty = computed(() => !!studio.work && studio.work.generation !== saved.draft.generation);
function confirmExit() {
  const original = studio.gallery ? studio.selection : active.value.choice;
  return studio.conflict || (!dirty.value && (!studio.edit || JSON.stringify(studio.edit) === JSON.stringify(original))) ||
    window.confirm("Выйти без применения? Несохранённые изменения серии и композиции будут потеряны.");
}
guardPoseEditor(confirmExit);
function conflict() {
  studio.conflict = true;
  toast("Черновик изменён в другом окне. Обновите страницу.");
}
function persist() {
  if (studio.conflict) return;
  try {
    if (localStorage.getItem(KEY) !== snapshot) return conflict();
    if (damaged && snapshot) {
      localStorage.setItem(KEY + ".recovery", snapshot);
      damaged = false;
    }
    const next = JSON.stringify(saved);
    localStorage.setItem(KEY, next);
    snapshot = next;
  } catch {
    toast("Черновик доступен только в этом окне");
  }
}
function save() {
  if (typeof navigator !== "undefined" && navigator.locks)
    void navigator.locks.request(KEY, persist).catch(() => toast("Не удалось сохранить черновик"));
  else persist();
}
watch(saved, save, { deep: true, flush: "post" });
watch(() => form.frames, (n) => {
  if (((enabled.value || !app.status) && saved.draft.scenes.some(s=>s.choice)) || studio.conflict || studio.work || !Number.isInteger(n) || n < 1 || n > 16) return;
  resize(saved.draft, n);
  if (!hasAssignments(saved.draft)) saved.manual = false;
});
if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.storageArea === localStorage && (e.key === KEY || e.key === null)) conflict();
  });
export async function fetchPack() {
  if (loading.value) return;
  loading.value = true;
  // Resolve the feature flag before migrating a saved v5 draft or consuming sessionStorage.
  if (!app.status && app.connection !== "lost") {
    await new Promise<void>(done => {
      const stop = watch(() => app.status || app.connection === "lost", ready => {
        if (ready) { stop(); done(); }
      });
    });
  }
  failure.value = "";
  try {
    const res = await fetch(app.status?.features?.refined?"/poses/refined.json":app.status?.features?.catalog?"/poses/candidates.json":"/poses/catalog.json", { cache: "no-cache" });
    if (!res.ok) throw Error();
    pack.value = validate(await res.json());
    broken.clear();
    if (!studio.conflict) {
      let changed = upgrade(pack.value, saved.selection);
      upgrade(pack.value, studio.selection);
      upgrade(pack.value, studio.edit);
      for(const liked of Object.values(saved.views??{}))upgrade(pack.value,liked);
      for (const scene of saved.draft.scenes) if (upgrade(pack.value, scene.choice)) changed = true;
      if (changed) {
        saved.draft.generation++;
        if (studio.work) {
          for (const scene of studio.work.scenes) upgrade(pack.value, scene.choice);
          studio.work.generation++;
        }
      }
    }
  } catch {
    failure.value = "Пакет поз недоступен. Проверьте установку.";
  } finally {
    loading.value = false;
  }
  if (pack.value.poses.length) restoreSession();
  if (studio.gallery && !studio.selection && pack.value.poses.length) {
    const p =
      pack.value.poses.find((p) => p.id === saved.selection?.pose) ?? pack.value.poses[1] ?? pack.value.poses[0];
    studio.selection = saved.selection?.pose === p.id && resolve(pack.value, saved.selection) ? copy(saved.selection!) : choose(pack.value, p);
  }
}
// Keep unconfirmed work local to this tab across a reload. Never replay it
// over a newer saved scene, even after clearing and reassigning the same pose.
const sessionKey = KEY + ".editing";
if (typeof window !== "undefined")
  window.addEventListener("pagehide", () => {
    try {
      if (ui.view === "poses" && !studio.conflict)
        sessionStorage.setItem(
          sessionKey,
          JSON.stringify({
            generation: saved.draft.generation,
            baseline: JSON.stringify(saved.draft),
            target: target.value,
            version: pack.value.version,
            ribbon: document.querySelector('.ps-strip > div')?.scrollLeft ?? studio.ribbon,
            work: studio.work,
            active: studio.active,
            gallery: studio.gallery,
            selection: studio.selection,
            edit: studio.edit,
            base: studio.base,
            angle:studio.angle,profile:studio.profile,crop:studio.crop,compatible:studio.compatible,
            query: studio.query,
            group: studio.group,
            grid: document.querySelector(".ps-grid")?.scrollTop ?? studio.grid,
          }),
        );
      else sessionStorage.removeItem(sessionKey);
    } catch {}
  });
function restoreSession() {
  try {
    const raw = sessionStorage.getItem(sessionKey);
    sessionStorage.removeItem(sessionKey);
    if (!raw || studio.work || studio.conflict) return;
    const x = JSON.parse(raw);
    if (
      x.generation !== saved.draft.generation || x.baseline !== JSON.stringify(saved.draft) ||
      x.target !== target.value || x.version !== pack.value.version ||
      (x.gallery && !resolve(pack.value, x.selection)) ||
      typeof x.gallery !== "boolean" ||
      (!x.gallery && !x.work)
    )
      return;
    if (x.work && (!validDraft(x.work) || x.work.generation < x.generation)) return;
    if (x.work) migrateOrigins(x.work.scenes,x.work.seed);
    if (!(x.work ?? saved.draft).scenes.some((row: Scene) => row.id === x.active)) return;
    Object.assign(studio, {
      work: x.work,
      ribbon: Number(x.ribbon) || 0,
      active: x.active,
      gallery: x.gallery,
      selection: x.selection,
      angle:String(x.angle||""),profile:String(x.profile||""),crop:String(x.crop||""),compatible:x.compatible===true,
      query: String(x.query || ""),
      group: String(x.group || "all"),
      grid: Number(x.grid) || 0,
    });
    if (resolve(pack.value, x.edit) && fingerprint() === x.base) {
      studio.base = x.base;
      studio.edit = x.edit;
    }
  } catch {}
}
export function favorite(id: string) {
  if (studio.conflict) return;
  if(saved.stars.includes(id) && saved.views)delete saved.views[id];
  else if(studio.selection?.pose===id)saved.views={...saved.views,[id]:copy(studio.selection)};
  saved.stars = saved.stars.includes(id) ? saved.stars.filter((x) => x !== id) : [...saved.stars, id];
}
export function setFree() {
  notice.value="";
  if (studio.conflict) {
    saved.manual = false;
    return;
  }
  if (saved.manual) saved.draft.generation++;
  saved.manual = false;
}
export function clearSeries() {
  if (studio.conflict || !window.confirm("Очистить серию? Все назначения, включая скрытые кадры, ракурсы, кадрирование и замки будут удалены. Избранное сохранится.")) return;
  clearAssignments(saved.draft);
  saved.manual = false;
  saved.selection = undefined;
  studio.selection = undefined;
  studio.work = null;
  studio.edit = undefined;
}
export function openSeries() {
  notice.value="";
  if (studio.conflict) return;
  studio.work = copy(saved.draft);
  studio.gallery = false;
  studio.edit = undefined;
  studio.active = active.value.id;
  studio.quick = "all";
  go("poses");
}
export function finish(apply: boolean) {
  if (!apply && !confirmExit()) return;
  notice.value="";
  if (apply && studio.work) {
    if (studio.conflict || scenes.value.some(({ choice }) => choice &&
      (choice.profile !== target.value || !resolve(pack.value, choice)))) return;
    const manual = hasAssignments(studio.work);
    if (manual !== saved.manual) studio.work.generation++;
    saved.draft = copy(studio.work);
    saved.manual = manual;
  }
  studio.work = null;
  studio.edit = undefined;
  studio.gallery = true;
  studio.selection = undefined;
  go("create");
}
export function openGallery() {
  studio.gallery = true;
  const c = active.value.choice;
  if (c && resolve(pack.value, c)) studio.selection = copy(c);
  else if (pack.value.poses.length)
    select(pack.value.poses.find((p) => p.views.some(compatible)) ?? pack.value.poses[0]);
}
export function select(p: Pose) {
  const liked=saved.views?.[p.id];
  if(liked && resolve(pack.value,liked) && (!studio.work||liked.profile===target.value)){
    studio.selection=copy(liked);return;
  }
  studio.selection = choose(pack.value, p, studio.work && preferred(p, target.value) ? target.value : undefined);
}
export function replace(c: Choice) {
  const item = resolve(pack.value, c);
  if (!item || broken.has(url(item.v, "full")) || studio.conflict || (studio.work && c.profile !== target.value)) return;
  notice.value="";
  assign(draft.value, active.value.id, c);
  if (studio.work) studio.gallery = false;
  else {
    saved.manual = true;
    saved.selection = copy(c);
    toast("Поза сохранена в черновике");
  }
}
export const notice=ref("");
const history=ref<RecentPose[]>([]);
let historyRequest=0;
watch(()=>app.status?.features?.refined?6:app.status?.features?.catalog?5:4,async on=>{
  if(on && pack.value.version!==on){
    if(loading.value)await new Promise<void>(done=>{const off=watch(loading,v=>{if(!v){off();done();}});});
    if(pack.value.id && pack.value.version!==on)await fetchPack();
  }
});
watch([enabled,()=>app.status?.run.status],async ([on])=>{
  const requestId=++historyRequest;
  if(!on) return;
  if(app.status?.run.status==="planning" || app.status?.run.status==="generating") return;
  if(!pack.value.id) void fetchPack();
  try {
    const res=await fetch("/api/poses/history");
    const rows=res.ok ? await res.json() : [];
    if(requestId===historyRequest) history.value=Array.isArray(rows)?rows:[];
  } catch { if(requestId===historyRequest) history.value=[]; }
},{immediate:true});
const confirmed=ref("");
const stamp=computed(()=>saved.draft.generation+"-"+form.frames);
watch(()=>form.frames,()=>{confirmed.value="";notice.value="";});
export function usePrefix(){ confirmed.value=stamp.value; notice.value=""; }
export const mismatch=computed(()=>(saved.manual || !!notice.value) && saved.draft.count!==form.frames && confirmed.value!==stamp.value);
export const trial=ref(false);
function request(d:Draft,n:number):Control {
  const rows=d.scenes.slice(0,Math.min(n,d.count));
  const automatic=rows.some(r=>r.origin==="auto");
  return {mode:seriesMode(rows),...(trial.value?{trial:true as const}:{}),
    method:saved.method??"recommended",profile:target.value as Control["profile"],
    ...(automatic?{seed:d.seed,algorithm,repeats:!!saved.repeats}:{}),rows};
}
export const activeMode=computed(()=>saved.manual?request(saved.draft,form.frames).mode:"free");
export const editorMode=computed(()=>seriesMode(scenes.value.slice(0,form.frames)));
export const modeLabel={manual:"Manual",auto:"Auto 3D",mixed:"Mixed",free:"Free"};
export const available=computed(()=>candidates(pack.value,request(draft.value,draft.value.count)).length);
export const report=computed(()=>{
  const n=Math.min(draft.value.count,form.frames);
  try {return selectionReport(pack.value,request(draft.value,n),resolveComposition(form,n),history.value);}
  catch {return undefined;}
});
export function fill(){
  notice.value="";
  const d=draft.value;
  const n=Math.min(d.count,form.frames);
  const s=request(d,n);
  const seed=crypto.getRandomValues(new Uint32Array(1))[0];
  const mode=s.rows.some(r=>r.locked)?"mixed":"auto";
  try {
    if(d.count!==form.frames && (d.count<form.frames || confirmed.value!==stamp.value)) throw Error("Согласуйте число кадров до подбора. Остальные назначения сохранятся.");
    if((target.value==="mobile"||target.value==="desktop") &&
       !(s.trial && app.status?.features?.research && app.status.features.wallpapers && app.status.features.premium && quality.premium))
      throw Error("Для подбора обоев включите исследовательский Auto и Premium ×2.");
    if(s.rows.every(r=>r.locked)) throw Error("Все активные кадры закреплены. Открепите нужные в серии.");
    const rows=selectSeries(pack.value,{...s,mode,seed,algorithm,repeats:!!saved.repeats},assigned.value.slice(0,n),form.theme,history.value,resolveComposition(form,n),saved.stars);
    const next={...d,scenes:[...rows,...d.scenes.slice(n)],seed,generation:d.generation+1};
    if(studio.work) studio.work=next;
    else {
      saved.draft=next;
      saved.manual=true;
      if(d.count!==form.frames) usePrefix();
    }
  } catch(e) {notice.value=(e as Error).message; }
}
export const launch=computed<{error?:string;control?:Control;warning?:string}>(()=>{
  if (!saved.manual && notice.value && !studio.work && !order.active && form.contentMode!=="scenery")
    return {error:notice.value};
  if (!saved.manual || order.active || form.contentMode==="scenery") return {};
  if (!enabled.value) return {error:"Только примерка"};
  if(studio.conflict) return {error:"Обновите страницу для сверки черновика."};
  if(mismatch.value) return {error:"В серии "+saved.draft.count+", для запуска "+form.frames+". Согласуйте число кадров."};
  if(form.poseMode==="auto") return {error:"Отключите текстовый каталог поз и Depth в настройках."};
  if(form.resolutionProfile!=="standard" && !app.status?.features?.wallpapers) return {error:"Mobile и Desktop доступны только для примерки. Выберите X."};
  if(failure.value || !pack.value.id) return {error:failure.value || "Проверка каталога…"};
  const control=request(saved.draft,form.frames);
  try {
    if(control.trial && (control.profile==="mobile"||control.profile==="desktop") && !quality.premium)
      return {error:"Для исследовательского Auto на обоях нужен Premium ×2."};
    checkControl(pack.value,control,assigned.value,app.status?.features?.wallpapers,app.status?.features?.research);
    const review=control.rows.flatMap((r,i)=>{
      const {p,v}=resolve(pack.value,r.choice)!;
      return p.art!=="accepted"||v.art!=="accepted"||v.geometry!=="Ready"?[i+1]:[];
    });
    const warnings=review.length?["Экспериментальные кадры · "+review.join(", ")]:[];
    if(control.profile==="desktop" && control.rows.some(r=>Math.abs(r.choice!.x)>.15))
      warnings.push("При смещении возможен повтор фигуры на свободной стороне.");
    return {control,warning:warnings.join(" ")||undefined};
  } catch(e){ return {error:(e as Error).message}; }
});
const fingerprint = () =>
  JSON.stringify([
    target.value,
    active.value,
    studio.gallery,
    studio.work?.generation,
    saved.draft.generation,
    studio.selection,
  ]);
export function compose() {
  const c = studio.gallery ? studio.selection : active.value.choice;
  if (!c || !resolve(pack.value, c)) return;
  studio.base = fingerprint();
  studio.edit = copy(c);
}
export function apply() {
  const c = studio.edit;
  if (
    !c ||
    studio.conflict ||
    studio.base !== fingerprint() ||
    !resolve(pack.value, c) ||
    (studio.work && c.profile !== target.value)
  ) {
    toast("Проверьте кадр и профиль");
    return;
  }
  if (studio.gallery) {
    studio.selection = copy(c);
    if (!studio.work) saved.selection = copy(c);
  } else replace(c);
  studio.edit = undefined;
}
export function back() {
  if (studio.edit) studio.edit = undefined;
  else if (studio.gallery && studio.work) studio.gallery = false;
  else finish(false);
}
watch(
  () => ui.view,
  (view, prev) => {
    if (view === "poses") {
      if (!snapshot) save();
      if (!pack.value.id) void fetchPack();
      else if (pack.value.poses.length && !studio.work && !studio.selection)
        studio.selection = resolve(pack.value, saved.selection) ? copy(saved.selection!) : choose(pack.value, pack.value.poses[0]);
    }
    if (prev === "poses" && view !== "poses") {
      studio.selection = undefined;
      studio.work = null;
      studio.edit = undefined;
      studio.gallery = true;
    }
  },
);
