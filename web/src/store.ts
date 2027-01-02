import { selectableSingles } from "./lib";
// Shared reactive state of the production UI: navigation, the Create form, the server-owned run state,
// the library and the history. The server is the source of truth for a run: nothing here simulates progress.
import { computed, reactive, watch } from "vue";
import { AUTO, COMPOSITION_FIELDS, INHERIT, resolveComposition } from "../../src/composition";
import {
  ApiError,
  getCodexModels,
  getCollection,
  getCollections,
  getDepthStatus,
  getEvolutionPreview,
  getComparisons,
  saveComparison,
  getRuns,
  getStatus,
  getVariantPrompt,
  getRepairInfo,
  getRepairStatus,
  startRegeneration,
  startRepair,
  saveFeedback,
  saveImageFeedback,
  selectBest as apiSelectBest,
  cancelRun,
  startRun,
  type ApiStatus,
  type CodexModels,
  type Collection,
  type Comparison,
  type DepthStatus,
  type EvolutionPreview,
  type Feedback,
  type ImageFeedback,
  type RunRecord,
  type RepairInfo,
  type RepairStatus,
} from "./api";
import { describeError, type UiError } from "./errors";
import { DEPTH_REASON_RU, promptMismatch, type DepthSpec } from "../../src/depth";
import type { Settings } from "../../src/composition";
import { pairKey } from "./arena";
import { needsSelection } from "./lib";
import { MAX_FRAMES, assignModels, autoMix, totalImages, type ModelMode } from "./models";
import { blank, buildStartRequest, compositionGuided, defaultForm } from "./request";

import { PLANNER_KEY, restorePlanner, recommendedPlanner, generationSettings, restoreGeneration, SETTINGS_KEY } from "./settings";

export type View = "create" | "library" | "poses" | "activity" | "settings";

export type SettingsSection = "generation" | "models" | "codex" | "personal" | "publishing" | "experimental";
export const ui = reactive({
  settingsSection: "generation" as SettingsSection,
  view: "create" as View,
  storageError: false,
  library: { query: "", filter: "all", sort: "newest", scroll: 0, expanded: false },
  /** Scene whose composition editor is expanded (0-based), or null. */
  openScene: null as number | null,
  /** Collection id open in Library detail, or null for the grid. */
  openCollection: null as string | null,
  toast: "",
});

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string) {
  ui.toast = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (ui.toast = ""), 3200);
}

let detailSeq = 0;
let leavePoses: (() => boolean) | undefined;
export function guardPoseEditor(guard: () => boolean) {
  leavePoses = guard;
}
export function go(view: View, collectionId: string | null = null, scroll = true) {
  if (ui.view === "poses" && view !== "poses" && leavePoses && !leavePoses()) {
    if (location.hash !== "#poses") location.hash = "#poses";
    return;
  }
  detailSeq++; // invalidate a request from the previous open/closed detail, including reopening the same id
  if (typeof window !== "undefined" && ui.view === "library" && !ui.openCollection) ui.library.scroll = window.scrollY;
  if (view === "library" && !collectionId) ui.library.expanded = true; // direct detail links can still use the small list
  ui.view = view;
  ui.openCollection = view === "library" ? collectionId : null;
  if (view === "library") {
    if (collectionId && !resultCollection(collectionId)) void ensureCollection(collectionId);
    else void loadCollections();
  }
  if (view === "activity") {
    void loadRuns();
    if (run.value?.collectionId) void refreshResults();
  }
  if (scroll && typeof window !== "undefined") window.scrollTo({ top: 0 });
}

// The current screen lives in the URL hash (#create, #library, #library/<id>, #poses, #activity, #settings): a reload or a shared link
// opens the same screen, and the browser's Back button works. Data always comes from the API, never from the hash.
const VIEWS: View[] = ["create", "library", "poses", "activity", "settings"];
export function parseHash(hash: string): { view: View; id: string | null } {
  const [v, id] = hash.replace(/^#\/?/, "").split("/");
  const view = VIEWS.includes(v as View) ? (v as View) : "create";
  return { view, id: view === "library" && id && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? id : null };
}
function applyHash() {
  const { view, id } = parseHash(location.hash);
  if (view === ui.view && id === ui.openCollection) return;
  go(view, id, false);
}
if (typeof window !== "undefined") {
  window.addEventListener("hashchange", applyHash);
  watch(
    () => [ui.view, ui.openCollection],
    () => {
      const want = `#${ui.view}${ui.view === "library" && ui.openCollection ? `/${ui.openCollection}` : ""}`;
      if (location.hash !== want) location.hash = want;
    },
  );
}

// ---------- Server state ----------

export const app = reactive({
  status: null as ApiStatus | null,
  /** "lost" = the last status request failed; the last known run state stays on screen, it is NOT treated as finished. */
  connection: "connecting" as "connecting" | "ok" | "lost",
  collections: [] as Collection[],
  collectionsLoaded: false,
  collectionsError: null as UiError | null,
  /** A collection opened from the history that is older than the list limit. */
  extra: null as Collection | null,
  runs: [] as RunRecord[],
  runsLoaded: false,
  runsError: null as UiError | null,
  resultsError: null as UiError | null,
  cancelling: false,
  codex: null as CodexModels | null,
  starting: false,
  startError: null as UiError | null,
});

export const run = computed(() => app.status?.run);
export const running = computed(() => run.value?.status === "planning" || run.value?.status === "generating");
export const comfyOk = computed(() => app.status?.comfy.ok === true);
export const canStart = computed(() => !app.starting && !running.value && comfyOk.value &&
  (!order.active || (!order.loading && !order.error && !!(order.text.trim() || order.reference))) &&
  app.connection === "ok" && !!app.codex && app.codex.available !== false &&
  !missingCodexModel.value && !unverifiedEffort.value);
export const pendingSelection = computed(() => app.collections.filter(needsSelection).length);

/** Polling replaces the list objects; results of slow requests are written to the CURRENT object of that collection. */
const live = (c: Collection): Collection => app.collections.find((x) => x.id === c.id) ?? (app.extra?.id === c.id ? app.extra : c);

// Only answers that started before a confirmed mutation need protection. A later GET can accept changes from another tab.
const collectionRevisions = new Map<string, number>();
const changedCollection = (id: string) => collectionRevisions.set(id, (collectionRevisions.get(id) ?? 0) + 1);
function mergeCollection(incoming: Collection, started: Map<string, number>): Collection {
  if (collectionRevisions.get(incoming.id) === started.get(incoming.id)) {
    // A GET may arrive while the editor is unmounted (e.g. browsing the grid in another tab).
    const draft = drafts[incoming.id];
    if (draft && !draft.saving) syncDraft(draft, incoming.feedback);
    syncImageNotes(incoming);
    return incoming;
  }
  const current = live(incoming);
  return { ...incoming, selections: current.selections, export: current.export, imageFeedback: current.imageFeedback, feedback: current.feedback };
}

export const currentCollection = computed(() => app.collections.find((c) => c.id === ui.openCollection) ?? (app.extra?.id === ui.openCollection ? app.extra : undefined));

// -- status polling: one request at a time, stale answers dropped --

const POLL_ACTIVE_MS = 2000;
const POLL_IDLE_MS = 5000;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let polling = false;
let stopped = true;
let statusSeq = 0;

export async function refreshStatus(): Promise<void> {
  if (polling) return; // never two status requests at once
  polling = true;
  const seq = ++statusSeq;
  const before = app.status?.run;
  try {
    const s = await getStatus();
    if (seq !== statusSeq) return; // an older answer must not overwrite a newer state (e.g. the 202 of a start)
    const reconnected = app.connection !== "ok" || !comfyOk.value;
    if (s.director === "classic") form.collectionFormat = "same-heroine";
    else if (app.status?.director === "classic") form.collectionFormat = "free";
    app.status = s;
    app.connection = "ok";
    // Retry a failed object_info probe even if system_stats never noticed the outage.
    if (depthActive.value && s.comfy.ok && !depthStatus.loading &&
        (reconnected || !depthStatus.data || depthStatus.error || depthStatus.data.comfy?.error)) {
      void loadDepthStatus();
    }
    const was = before?.status === "planning" || before?.status === "generating";
    const now = s.run.status === "planning" || s.run.status === "generating";
    const transitioned = was !== now || before?.runId !== s.run.runId;
    const restart = was && s.run.status === "idle";
    if (restart || (ui.view === "library" && (ui.openCollection || (!now && Date.now() - lastIndexRead >= 30_000)))) void loadCollections();
    if (s.run.collectionId || s.run.finished?.length) void refreshResults();
    if (ui.view === "activity" && ((before && transitioned && !now) || (reconnected && app.runsError))) void loadRuns();
  } catch {
    if (seq === statusSeq) app.connection = "lost"; // keep app.status: a poll failure never ends a run
  } finally {
    polling = false;
  }
}

function schedule() {
  clearTimeout(pollTimer);
  if (stopped) return;
  pollTimer = setTimeout(async () => {
    await refreshStatus();
    schedule();
  }, running.value || app.connection !== "ok" ? POLL_ACTIVE_MS : POLL_IDLE_MS);
}

export function startPolling() {
  stopped = false;
  if (typeof location !== "undefined" && location.hash) applyHash();
  void refreshStatus().then(schedule);
  if (ui.view !== "library") void loadCollections(); // applyHash already requested the library
  void loadCodex();
}
export function stopPolling() {
  stopped = true;
  clearTimeout(pollTimer);
}

/**
 * One request at a time. A refresh asked for while one is running is repeated once afterwards, and the caller
 * waits for it, so the data is never older than the moment it was asked for.
 */
function coalesced(fn: () => Promise<void>): () => Promise<void> {
  let current: Promise<void> | null = null;
  let again = false;
  return () => {
    if (current) {
      again = true;
      return current;
    }
    current = (async () => {
      try {
        do {
          again = false;
          await fn();
        } while (again);
      } finally {
        current = null;
      }
    })();
    return current;
  };
}

let lastIndexRead = 0;
// Progress and library reads share a queue. Only explicit library refreshes
// may request the full index. A poll cannot promote itself to that request.
let libraryRequested = false;
let resultsRequested = false;
const drainCollections = coalesced(async () => {
  if (libraryRequested) {
    libraryRequested = false;
    await readLibrary();
  }
  if (resultsRequested) {
    resultsRequested = false;
    await readResults();
  }
});

export function loadCollections() {
  libraryRequested = true;
  return drainCollections();
}

export function refreshResults() {
  resultsRequested = true;
  return drainCollections();
}

export function resultCollection(id: string) {
  return app.collections.find(c => c.id === id) ?? (app.extra?.id === id ? app.extra : undefined);
}

async function readResults() {
  const snapshot = run.value;
  if (!snapshot) return;
  const ids = new Set(snapshot.finished);
  if (snapshot.collectionId && snapshot.manifestReady !== false) ids.add(snapshot.collectionId);
  let error: UiError | null = null;
  for (const id of ids) {
    const current = resultCollection(id);
    if (current) {
      if (snapshot.finished.includes(id)) {
        if (current.status === "done") continue;
      } else if (snapshot.regeneration) {
        const { frame, variant } = snapshot.regeneration;
        const slot = current.frames.find(f => f.frame === frame && f.variant === variant);
        if (slot && (slot.image || slot.status === "failed" || slot.status === "timeout" ||
            (snapshot.status === "generating" && slot.status === "submitted"))) continue;
      } else if (current.doneFrames === snapshot.done - (snapshot.collection - 1) * snapshot.frames * snapshot.variations) {
        if (snapshot.status === "failed" && current.status === "failed") continue;
        if (snapshot.status === "generating" && current.status === "running" &&
            current.frames.find(f => f.status === "submitted")?.frame === snapshot.currentFrame) continue;
      }
    }
    const started = new Map(collectionRevisions);
    try {
      const updated = await getCollection(id);
      if (run.value?.startedAt !== snapshot.startedAt || run.value?.runId !== snapshot.runId) return;
      const merged = mergeCollection(updated, started);
      const index = app.collections.findIndex(c => c.id === id);
      if (index >= 0) app.collections[index] = merged;
      else if (snapshot.regeneration && app.extra?.id === id) app.extra = merged;
      else app.collections.unshift(merged);
    } catch (e) {
      if (run.value?.startedAt !== snapshot.startedAt || run.value?.runId !== snapshot.runId) return;
      error = describeError(e);
    }
  }
  app.resultsError = error;
}

async function readLibrary() {
  const started = new Map(collectionRevisions);
  try {
    // The full index stays mounted in the store while viewing one collection.
    // Refresh only that record on detail polls, including regeneration and changes from other tabs.
    const id = ui.openCollection;
    if (ui.view === "library" && id && app.collections.length) {
      const seq = detailSeq;
      const updated = await getCollection(id);
      if (seq !== detailSeq) return;
      const index = app.collections.findIndex(c => c.id === id);
      if (index >= 0) app.collections[index] = mergeCollection(updated, started);
      else app.extra = mergeCollection(updated, started);
      app.collectionsError = null;
      return;
    }
    lastIndexRead = Date.now();
    app.collections = (await getCollections(ui.library.expanded ? "all" : undefined)).map((c) => mergeCollection(c, started));
    app.collectionsLoaded = true;
    app.collectionsError = null;
  } catch (e) {
    lastIndexRead = 0;
    app.collectionsError = describeError(e);
  }
  // Only the open detail needs an extra request when it is outside the current page, including during/after regeneration.
  if (ui.view === "library" && ui.openCollection && !app.collections.some((c) => c.id === ui.openCollection)) {
    await ensureCollection(ui.openCollection, true);
  }
}

export const loadRuns = coalesced(async () => {
  try {
    app.runs = await getRuns();
    app.runsLoaded = true;
    app.runsError = null;
  } catch (e) {
    app.runsError = describeError(e);
  }
});

export async function ensureCollection(id: string, refresh = false): Promise<void> {
  if (!refresh && (app.collections.some((c) => c.id === id) || app.extra?.id === id)) return;
  const seq = ++detailSeq;
  const started = new Map(collectionRevisions);
  const stillOpen = () => seq === detailSeq && ui.view === "library" && ui.openCollection === id;
  try {
    const c = await getCollection(id);
    if (stillOpen()) app.extra = mergeCollection(c, started);
  } catch (e) {
    if (stillOpen()) toast(describeError(e).message);
  }
}

// ---------- Codex catalog (real: GET /api/codex/models) ----------

const CODEX_KEY = "neurostudio.codex";
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      ui.storageError = true;
    }
  },
};

const savedScenery = store.get("scenery-pass");
export const quality = reactive({
  scenery: savedScenery === "gentle" || savedScenery === "balanced" ? savedScenery : "native",
  afterPass:false,recovery:"off",attempts:1,budget:2,profile:store.get('premium-profile')||'balanced',policy:store.get('premium-policy')||'skip',premium:store.get("premium-v1")==="1"});
watch(()=>quality.scenery,v=>store.set("scenery-pass",v));
watch(()=>quality.profile,v=>store.set('premium-profile',v));
watch(()=>quality.policy,v=>store.set('premium-policy',v));
watch(()=>quality.premium,on=>store.set("premium-v1",on?"1":"0"));
export const form = reactive({ ...defaultForm(), ...restoreGeneration(store.get(SETTINGS_KEY)) });
// Separate in-memory draft, never persisted to browser settings.
export const order = reactive({
  active: false, text: "", reference: "", loading: false, error: "",
  frames: form.frames, mode: form.modelMode as ModelMode,
});
watch(() => form.frames, frames => { order.frames = frames; });
watch(() => form.modelMode, mode => { order.mode = mode; });
watch(() => generationSettings(form), s => store.set(SETTINGS_KEY, JSON.stringify(s)), { deep: true });

function restoreCodexChoice() {
  try {
    const s = JSON.parse(store.get(CODEX_KEY) ?? "{}");
    form.codexModel = typeof s.model === "string" ? s.model : "";
    form.codexEffort = typeof s.effort === "string" ? s.effort : "";
  } catch {
    /* defaults */
  }
}
restoreCodexChoice();

// Prompt Evolution switch (NS-020): off until the user turns it on; the choice is remembered locally.
const EVOLUTION_KEY = "neurostudio.promptEvolution";
form.promptEvolution = store.get(EVOLUTION_KEY) === "1";
watch(
  () => form.promptEvolution,
  (on) => store.set(EVOLUTION_KEY, on ? "1" : "0"),
);

// Pose selection (NS-026): free until the user picks the library; the choice is remembered locally.
const POSE_KEY = "neurostudio.poseMode";
form.poseMode = store.get(POSE_KEY) === "auto" ? "auto" : "free";
watch(
  () => form.poseMode,
  (m) => store.set(POSE_KEY, m),
);

// NS-027: experimental depth maps. Off until the user switches them on; they only count together with the pose library.
const DEPTH_KEY = "neurostudio.depthMode";
form.depthMode = store.get(DEPTH_KEY) === "auto" ? "auto" : "off";
watch(
  () => form.depthMode,
  (m) => store.set(DEPTH_KEY, m),
);
// Existing installations retain their planning context until the owner opts in.
export const planner = reactive(restorePlanner(store.get(PLANNER_KEY),
  [SETTINGS_KEY, EVOLUTION_KEY, POSE_KEY, DEPTH_KEY, CODEX_KEY].some(key => store.get(key) != null)));
watch(planner, value => store.set(PLANNER_KEY, JSON.stringify(value)));
// A first change elsewhere in Settings must not turn a new installation into a legacy one on reload.
watch(() => [generationSettings(form), form.codexModel, form.codexEffort, form.poseMode, form.depthMode, form.promptEvolution], () => {
  if (store.get(PLANNER_KEY) === null) store.set(PLANNER_KEY, JSON.stringify(planner));
}, { deep: true });

export function applyPlannerDefaults() {
  recommendedPlanner(form, planner);
  store.set(PLANNER_KEY, JSON.stringify(planner));
}

/** Is Depth usable right now (library + ComfyUI nodes/adapter)? Loaded only while the switch is on. */
export const depthStatus = reactive({ loading: false, data: null as DepthStatus | null, error: null as UiError | null });
let depthSeq = 0;
export async function loadDepthStatus(): Promise<void> {
  const seq = ++depthSeq;
  depthStatus.loading = true;
  depthStatus.error = null;
  try {
    const d = await getDepthStatus();
    if (seq === depthSeq) depthStatus.data = d;
  } catch (e) {
    if (seq === depthSeq) depthStatus.error = describeError(e);
  } finally {
    if (seq === depthSeq) depthStatus.loading = false;
  }
}
/** Depth is sent only with the pose library. */
export const depthActive = computed(() => form.poseMode === "auto" && form.depthMode === "auto");
watch(depthActive, (on) => {
  if (on) void loadDepthStatus();
});
/** Why Depth cannot be applied to any frame right now (the run still works, text-only). null = no known problem. */
export const depthWarning = computed((): string | null => {
  if (!depthActive.value) return null;
  if (app.connection === "lost") return "Нет связи с NeuroStudio. Статус Depth неизвестен.";
  if (app.status?.comfy.ok === false) return "ComfyUI недоступен. Проверьте запуск сервера и адрес COMFY_URL.";
  if (depthStatus.error) return `Не удалось проверить Depth: ${depthStatus.error.message}`;
  const d = depthStatus.data;
  if (!d) return null;
  if (!d.library.available) return `Локальная Depth-библиотека недоступна: ${d.library.error}. Кадры будут сгенерированы без карт.`;
  if (!d.library.maps.some((m) => m.status === "verified")) return "В библиотеке нет одобренных карт. Кадры будут сгенерированы без карт.";
  if (!d.comfy || d.comfy.error) return `Не удалось получить список нод ComfyUI. Проверьте доступность /object_info. ${d.comfy?.error ?? ""}`.trim();
  if (!d.comfy.nodes) return "В ComfyUI нет необходимых нод Anima LLLite. Кадры будут сгенерированы без карт.";
  if (!d.comfy.adapter) return d.instructions ?? "Адаптер Depth не установлен в ComfyUI. Кадры будут сгенерированы без карт.";
  return null;
});
/** Russian reason of a text-only frame. */
export const depthReasonRu = (reason: string) => (DEPTH_REASON_RU as Record<string, string>)[reason] ?? reason;

/** Read-only look at what would be sent to Codex (GET /api/prompt-evolution/preview; no Codex is started). */
export const evolution = reactive({ open: false, loading: false, data: null as EvolutionPreview | null, error: null as UiError | null });
let evolutionSeq = 0;
watch(() => planner.mode, () => {
  evolutionSeq++;
  evolution.data = null;
  evolution.loading = false;
  if (evolution.open) void loadEvolutionPreview();
});
export async function loadEvolutionPreview(): Promise<void> {
  const seq = ++evolutionSeq;
  evolution.loading = true;
  evolution.error = null;
  try {
    const d = await getEvolutionPreview(planner.mode === "enhanced" && app.status?.director !== "classic");
    if (seq === evolutionSeq) evolution.data = d;
  } catch (e) {
    if (seq === evolutionSeq) evolution.error = describeError(e);
  } finally {
    if (seq === evolutionSeq) evolution.loading = false;
  }
}
export function toggleEvolutionPreview() {
  evolution.open = !evolution.open;
  if (evolution.open) void loadEvolutionPreview();
}

export const codexModels = computed(() => app.codex?.models ?? []);
export const missingCodexModel = computed(() => !!app.codex && !!form.codexModel && !codexModels.value.some((m) => m.id === form.codexModel));
export const unverifiedEffort = computed(() => !!app.codex && !codexModels.value.length && !!form.codexEffort);
/** With a chosen model: its efforts. With the default model only efforts every listed model supports. */
export const codexEfforts = computed(() => {
  const m = codexModels.value.find((x) => x.id === form.codexModel);
  if (m) return m.efforts.map((e) => e.id);
  const [first, ...rest] = codexModels.value;
  return first ? first.efforts.map((e) => e.id).filter((id) => rest.every((x) => x.efforts.some((y) => y.id === id))) : [];
});

/** Keep the explicit model across transient catalog failures. Only the user can change it. */
function sanitizeCodexChoice() {
  if (missingCodexModel.value) return;
  if (form.codexEffort && !codexEfforts.value.includes(form.codexEffort)) form.codexEffort = "";
}
watch(
  () => [form.codexModel, form.codexEffort],
  () => {
    if (!app.codex) return; // do not overwrite the stored choice before the catalog is known
    sanitizeCodexChoice();
    store.set(CODEX_KEY, JSON.stringify({ model: form.codexModel, effort: form.codexEffort }));
  },
);

let loadingCodex = false;
export async function loadCodex(): Promise<void> {
  if (loadingCodex) return;
  loadingCodex = true;
  try {
    app.codex = await getCodexModels();
  } catch (e) {
    app.codex = { available: false, source: "none", error: (e as Error).message, models: [] };
  }
  loadingCodex = false;
  if (app.codex.models.length) sanitizeCodexChoice();
}

// ---------- Create form ----------

export const assigned = computed(() => assignModels(form.modelMode, form.frames, form.custom));
export const resolved = computed(() => resolveComposition({ global: form.global, scenes: form.scenes }).slice(0, form.frames));
export const guided = computed(() => resolved.value.filter((s) => Object.keys(s).length > 0).length);
// Status polling replaces the whole status object. Only a director change affects the request.
const classicDirector = computed(() => app.status?.director === "classic");
export function generationRequest() {
  return {
    ...buildStartRequest(form, order.active ? order : undefined),
    ...(app.status?.features?.premium && !order.active && form.contentMode === "scenery" &&
        form.resolutionProfile === "desktop" && ["gentle","balanced"].includes(quality.scenery)
      ? {premium:true, enhancement:{profile:quality.scenery,policy:"always"}} : {}),
    ...(classicDirector.value && form.contentMode !== "scenery" ? {} : { planningMode: planner.mode, creativeMemory: planner.memory,
      ...(form.contentMode === "scenery" ? {} : { artDirection: planner.artDirection }),
      ...(planner.mode === "enhanced" ? { referenceLibrary: planner.referenceLibrary } : {}),
      ...(planner.mode === "enhanced" && planner.requireReference ? { requireReference: true } : {}) }),
  };
}

export function editSettings(section: SettingsSection, scene?: number) {
  ui.settingsSection = section;
  ui.openScene = scene ?? null;
  go("settings");
}

export const total = computed(() => order.active ? order.frames * form.variations : totalImages(form.collections, form.frames, form.variations));

export function setModelMode(mode: ModelMode) {
  // Entering Custom starts from what the user currently sees, so nothing jumps.
  if (mode === "custom" && form.modelMode !== "custom") form.custom = [...assigned.value, ...autoMix(MAX_FRAMES).slice(form.frames)];
  form.modelMode = mode;
}

export const sceneOverrides = (i: number) => COMPOSITION_FIELDS.filter((f) => form.scenes[i][f] !== INHERIT).length;
export const anyComposition = computed(() => compositionGuided({ frames: MAX_FRAMES, global: form.global, scenes: form.scenes }));

export function resetScene(i: number) {
  Object.assign(form.scenes[i], blank(INHERIT));
}
export function copySceneToAll(i: number) {
  for (let j = 0; j < form.frames; j++) if (j !== i) Object.assign(form.scenes[j], { ...form.scenes[i] });
  const others = form.frames - 1;
  toast(`Настройки кадра ${String(i + 1).padStart(2, "0")} скопированы ${others === 1 ? "во второй кадр" : `в остальные кадры (${others})`}.`);
}
export function resetComposition() {
  clearComposition();
  toast("Композиция сброшена. Во всех кадрах «Авто».");
}
function clearComposition() {
  Object.assign(form.global, blank(AUTO));
  for (const s of form.scenes) Object.assign(s, blank(INHERIT));
}
export function resetConstraints() {
  form.poseMode = "free";
  form.depthMode = "off";
  clearComposition();
  toast("Позы и композиция снова на выбор Codex.");
}

export function resetSettings() {
  const { theme, collections, collectionFormat } = form;
  Object.assign(form, defaultForm(), { theme, collections, collectionFormat });
  Object.assign(planner, restorePlanner(null));
  store.set(PLANNER_KEY, JSON.stringify(planner));
  store.set(CODEX_KEY, JSON.stringify({ model: "", effort: "" }));
  ui.openScene = null;
  toast("Настройки этого браузера восстановлены.");
}

export async function cancelGeneration() {
  const id = run.value?.runId;
  if (!id || !running.value || run.value?.regeneration || run.value?.cancelRequested || app.cancelling) return;
  app.cancelling = true;
  app.startError = null;
  try {
    const state = await cancelRun(id);
    if (app.status?.run.runId === id && running.value) {
      statusSeq++;
      app.status.run = state;
    }
  } catch (e) {
    app.startError = describeError(e);
    void refreshStatus();
  } finally {
    app.cancelling = false;
  }
}

// ---------- Start ----------

/**
 * Starts ONE real run. The request is a frozen snapshot of the form taken now; exactly one POST is sent and
 * never repeated automatically. Returns true when the server accepted it (202).
 */
export async function startGeneration(poseControl?:import("./poses/control").Control): Promise<boolean> {
  if (app.starting || running.value) return false; // double click / second tab state: no second request
  app.starting = true;
  app.startError = null;
  const req = {...generationRequest(),...(poseControl?{poseControl,...(app.status?.features?.recovery && app.status.features.checks && quality.recovery!=="off"?{recovery:{...(quality.afterPass&&app.status.features.premium&&quality.premium&&quality.policy==="defer"&&quality.recovery!=="review"?{afterPass:true}:{}),mode:quality.recovery,attempts:quality.attempts,budget:quality.budget}}:{}),...(app.status?.features?.premium && quality.premium?{premium:true,enhancement:{profile:quality.profile,policy:quality.policy}}:{})}:{})};
  try {
    const state = await startRun(req);
    statusSeq++; // any status request that was in flight before the 202 is now stale
    app.status = { features:app.status?.features,quality:app.status?.quality, poseControl:app.status?.poseControl, director: app.status?.director, comfy: app.status?.comfy ?? { ok: true }, run: state };
    app.connection = "ok";
    schedule();
    app.resultsError = null;
    go("activity");
    return true;
  } catch (e) {
    app.startError = describeError(e);
    if (e instanceof ApiError && e.code === "ALREADY_RUNNING") void refreshStatus();
    return false;
  } finally {
    app.starting = false;
  }
}

// ---------- Targeted regeneration (NS-017): one new variant of one frame, same server lock as a normal run ----------

export const regen = reactive({
  historicalNegative: undefined as import("../../src/generationPreview").NegativeInput | undefined,
  negativeText: "",
  negativeSource: undefined as import("../../src/generationPreview").NegativeSource | undefined,
  /** The variant whose prompt is being edited; null = dialog closed. */
  target: null as { id: string; frame: number; variant: number } | null,
  loading: false,
  available: false,
  model: "",
  /** Prompt the variant was actually generated with / what the user is editing. */
  original: "",
  text: "",
  edited: false,
  submitting: false,
  error: null as UiError | null,
  /** NS-027: the source was generated with a depth map: what it supports (null = no map). */
  depth: null as { mapId?: string; spec?: DepthSpec; requirements: Settings } | null,
  /** Keep the map (sent as depth: "keep" / "drop"). */
  keepDepth: true,
  /** The user changed the switch: an edit no longer flips it automatically. */
  depthTouched: false,
  /** Why the edited prompt does not clearly fit the map (Russian), or null. */
  depthConflict: null as string | null,
});
/** NS-027: an edited prompt is checked against the map (same rules as the server); a conflict switches "keep" off until the user decides. */
watch(
  () => [regen.text, regen.depth] as const,
  () => {
    const d = regen.depth;
    if (!d) return;
    const changed = regen.text.trim() !== regen.original.trim();
    const mm = !changed ? null : d.spec ? promptMismatch(d.spec, regen.text, d.requirements) : { reason: "map-invalid" as const, detail: undefined };
    regen.depthConflict = mm ? `${depthReasonRu(mm.reason)}${mm.detail ? ` (${mm.detail})` : ""}` : null;
    if (!regen.depthTouched) regen.keepDepth = !mm;
  },
);

let regenSeq = 0; // identifies the latest open request (a reactive object is a proxy, so it cannot be compared by identity)
export async function openRegen(c: Collection, frame: number, variant: number): Promise<void> {
  const seq = ++regenSeq;
  Object.assign(regen, { target: { id: c.id, frame, variant }, loading: true, available: false, model: "", original: "", text: "", edited: false, submitting: false, error: null, depth: null, keepDepth: true, depthTouched: false, depthConflict: null });
  try {
    const r = await getVariantPrompt(c.id, frame, variant);
    if (seq !== regenSeq || !regen.target) return; // closed or reopened for another variant meanwhile
    if (r.available) Object.assign(regen, { available: true, negativeSource:r.negativeSource, negativeText:r.negativeText, historicalNegative:r.historicalNegative, model: r.model, original: r.positive, text: r.positive, edited: r.promptEdited, depth: r.depth ? { mapId: r.depth.mapId, spec: r.depth.spec, requirements: r.depth.requirements } : null });
    else regen.error = describeError(new ApiError(r.reason, r.code, 409));
  } catch (e) {
    if (seq === regenSeq && regen.target) regen.error = describeError(e);
  } finally {
    if (seq === regenSeq) regen.loading = false;
  }
}
export function closeRegen() {
  regenSeq++;
  regen.target = null;
}
export const resetRegenText = () => {
  regen.text = regen.original;
};

/** Sends ONE request. Returns true when the server accepted it (202); the result then arrives through status polling. */
export async function submitRegen(): Promise<boolean> {
  const t = regen.target;
  if (!t || regen.submitting || running.value || !regen.available) return false;
  if (!regen.text.trim()) {
    regen.error = { message: "Промпт не может быть пустым." };
    return false;
  }
  regen.submitting = true;
  regen.error = null;
  try {
    const changed = regen.text.trim() !== regen.original.trim();
    // NS-027: a source with a depth map always gets an explicit decision.
    const depth = regen.depth ? (regen.keepDepth ? ("keep" as const) : ("drop" as const)) : undefined;
    const state = await startRegeneration(t.id, t.frame, { sourceVariant: t.variant, ...(changed ? { positive: regen.text } : {}), ...(depth ? { depth } : {}) });
    statusSeq++; // a status request sent before the 202 is stale now
    app.status = { features:app.status?.features,quality:app.status?.quality, poseControl:app.status?.poseControl, director: app.status?.director, comfy: app.status?.comfy ?? { ok: true }, run: state };
    app.connection = "ok";
    void loadCollections(); // the new slot is already in collection.json
    if (regen.target?.id === t.id && regen.target.frame === t.frame && regen.target.variant === t.variant) regen.target = null;
    return true;
  } catch (e) {
    regen.error = describeError(e);
    if (e instanceof ApiError && e.code === "ALREADY_RUNNING") void refreshStatus();
    return false;
  } finally {
    regen.submitting = false;
  }
}

// ---------- Local repair (NS-031): one repaired variant of one frame, same server lock as everything else ----------

export const REPAIR_PRESETS = { remove: 1.0, fix: 0.65 } as const;
export const repair = reactive({
  /** The variant being repaired; null = dialog closed. */
  target: null as { id: string; frame: number; variant: number; image: string } | null,
  loading: false,
  info: null as Extract<RepairInfo, { available: true }> | null,
  status: null as RepairStatus | null,
  error: null as UiError | null,
  submitting: false,
  text: "",
  preset: "remove" as "remove" | "fix" | "custom",
  denoise: REPAIR_PRESETS.remove as number,
  region: 1024 as 512 | 1024,
});

let repairSeq = 0;
/** Opens the dialog and loads what the server says about this variant and about ComfyUI (both read-only). */
export async function openRepair(c: Collection, frame: number, variant: number): Promise<void> {
  const seq = ++repairSeq;
  const image = c.frames.find((f) => f.frame === frame && f.variant === variant)?.image;
  if (!image) return;
  Object.assign(repair, { target: { id: c.id, frame, variant, image }, loading: true, info: null, status: null, error: null, submitting: false, text: "", preset: "remove", denoise: REPAIR_PRESETS.remove, region: 1024 });
  try {
    const [info, status] = await Promise.all([getRepairInfo(c.id, frame, variant), getRepairStatus().catch(() => null)]);
    if (seq !== repairSeq || !repair.target) return;
    repair.status = status;
    if (info.available) {
      repair.info = info;
      if (!info.regions.includes(repair.region)) repair.region = info.regions[0] ?? 1024;
    } else repair.error = describeError(new ApiError(info.reason, info.code, 409));
  } catch (e) {
    if (seq === repairSeq && repair.target) repair.error = describeError(e);
  } finally {
    if (seq === repairSeq) repair.loading = false;
  }
}
export function closeRepair() {
  repairSeq++;
  repair.target = null;
}
export function setRepairPreset(p: "remove" | "fix") {
  repair.preset = p;
  repair.denoise = REPAIR_PRESETS[p];
}
export function setRepairDenoise(v: number) {
  repair.denoise = Math.round(v * 100) / 100;
  repair.preset = repair.denoise === REPAIR_PRESETS.remove ? "remove" : repair.denoise === REPAIR_PRESETS.fix ? "fix" : "custom";
}

/** Sends ONE request with the painted mask. Returns true when the server accepted it (202). */
export async function submitRepair(mask: string): Promise<boolean> {
  const t = repair.target;
  if (!t || repair.submitting || running.value || !repair.info) return false;
  const text = repair.text.replace(/\s+/g, " ").trim();
  if (text.length < 3) {
    repair.error = { message: "Опишите на английском, что должно получиться на месте маски." };
    return false;
  }
  if (/[\u0400-\u04ff]/.test(text)) {
    repair.error = { message: "Описание исправления нужно написать на английском." };
    return false;
  }
  repair.submitting = true;
  repair.error = null;
  try {
    const state = await startRepair(t.id, t.frame, { sourceVariant: t.variant, mask, text, denoise: repair.denoise, region: repair.region, preset: repair.preset });
    statusSeq++; // a status request sent before the 202 is stale now
    app.status = { features:app.status?.features,quality:app.status?.quality, poseControl:app.status?.poseControl, director: app.status?.director, comfy: app.status?.comfy ?? { ok: true }, run: state };
    app.connection = "ok";
    void loadCollections(); // the new slot is already in collection.json
    if (repair.target?.id === t.id && repair.target.frame === t.frame && repair.target.variant === t.variant) repair.target = null;
    return true;
  } catch (e) {
    repair.error = describeError(e);
    if (e instanceof ApiError && e.code === "ALREADY_RUNNING") void refreshStatus();
    return false;
  } finally {
    repair.submitting = false;
  }
}

// ---------- Best selection (confirmed by the server before it is shown as saved) ----------

export const bestBusy = reactive<Record<string, boolean>>({});
export const bestError = reactive<Record<string, string>>({});

export const pendingExportCount = reactive<Record<string, number>>({});

export function chooseBest(c: Collection, frame: number, variant: number) {
  return saveSelections(c, [{ frame, variant: c.selections[frame] === variant ? null : variant }]);
}

export function selectAll(c: Collection) {
  return saveSelections(c, selectableSingles(c));
}

// One lock per collection. A partial failure retains the choices already confirmed.
async function saveSelections(c: Collection, changes: { frame: number; variant: number | null }[]) {
  if (bestBusy[c.id] || !changes.length) return;
  bestBusy[c.id] = true;
  delete bestError[c.id];
  const selectedFrames = new Set(Object.keys(c.selections));
  for (const { frame, variant } of changes) {
    if (variant === null) selectedFrames.delete(String(frame));
    else selectedFrames.add(String(frame));
  }
  pendingExportCount[c.id] = selectedFrames.size;
  try {
    for (const { frame, variant } of changes) {
      const r = await apiSelectBest(c.id, frame, variant);
      changedCollection(c.id);
      const cur = live(c);
      cur.selections = r.selections;
      if (r.export) cur.export = r.export;
    }
  } catch (e) {
    bestError[c.id] = describeError(e).message + (describeError(e).details ? ` (${describeError(e).details})` : "");
  } finally {
    delete pendingExportCount[c.id];
    bestBusy[c.id] = false;
  }
}

// ---------- Feedback (serialised per collection: an old slow answer cannot overwrite a newer rating) ----------

export interface FeedbackDraft {
  rating: number | null;
  tags: string[];
  note: string;
  saving: boolean;
  error: string;
  /** Last confirmed note, independent of the current text and any pending PUT. */
  savedNote: string;
}
export const drafts = reactive<Record<string, FeedbackDraft>>({});

function syncDraft(d: FeedbackDraft, feedback: Feedback | null) {
  d.rating = feedback?.rating ?? null;
  d.tags = [...(feedback?.tags ?? [])];
  if (d.note === d.savedNote) d.note = feedback?.note ?? "";
  d.savedNote = feedback?.note ?? "";
}

export function draftOf(c: Collection): FeedbackDraft {
  if (!drafts[c.id]) {
    const d = { rating: null, tags: [], note: "", savedNote: "", saving: false, error: "" };
    syncDraft(d, live(c).feedback);
    drafts[c.id] = d;
  }
  return drafts[c.id];
}

/** Compare against what was actually sent. The previous server value may itself be
 * the user's new choice (especially when clearing a note while a save is pending). */
export async function persistFeedback(c: Collection): Promise<void> {
  const d = draftOf(c);
  if (d.saving) return;
  d.saving = true;
  d.error = "";
  try {
    for (;;) {
      const sent = { rating: d.rating, tags: [...d.tags], note: d.note };
      const changed = () => d.note !== sent.note || d.rating !== sent.rating ||
        d.tags.length !== sent.tags.length || d.tags.some((tag, i) => tag !== sent.tags[i]);
      try {
        const { feedback } = await saveFeedback(c.id, sent);
        changedCollection(c.id);
        live(c).feedback = feedback;
        d.savedNote = feedback?.note ?? "";
        if (changed()) continue;
        d.note = d.savedNote;
        return;
      } catch (e) {
        if (changed()) continue; // submit the newer snapshot, never retry the failed one
        const u = describeError(e);
        d.error = u.message + (u.details ? ` (${u.details})` : "");
        syncDraft(d, live(c).feedback);
        return;
      }
    }
  } finally {
    d.saving = false;
  }
}

export function rate(c: Collection, n: number) {
  const d = draftOf(c);
  d.rating = d.rating === n ? null : n; // clicking the current rating clears it
  void persistFeedback(c);
}
export function toggleTag(c: Collection, tag: string) {
  const d = draftOf(c);
  const i = d.tags.indexOf(tag);
  if (i >= 0) d.tags.splice(i, 1);
  else d.tags.push(tag);
  void persistFeedback(c);
}
export function saveNote(c: Collection) {
  const d = draftOf(c);
  if (d.note !== d.savedNote) void persistFeedback(c);
}

// ---------- Image feedback (NS-018): like / dislike + reasons for one image; independent of Best ----------

export const imageFbBusy = reactive<Record<string, boolean>>({});
export const imageFbError = reactive<Record<string, string>>({});
const fbQueue = new Map<string, Promise<void>>();

/** Requests of one collection run one at a time, in click order. `decide` runs when the request's turn comes, so quick consecutive
 * clicks build on the server's latest answer; returning null sends nothing. The UI shows the server's answer, never a guess. */
function queueImageFeedback(c: Collection, frame: number, variant: number, decide: (cur: ImageFeedback | undefined) => Parameters<typeof saveImageFeedback>[3] | null): Promise<void> {
  const next = (fbQueue.get(c.id) ?? Promise.resolve()).then(async () => {
    const body = decide(live(c).imageFeedback?.[`${frame}-${variant}`]);
    if (!body) return;
    imageFbBusy[c.id] = true;
    delete imageFbError[c.id];
    try {
      const r = await saveImageFeedback(c.id, frame, variant, body);
      changedCollection(c.id);
      const cur = live(c);
      cur.imageFeedback = { ...cur.imageFeedback };
      if (r.feedback) cur.imageFeedback[`${frame}-${variant}`] = r.feedback;
      else delete cur.imageFeedback[`${frame}-${variant}`];
    } catch (e) {
      const u = describeError(e);
      imageFbError[c.id] = u.message + (u.details ? ` (${u.details})` : "");
    } finally {
      imageFbBusy[c.id] = false;
    }
  });
  fbQueue.set(c.id, next);
  const release = () => { if (fbQueue.get(c.id) === next) fbQueue.delete(c.id); };
  void next.then(release, release);
  return next;
}

/** Click on "Нравится"/"Не нравится": the same verdict again removes the rating; switching verdict drops tags of the other kind. */
export const toggleVerdict = (c: Collection, frame: number, variant: number, verdict: "like" | "dislike"): Promise<void> =>
  queueImageFeedback(c, frame, variant, (cur) => ({ verdict: cur?.verdict === verdict ? null : verdict, tags: [] }));
export const toggleImageTag = (c: Collection, frame: number, variant: number, tag: string): Promise<void> =>
  queueImageFeedback(c, frame, variant, (cur) => (cur ? { verdict: cur.verdict, tags: cur.tags.includes(tag) ? cur.tags.filter((t) => t !== tag) : [...cur.tags, tag] } : null));
export const patchTaste = (c: Collection, frame: number, variant: number,
  decide: (current: ImageFeedback | undefined) => Omit<Extract<Parameters<typeof saveImageFeedback>[3], { independent: true }>, "independent">) =>
  queueImageFeedback(c, frame, variant, current => ({ independent: true, ...decide(current) }));
export const saveImageNote = (c: Collection, frame: number, variant: number, note: string, allowNew = false): Promise<void> =>
  queueImageFeedback(c, frame, variant, cur => (cur || allowNew) && (cur?.note ?? "") !== note.trim()
    ? allowNew ? { independent: true, note } : { note } : null);

// Keep a failed or in-flight note across panel closure and navigation. Never apply it to another variant.
export const imageNotes = reactive<Record<string, string>>({});
const pendingNotes = new Map<string, Promise<void>>();
// A field edited back to its saved value should follow the next server refresh.
function syncImageNotes(incoming: Collection) {
  const prefix = incoming.id + "/";
  for (const key of Object.keys(imageNotes)) {
    if (!key.startsWith(prefix) || pendingNotes.has(key)) continue;
    const slot = key.slice(prefix.length);
    const previous = live(incoming).imageFeedback[slot];
    const next = incoming.imageFeedback[slot];
    if ((previous && imageNotes[key] === (previous.note ?? "")) ||
        (next && imageNotes[key] === (next.note ?? ""))) delete imageNotes[key];
  }
}

export function persistImageNote(c: Collection, frame: number, variant: number, allowNew = false): Promise<void> {
  const slot = frame + "-" + variant;
  const key = c.id + "/" + slot;
  const pending = pendingNotes.get(key);
  if (pending) return pending;
  if (imageNotes[key] === undefined) return Promise.resolve();

  const save = async () => {
    while (imageNotes[key] !== undefined) {
      const sent = imageNotes[key];
      await saveImageNote(c, frame, variant, sent, allowNew);
      if (imageNotes[key] !== sent) continue;
      const saved = live(c).imageFeedback[slot];
      if (!saved && sent.trim() && !allowNew) {
        imageFbError[c.id] ??= "Оценка изображения снята. Комментарий остался в черновике.";
      } else if ((saved?.note ?? "") === sent.trim() && !imageFbError[c.id]) {
        delete imageNotes[key];
      }
      return;
    }
  };
  const task = save().finally(() => pendingNotes.delete(key));
  pendingNotes.set(key, task);
  return task;
}

// ---------- Image Arena (NS-019): pairwise comparisons of variants of one frame; independent of Best and image feedback ----------

export const arena = reactive({
  /** Saved verdicts of the open collection, keyed "frame:a-b". */
  history: {} as Record<string, Comparison>,
  loadedFor: null as string | null,
  loading: false,
  error: null as UiError | null,
  saving: false,
});
/** Identifies the current Arena session: every open and every close starts a new one, so answers to older requests are ignored. */
let arenaSeq = 0;

export async function loadArena(id: string): Promise<void> {
  const seq = ++arenaSeq;
  Object.assign(arena, { history: {}, loadedFor: null, loading: true, error: null, saving: false });
  try {
    const r = await getComparisons(id);
    if (seq === arenaSeq) Object.assign(arena, { history: r.comparisons, loadedFor: id });
  } catch (e) {
    if (seq === arenaSeq) arena.error = describeError(e);
  } finally {
    if (seq === arenaSeq) arena.loading = false;
  }
}

/** The Arena was closed: whatever is still in flight belongs to a dead session and changes nothing any more. */
export function closeArena() {
  arenaSeq++;
  Object.assign(arena, { history: {}, loadedFor: null, loading: false, error: null, saving: false });
}

/**
 * Saves one verdict (replacing an earlier one of the same pair). `saving` is set synchronously, before anything is awaited, so a
 * second call while one is in flight is refused (false) and sends nothing. The history changes only after the server confirms, and
 * only if the session that sent the request is still the current one. Returns true when the verdict was saved in this session.
 */
export async function submitComparison(id: string, frame: number, a: number, b: number, winner: number | null): Promise<boolean> {
  if (arena.saving || arena.loadedFor !== id) return false;
  const seq = arenaSeq;
  arena.saving = true;
  arena.error = null;
  try {
    const r = await saveComparison(id, frame, { variantA: Math.min(a, b), variantB: Math.max(a, b), winnerVariant: winner });
    if (seq !== arenaSeq) return false;
    arena.history = { ...arena.history, [pairKey(frame, a, b)]: r.comparison };
    return true;
  } catch (e) {
    if (seq === arenaSeq) arena.error = describeError(e);
    return false;
  } finally {
    if (seq === arenaSeq) arena.saving = false; // a stale request must not release the lock of a newer session
  }
}
