import type { Progress } from "../../src/publication";
import { ref } from "vue";
import { measure, recordEdit, switchPhase, totals, type Measurement, type Phase } from "../../src/pilot";
const mode = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("pilot");
export const enabled = mode === "1" || mode === "auto";
export const session = ref<Measurement>();
export const summary = ref("");
export const lastResult = ref("");
const key = "neurostudio.pilot.v1";
// Keep correlation strictly in memory, never in the exported measurement.
let tracking: { draftId: string; stage?: Progress["stage"] } | undefined;
export function observeQueue(rows: Progress[]) {
  if (!tracking || !session.value) return;
  const row = rows.find((item) => item.draftId === tracking?.draftId);
  if (!row || row.stage === tracking.stage) return;
  tracking.stage = row.stage;
  switch (row.stage) {
    case "preparing":
    case "creating":
      phase("files");
      break;
    case "checking":
      phase("ci");
      break;
    case "deploying":
      phase("delivery");
      break;
    case "live":
      finish();
      break;
    default:
      phase("pause");
  }
}
export function phase(next: Phase) {
  if (session.value) switchPhase(session.value, next, performance.now());
}
export function start() {
  if (!enabled) return;
  session.value = measure(performance.now(), mode === "auto");
  summary.value = "";
  lastResult.value = "";
}
export function finish() {
  const m = session.value;
  if (!m) return;
  phase("pause");
  const stats = totals(m);
  summary.value = (stats.activeMs / 1000).toFixed(1) + " с активно";
  const result = { ...m, ...stats };
  lastResult.value = JSON.stringify(result, null, 2);
  try {
    const history = JSON.parse(localStorage.getItem(key) ?? "[]");
    localStorage.setItem(key, JSON.stringify([...history, result].slice(-50)));
  } catch {
    summary.value += " · запись недоступна";
  }
  tracking = undefined;
  session.value = undefined;
}
export function requestTime(action: string, fields: object) {
  const m = session.value;
  if (!m || tracking) return () => {};
  const before = m.phase;
  phase(action === "vision" ? "vision" : "files");
  return (ok: boolean, bytes?: number) => {
    if (m !== session.value) return;
    if (ok) {
      if (action === "publish" && "draftId" in fields && typeof fields.draftId === "string")
        tracking = { draftId: fields.draftId };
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
    phase(ok ? (next[action] ?? before) : before);
  };
}
export function interaction(e: Event) {
  const m = session.value,
    el = e.target;
  if (!m || !(el instanceof Element) || el.closest(".pilot")) return;
  if (tracking && el.closest('.publications a[href^="https://github.com/"]')) phase("github");
  if (m.phase === "pause") return;
  // A label also dispatches a synthetic click with detail zero on its checkbox.
  if (e instanceof MouseEvent && e.type === "click" && e.detail > 0) m.clicks++;
  if (tracking || m.phase === "files" || m.phase === "vision") return;
  if (el.closest(".final aside label,.final aside select,.final aside .primary")) phase("confirm");
  else if (el.closest(".surface,[data-key$=portrait],[data-key$=landscape]")) phase("crop");
  else if (el.closest(".line .value,[data-key='0date']")) phase("metadata");
  else if (el.closest(".tile") && m.phase !== "crop") phase("suggestions");
}
export function listen() {
  if (!enabled) return;
  document.addEventListener("pointerdown", interaction, true);
  document.addEventListener("click", interaction, true);
  window.addEventListener("pagehide", finish);
}
export function unlisten() {
  document.removeEventListener("pointerdown", interaction, true);
  document.removeEventListener("click", interaction, true);
  window.removeEventListener("pagehide", finish);
}
