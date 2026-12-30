import { computed, reactive, ref, watch, shallowRef } from "vue";
import { form, go, assigned, ui, toast } from "../store";
import {
  blank,
  copy,
  choose,
  resolve,
  assign,
  resize,
  free,
  validate,
  type Choice,
  type Catalog,
  type Draft,
  type Pose,
  type Profile,
  type View,
} from "./core";

const KEY = "neurostudio.pose.v1";
type Saved = { draft: Draft; stars: string[]; manual: boolean; selection?: Choice };
function read(): Saved {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || "null");
    if (
      data &&
      Array.isArray(data.stars) &&
      Array.isArray(data.draft.scenes) &&
      data.draft.scenes.length <= 16 &&
      data.draft.scenes.every((s: any) => typeof s.id === "string" && typeof s.locked === "boolean") &&
      new Set(data.draft.scenes.map((s: any) => s.id)).size === data.draft.scenes.length &&
      Number.isInteger(data.draft.generation) &&
      Number.isInteger(data.draft.count) &&
      data.draft.count >= 1 &&
      data.draft.count <= data.draft.scenes.length
    )
      return data;
  } catch {}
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
export const target = computed<Profile>(() =>
  form.resolutionProfile === "wallpaper"
    ? "mobile"
    : form.resolutionProfile === "desktop"
      ? "desktop"
      : "portrait",
);
export function modelConflict(index: number) {
  return assigned.value[index] && assigned.value[index] !== "crimson-oath-v03";
}
export const compatible = (v: View) => v.formats.includes(target.value);
export const url = (v: View, kind: string) => "/poses/" + v.files[kind];
watch(
  saved,
  () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      toast("Черновик доступен только в этом окне");
    }
  },
  { deep: true, flush: "post" },
);
watch(
  () => form.frames,
  (n) => {
    resize(saved.draft, n);
    saved.draft.generation++;
  },
);
watch(
  () => form.resolutionProfile,
  () => saved.draft.generation++,
);
if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      studio.conflict = true;
      toast("Черновик изменён в другом окне. Обновите страницу.");
    }
  });
export async function fetchPack() {
  if (loading.value) return;
  loading.value = true;
  failure.value = "";
  try {
    const res = await fetch("/poses/catalog.json", { cache: "no-cache" });
    if (!res.ok) throw Error();
    pack.value = validate(await res.json());
    broken.clear();
  } catch {
    failure.value = "Пакет поз недоступен. Проверьте установку.";
  } finally {
    loading.value = false;
  }
  if (!studio.selection && pack.value.poses.length) {
    const p =
      pack.value.poses.find((p) => p.id === saved.selection?.pose) ?? pack.value.poses[1] ?? pack.value.poses[0];
    studio.selection = resolve(pack.value, saved.selection) ? copy(saved.selection!) : choose(pack.value, p);
  }
}
export function favorite(id: string) {
  if (studio.conflict) return;
  saved.stars = saved.stars.includes(id) ? saved.stars.filter((x) => x !== id) : [...saved.stars, id];
}
export function setFree() {
  if (studio.conflict) return;
  free(saved.draft);
  saved.manual = false;
  saved.selection = undefined;
  studio.selection = undefined;
  studio.work = null;
  studio.edit = undefined;
}
export function openSeries() {
  if (studio.conflict) return;
  studio.work = copy(saved.draft);
  studio.gallery = false;
  studio.edit = undefined;
  studio.active = active.value.id;
  studio.quick = "all";
  go("poses");
}
export function finish(apply: boolean) {
  if (apply && studio.work) {
    if (studio.conflict) return;
    saved.draft = copy(studio.work);
    saved.manual = true;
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
  else if (!studio.selection && pack.value.poses.length)
    studio.selection = choose(pack.value, pack.value.poses[0]);
}
export function select(p: Pose) {
  const v = p.views.find((v) => v.id === p.recommended)!;
  studio.selection = choose(pack.value, p, studio.work && compatible(v) ? target.value : undefined);
}
export function replace(c: Choice) {
  if (!resolve(pack.value, c) || studio.conflict || (studio.work && c.profile !== target.value)) return;
  assign(draft.value, active.value.id, c);
  if (studio.work) studio.gallery = false;
  else {
    saved.manual = true;
    saved.selection = copy(c);
    toast("Поза сохранена в черновике");
  }
}
const fingerprint = () =>
  JSON.stringify([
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
      if (!pack.value.id) void fetchPack();
      else if (pack.value.poses.length && !studio.work && !studio.selection)
        studio.selection = saved.selection ?? choose(pack.value, pack.value.poses[0]);
    }
    if (prev === "poses" && view !== "poses") {
      studio.work = null;
      studio.edit = undefined;
      studio.gallery = true;
    }
  },
);
