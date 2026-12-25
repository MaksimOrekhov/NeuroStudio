import { pullRequestUrl, type Progress } from "../../src/publication";
import { ref } from "vue";
import {
  active,
  measure,
  recordEdit,
  switchPhase,
  totals,
  type Measurement,
  type Phase,
} from "../../src/pilot";
const mode =
  typeof location === "undefined"
    ? null
    : new URLSearchParams(location.search).get("pilot");
export const enabled = mode === "1" || mode === "auto";
export const session = ref<Measurement>();
export const summary = ref("");
export const lastResult = ref("");
export const manual = ref(false);
export const externalSeconds = ref(0);
const key = "neurostudio.pilot.v1";
const idleLimit = 90000;
let tracking:
  | (Pick<Progress, "draftId" | "id" | "pr"> & { stage?: Progress["stage"] })
  | undefined;
let desired: Phase = "selection";
let visible = true;
let lastInput = 0;
let idle = false;

// Only foreground Studio work has an inactivity deadline. Queue waits run independently.
function settle(now = performance.now()) {
  const m = session.value;
  if (!m) return;
  if (active.includes(m.phase) && now >= lastInput + idleLimit) {
    switchPhase(m, "pause", lastInput + idleLimit);
    idle = true;
  }
  const away = active.includes(desired) && (!visible || idle);
  switchPhase(m, manual.value || away ? "pause" : desired, now);
}
function change(next: Phase) {
  const now = performance.now();
  settle(now);
  if (!active.includes(desired) && active.includes(next)) lastInput = now;
  desired = next;
  settle(now);
}
export function foreground(value: boolean) {
  settle();
  if (value && !visible) {
    if (desired === "github") desired = "pause";
    lastInput = performance.now();
  }
  visible = value;
  settle();
}
function presence() {
  foreground(!document.hidden && document.hasFocus());
}
function input(event?: Event) {
  if (!session.value) return;
  settle();
  if (!visible) return;
  if (
    desired === "github" &&
    (event?.type === "pointerdown" || event?.type === "keydown")
  )
    desired = "pause";
  lastInput = performance.now();
  idle = false;
  settle();
}
export function observeQueue(rows: Progress[]) {
  const job = tracking;
  if (!job || !session.value) return;
  const row = rows.find(
    (item) => item.id === job.id && item.draftId === job.draftId,
  );
  if (!row) return;
  if (job.pr !== row.pr && desired === "github") change("pause");
  job.pr = row.pr;
  if (row.stage === job.stage) return;
  job.stage = row.stage;
  switch (row.stage) {
    case "preparing":
    case "creating":
      change("files");
      break;
    case "checking":
      change("ci");
      break;
    case "deploying":
      change("delivery");
      break;
    case "cancelled":
    case "review":
    case "live":
      finish();
      break;
    default:
      change("pause");
  }
}
export function phase(next: Phase) {
  if (!session.value || next === "github") return;
  input();
  manual.value = next === "pause";
  if (manual.value) {
    if (desired === "github") desired = "pause";
    settle();
    return;
  }
  if (!tracking || tracking.stage === "waiting" || tracking.stage === "failed")
    change(next);
  else settle();
}
export function resume() {
  input();
  manual.value = false;
  settle();
}
export function start() {
  if (!enabled || session.value) return;
  presence();
  lastInput = performance.now();
  session.value = measure(lastInput, mode === "auto");
  summary.value = lastResult.value = "";
  externalSeconds.value = 0;
  settle();
}
function save(
  result: ReturnType<typeof totals> & {
    measurementId: string;
    githubConfirmedMs: number;
    githubExternalMs: number;
  },
) {
  summary.value = "Studio " + (result.activeMs / 1000).toFixed(1) + " с";
  if (result.githubConfirmedMs)
    summary.value += " + GitHub " + result.githubConfirmedMs / 1000 + " с";
  lastResult.value = JSON.stringify(result, null, 2);
  try {
    const history = JSON.parse(localStorage.getItem(key) ?? "[]");
    localStorage.setItem(
      key,
      JSON.stringify(
        [
          ...history.filter(
            (r: { measurementId?: string }) =>
              r.measurementId !== result.measurementId,
          ),
          result,
        ].slice(-50),
      ),
    );
  } catch {
    summary.value += " · запись недоступна";
  }
}
export function confirmGithub(seconds: number) {
  if (!lastResult.value || session.value || !Number.isFinite(seconds)) return;
  const r = JSON.parse(lastResult.value);
  if (r.automated || seconds < 0 || seconds * 1000 > r.githubExternalMs) return;
  r.githubConfirmedMs = Math.round(seconds * 1000);
  save(r);
}
export function finish() {
  const m = session.value;
  if (!m) return;
  settle();
  const githubExternalMs = Math.round(m.ms.github);
  externalSeconds.value = m.automated
    ? 0
    : Math.floor(githubExternalMs / 100) / 10;
  save({
    ...m,
    ...totals(m),
    measurementId: crypto.randomUUID(),
    githubExternalMs,
    githubConfirmedMs: 0,
  });
  tracking = undefined;
  session.value = undefined;
  manual.value = idle = false;
  desired = "selection";
  lastInput = 0;
}
export function requestTime(action: string, fields: object) {
  const m = session.value;
  if (!m || tracking) return () => {};
  const before = manual.value || m.phase === "pause" ? desired : m.phase;
  change(action === "vision" ? "vision" : "files");
  return (ok: boolean, bytes?: number, publicationId?: string) => {
    if (m !== session.value) return;
    if (ok) {
      if (
        action === "publish" &&
        publicationId &&
        "draftId" in fields &&
        typeof fields.draftId === "string"
      )
        tracking = { draftId: fields.draftId, id: publicationId };
      recordEdit(m, action, fields);
      if (bytes) m.bytes = bytes;
    }
    const next: Record<string, Phase> = {
      create: "selection",
      local: "suggestions",
      vision: "suggestions",
      review: "preview",
      resume: "preview",
      publish: "files",
    };
    change(ok ? (next[action] ?? before) : before);
  };
}
export function interaction(e: Event) {
  const m = session.value,
    el = e.target;
  if (!m || !(el instanceof Element) || el.closest(".pilot") || manual.value)
    return;
  input(e);
  const click =
    e.type === "click" ||
    (e.type === "auxclick" && (e as MouseEvent).button === 1);
  if (tracking) {
    const link = el.closest<HTMLAnchorElement>(".publications a[href]");
    if (
      click &&
      tracking.stage === "waiting" &&
      tracking.pr &&
      link &&
      link.dataset.operation === tracking.id &&
      link.dataset.draft === tracking.draftId &&
      link.href === pullRequestUrl(tracking.pr)
    ) {
      change("github");
      m.clicks++;
    }
    return;
  }
  if (m.phase === "pause") return;
  if (e instanceof MouseEvent && click && e.detail > 0) m.clicks++;
  if (m.phase === "files" || m.phase === "vision") return;
  if (
    el.closest(".final aside label,.final aside select,.final aside .primary")
  )
    change("confirm");
  else if (el.closest(".surface,[data-key$=portrait],[data-key$=landscape]"))
    change("crop");
  else if (el.closest(".line .value,[data-key='0date']")) change("metadata");
  else if (el.closest(".tile") && m.phase !== "crop") change("suggestions");
}
let controller: AbortController | undefined;
let tick: number | undefined;
export function listen() {
  if (!enabled || controller) return;
  controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  for (const name of ["pointerdown", "click", "auxclick"])
    document.addEventListener(name, interaction, options);
  for (const name of ["keydown", "wheel", "pointermove"])
    document.addEventListener(name, input, options);
  document.addEventListener("visibilitychange", presence, options);
  window.addEventListener("blur", () => foreground(false), {
    signal: controller.signal,
  });
  window.addEventListener("focus", presence, { signal: controller.signal });
  window.addEventListener("pagehide", finish, { signal: controller.signal });
  tick = window.setInterval(() => settle(), 1000);
}
export function unlisten() {
  controller?.abort();
  controller = undefined;
  window.clearInterval(tick);
}
