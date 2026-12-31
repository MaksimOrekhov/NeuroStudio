import type { RunRecord, RunState } from "./api";

export function elapsed(start?: string, end?: string, now?: number) {
  const ms = (end ? Date.parse(end) : now ?? NaN) - Date.parse(start ?? "");
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const seconds = Math.floor(ms / 1000);
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return parts.map(n => String(n).padStart(2, "0")).join(":");
}

export function outcome(r: Pick<RunRecord, "errorCode">) {
  if (r.errorCode === "RUN_CANCELLED") return "Отменено";
  if (r.errorCode?.startsWith("CODEX_") || r.errorCode === "PLAN_INVALID") return "Ошибка планирования Codex";
  return r.errorCode === "COMFY_UNREACHABLE" ? "ComfyUI недоступен" : "Ошибка генерации";
}

export function failedBeforeImages(r?: RunState | null) {
  return r?.status === "failed" && r.errorCode !== "RUN_CANCELLED" &&
    !r.done && !r.collectionId && !r.finished.length;
}

export function stage(r: RunState) {
  if (r.status === "cancelled") return "Остановлено пользователем";
  if (r.status === "failed") return outcome(r);
  if (r.status === "completed") return "Генерация завершена";
  if (r.cancelRequested) return "Останавливаем генерацию после текущего задания…";
  if (r.status === "planning") return r.collections > 1 ? "Codex придумывает коллекции…" : "Codex придумывает коллекцию…";
  if (r.regeneration) return r.regeneration.repair ? "Исправление области" : "Создание варианта";
  return r.collections > 1 ? `Коллекция ${r.collection} из ${r.collections}` : "Создание изображений";
}

export function historyCount(h: RunRecord) {
  if (h.status === "completed") return h.totalImages;
  if (!h.collectionIds.length) return 0;
  if (h.results?.length !== h.collectionIds.length) return "—";
  return h.results.reduce((n, c) => n + c.count, 0);
}
