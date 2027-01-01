export const profiles = {
  portrait: { name: "X • Портрет", control: [768, 1152], output: [1536, 2304] },
  landscape: { name: "X • Альбом", control: [1152, 768], output: [2304, 1536] },
  mobile: { name: "Mobile", control: [720, 1280], output: [1440, 2560] },
  desktop: { name: "Desktop", control: [1280, 720], output: [2560, 1440] },
} as const;
export type Profile = keyof typeof profiles;
export type View = {
  id: string;
  angles: number[];
  mirror: boolean;
  scale: number;
  geometry: string;
  art: string;
  anima: boolean;
  formats: string[];
  default: Profile;
  files: Record<string, string>;
  projection: { margins: number[]; landmarks: Record<string, [number, number, string]>; warnings: string[] };
};
export type Pose = {
  id: string;
  name: string;
  revision: number;
  category: string;
  hands?: string;
  legs?: string;
  head?: string;
  mood?: string;
  support: string;
  art: string;
  crops: string[];
  recommended: string;
  views: View[];
  risks: string[];
};
export type Catalog = { id: string; version: number; poses: Pose[]; archived?: Pose[] };
export type Choice = {
  pose: string;
  revision: number;
  view: string;
  profile: Profile;
  zoom: number;
  x: number;
  y: number;
  mirror: boolean;
  top: number;
  mobileTop?: number;
  pack: string;
  version: number;
};
export type Scene = { id: string; locked: boolean; origin?: "manual" | "auto"; selectionSeed?: number; reason?: string; choice?: Choice };
export type Draft = { seed?:number; scenes: Scene[]; count: number; generation: number };
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
export const names: Record<string, string> = {
  "elegant-contrapposto": "Элегантный контрапост",
  "graceful-seat": "Изящная посадка",
  "quiet-confidence": "Спокойная уверенность",
  "soft-portrait": "Мягкий портрет",
  "relaxed-floor-seat": "Свободная посадка на полу",
  "lounge-elegance": "Отдых на диване",
  "curtain-call": "Поклон",
  "morning-stretch": "Утренняя растяжка",
  "quiet-resolve": "Решимость",
  "last-light": "Последний луч",
  "first-snow": "Первый снег",
  "afterglow": "Послесвечение",
  "into-the-wind": "Навстречу ветру",
  "sprinter": "Спринт",
  "balcony": "На балконе",
  "invitation": "Приглашение",
  "windblown": "Жест приветствия",
  "side-saddle": "Боковая посадка",
  "rest-stop": "Передышка",
  "sand-dune": "На склоне дюны",
  "water-music": "Музыка воды",
  "watchtower": "На страже",
  "held-breath": "Затаив дыхание",
  "reaching-out": "На одном колене",
  "siesta": "Сиеста",
  "cloud-study": "Облака",
  "poolside": "У бассейна",
  "doorway": "У порога",
  "rain-check": "Под дождём",
  "street-light": "Уличный свет",
  "slow-farewell": "Прощание",
  "scent-of-spring": "Аромат весны",
  "silent-wish": "Загадай желание",
  "under-the-moon": "Под луной",
  "standing-raised": "Рука за головой",
  "seated-cross": "Скрещённые ноги",
  "kneeling-turn": "На коленях с поворотом",
  "side-recline": "Лёжа на боку",
  "weight-shift": "Контрапост",
  "floor-recline": "Сидя на полу",
  "wall-rest": "С опорой на стену",
  "prone-rest": "На предплечьях",
  "elegant-walk": "Элегантный шаг",
  "side-seat": "На краю банкетки",
  dreaming: "Мечтательность",
  "graceful-gesture": "Изящный жест",
};
export const title = (p: Pose) => names[p.id] || p.name;
export const category: Record<string, string> = {
  all: "Все позы",
  favorite: "Избранное",
  standing: "Стоя",
  chair: "Сидя",
  floor: "На полу",
  kneeling: "На коленях",
  lying: "Лёжа",
  wall: "С опорой",
  motion: "В движении",
  portrait: "Портретные",
};
export const viewTitle = (v: View) =>
  v.id === "main" ? "Основной" : (v.angles[0] > 0 ? "Вправо " : "Влево ") + Math.abs(v.angles[0]) + "°";
export function matches(p: Pose, query: string, group: string, stars: string[]) {
  return (
    (group === "all" || (group === "favorite" ? stars.includes(p.id) : group === p.category)) &&
    [title(p), p.name, p.id, category[p.category]].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
}
export function resize(d: Draft, n: number) {
  if (!Number.isInteger(n) || n < 1 || n > 16) throw Error("Размер серии");
  while (d.scenes.length < n)
    d.scenes.push({
      id: Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16).padStart(8, "0")).join(""),
      locked: false,
    });
  if (d.count !== n) d.generation++;
  d.count = n;
}
export function blank(n: number) {
  const d: Draft = { scenes: [], count: n, generation: 0 };
  resize(d, n);
  return d;
}
export function hasAssignments(d: Draft) {
  return d.scenes.slice(0, d.count).some((row) => !!row.choice);
}
export function toggleLock(d: Draft, id: string) {
  const scene = d.scenes.slice(0, d.count).find((s) => s.id === id);
  if (!scene?.choice) return;
  scene.locked = !scene.locked;
  d.generation++;
}
export function validDraft(d: Draft) {
  return !!d && Number.isSafeInteger(d.generation) && d.generation >= 0 &&
    Array.isArray(d.scenes) && d.scenes.length <= 16 &&
    Number.isInteger(d.count) && d.count >= 1 && d.count <= d.scenes.length &&
    d.scenes.every((row) => row && typeof row.id === "string" && row.id &&
      typeof row.locked === "boolean" && (row.choice == null || validChoice(row.choice))) &&
    new Set(d.scenes.map(row => row.id)).size === d.scenes.length;
}
export function validChoice(c: Choice) {
  return !!c && [c.pose, c.pack, c.view].every(x => typeof x === "string" && x.length) &&
    Number.isSafeInteger(c.revision) && c.revision > 0 && Number.isSafeInteger(c.version) && c.version > 0 &&
    (c.mobileTop === undefined || (Number.isFinite(c.mobileTop) && c.mobileTop >= 0 && c.mobileTop <= 0.5)) &&
    Object.hasOwn(profiles, c.profile) && typeof c.mirror === "boolean" &&
    [c.zoom, c.x, c.y, c.top].every(Number.isFinite) && c.zoom >= 0.4 && c.zoom <= 3 &&
    Math.abs(c.x) <= .8 && Math.abs(c.y) <= 1 && c.top >= 0 && c.top <= 0.5;
}
export function clearAssignments(d: Draft) {
  for (const s of d.scenes) {
    delete s.choice;
    delete s.origin;
    delete s.selectionSeed;
    delete s.reason;
    s.locked = false;
  }
  d.generation++;
}
export function assign(d: Draft, id: string, c?: Choice) {
  const scene = d.scenes.slice(0, d.count).find((s) => s.id === id);
  if (!scene) throw Error("Кадр больше недоступен");
  delete scene.reason;
  delete scene.selectionSeed;
  if (c) {
    scene.choice = copy(c);
    scene.origin = "manual";
  } else {
    delete scene.choice;
    delete scene.origin;
  }
  scene.locked = !!c;
  d.generation++;
}
export function supports(v: View, profile: Profile, mirror = false) {
  return v.formats.includes(profile) && (!mirror || v.mirror) &&
    ["Ready", "Review"].includes(v.geometry) && ["experimental", "accepted"].includes(v.art);
}
export function preferred(p: Pose, profile: Profile, mirror = false) {
  return p.views.find(v => v.id === p.recommended && supports(v, profile, mirror)) ??
    p.views.find(v => supports(v, profile, mirror));
}
export function setView(c: Choice, v: View, profile = c.profile) {
  if (!supports(v, profile, c.mirror)) return false;
  if (c.profile === "mobile") c.mobileTop = c.top;
  c.top = profile === "mobile" ? c.mobileTop ?? 0.25 : 0;
  c.profile = profile;
  c.view = v.id;
  return true;
}
export function choose(pack: Catalog, p: Pose, profile?: Profile, view?: View, previous?: Choice): Choice {
  const suggested = p.views.find(v => v.id === p.recommended)!;
  const target = profile ?? view?.default ?? suggested.default;
  const v = view ?? preferred(p, target) ?? suggested;
  const mobileTop = previous?.profile === "mobile" ? previous.top : previous?.mobileTop;
  const c: Choice = {
    pose: p.id, revision: p.revision, view: v.id, profile: target,
    x: 0, y: 0, zoom: 1, top: target === "mobile" ? mobileTop ?? 0.25 : 0,
    ...(mobileTop === undefined ? {} : { mobileTop }),
    mirror: false, pack: pack.id, version: pack.version,
  };
  return c;
}
// Never silently substitute a new rig or camera when changing libraries.
export function upgrade(pack: Catalog, c?: Choice) {
  if (!c || pack.version===c.version || ![4,5,6].includes(pack.version) || ![3,4,5,6].includes(c.version) || pack.id !== "studio-pilot") return false;
  if (!resolve(pack, { ...c, version: pack.version })) return false;
  c.version = pack.version;
  return true;
}
// Only a stored choice may refer to a retired ID. Pickers enumerate poses.
export function lookupPose(pack: Catalog, id: string) {
  return pack.poses.find(p => p.id === id) ?? pack.archived?.find(p => p.id === id);
}
export function resolve(pack: Catalog, c?: Choice) {
  if (!c || pack.id !== c.pack || pack.version !== c.version) return;
  const p = lookupPose(pack, c.pose);
  if (p?.revision !== c.revision) return;
  const v = p?.views.find((v) => v.id === c.view);
  if (
    !p ||
    !v ||
    !validChoice(c) || !supports(v, c.profile, c.mirror) ||
    !["experimental", "accepted"].includes(p.art)
  )
    return;
  return { p, v };
}
export function validate(data: Catalog) {
  const ids = new Set<string>();
  if (!data.id || !Number.isInteger(data.version) || !Array.isArray(data.poses)) throw Error();
  if (data.archived !== undefined && !Array.isArray(data.archived)) throw Error();
  for (const p of [...data.poses, ...(data.archived ?? [])]) {
    if (
      !p.id ||
      ids.has(p.id) ||
      typeof p.name !== "string" || !p.name || !Array.isArray(p.crops) ||
      !Number.isSafeInteger(p.revision) || p.revision < 1 ||
      !p.views.some((v) => v.id === p.recommended) ||
      new Set(p.views.map((v) => v.id)).size !== p.views.length
    )
      throw Error();
    ids.add(p.id);
    for (const v of p.views) {
      if (
        !Array.isArray(v.formats) ||
        !v.formats.includes(v.default) ||
        !Array.isArray(v.projection.warnings) ||
        !Number.isFinite(v.scale) ||
        v.scale <= 0 ||
        v.scale > 1 ||
        !v.projection.margins.every(Number.isFinite) ||
        !Object.hasOwn(profiles, v.default) ||
        v.projection.margins.length !== 4 ||
        !v.projection.landmarks.head ||
        Object.values(v.projection.landmarks).some(point => !Array.isArray(point) ||
          !Number.isFinite(point[0]) || !Number.isFinite(point[1])) ||
        !["thumb", "card", "full", "rgb", "outline"].every((k) => /^[a-f0-9]{64}\.(webp|png)$/.test(v.files[k]))
      )
        throw Error();
    }
  }
  return data;
}
// One affine transform for the three source rasters. The normalized bounding box
// is measured by the offline technical renderer, before any crop or mirroring.
export function layout(v: View, c: Choice) {
  const [w, h] = profiles[c.profile].control;
  const [sw, sh] = profiles[v.default].control;
  const [l, t, r, b] = v.projection.margins;
  const bw = sw * (1 - l - r),
    bh = sh * (1 - t - b);
  const top = c.profile === "mobile" ? c.top : 0;
  const fit = Math.min(w / bw, h / bh) * v.scale;
  const scale = (top ? Math.min(fit, (h * (1 - top - (1 - v.scale) / 2)) / bh) : fit) * c.zoom;
  const cx = 0.5 + c.x,
    cy = (top ? top + (bh * scale) / (2 * h) : 0.5) + c.y;
  const width = (sw * scale) / w,
    height = (sh * scale) / h;
  const point = (x: number, y: number) => [cx + (x - 0.5) * width * (c.mirror ? -1 : 1), cy + (y - 0.5) * height];
  const style = {
    left: (cx - width / 2) * 100 + "%",
    top: (cy - height / 2) * 100 + "%",
    width: width * 100 + "%",
    height: height * 100 + "%",
    transform: c.mirror ? "scaleX(-1)" : "none",
  };
  const corners = [point(l, t), point(1 - r, 1 - b)];
  return { style, point, corners };
}
export function crop(v: View, c: Choice, zoom: number) {
  c.zoom = zoom;
  c.x = c.y = 0;
  if (zoom === 1 || (c.profile === "mobile" && c.top)) return;
  const { corners } = layout(v, c);
  c.y = Math.min(1, Math.max(-1, .055 - corners[0][1]));
}
export function desktopPosition(v: View, c: Choice, x: number) {
  // Leave room for shoes and hair. Bound the offset for wide reclining shots.
  c.y = 0;
  c.zoom = .94;
  const [a,b] = layout(v,c).corners;
  const limit = Math.max(0, .45-Math.abs(b[0]-a[0])/2);
  c.x = Math.min(limit, Math.max(-limit, x));
}
export function warnings(v: View, c: Choice, narrow: boolean | number, clock = true) {
  const { corners, point } = layout(v, c);
  const edge = typeof narrow==="number" ? (1-16/narrow)/2 : narrow ? (1 - 1182 / 1440) / 2 : 0;
  const outside = ([x, y]: number[]) => x < edge || x > 1 - edge || y < 0 || y > 1;
  const list = new Set<string>();
  if (corners.some(outside)) list.add("Силуэт обрезан");
  for (const [key, [x, y]] of Object.entries(v.projection.landmarks)) {
    const pos = point(x, y);
    if (outside(pos)) list.add(key === "head" ? "голова" : key.startsWith("foot") ? "стопы" : "кисти");
    if (key === "head" && c.profile === "mobile" && clock) {
      // The landmark is at the base of the head. Include the projected forehead.
      const crown = corners[0][1];
      if (pos[1] >= .11 && crown < .217 && Math.abs(pos[0] - .5) < .31) list.add("Лицо в зоне часов");
    }
  }
  if (c.profile === "desktop" && corners.some(([x]) => c.x < 0 ? x > .8 : x < .2))
    list.add("Силуэт в зоне значков");
  return [...list].join(" · ");
}
