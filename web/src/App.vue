<script setup lang="ts">
import { computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, type AsyncComponentLoader } from "vue";
import PilotTimer from "./components/PilotTimer.vue";
import { listen, unlisten } from "./pilot";
import CreateView from "./components/CreateView.vue";
import { W, nPlural } from "./ru";
import { app, go, pendingSelection, run, running, startPolling, stopPolling, ui, type View } from "./store";

// Keep navigation available if an open tab references a chunk from an older build.
// Reload only on request, since the current session may contain unsaved edits.
function lazyView(loader: AsyncComponentLoader) {
  return defineAsyncComponent({
    loader,
    delay: 150,
    timeout: 15_000,
    loadingComponent: () => h("p", { role: "status" }, "Загрузка раздела…"),
    errorComponent: () => h("div", { role: "alert" }, [
      h("p", "Не удалось загрузить раздел. Сохраните изменения в других разделах перед обновлением страницы."),
      h("button", { class: "btn", onClick: () => window.location.reload() }, "Обновить страницу"),
    ]),
  });
}
const Studio = lazyView(() => import("./poses/Studio.vue"));
const ActivityView = lazyView(() => import("./components/ActivityView.vue"));
const SettingsView = lazyView(() => import("./components/SettingsView.vue"));
const LibraryView = lazyView(() => import("./components/LibraryView.vue"));

const tabs: { id: View; label: string }[] = [
  { id: "create", label: "Создание" },
  { id: "library", label: "Библиотека" },
  { id: "poses", label: "Pose Studio" },
  { id: "activity", label: "Запуски" },
];
const state = computed(() => run.value?.status ?? "idle");
const pct = computed(() => (run.value?.total ? Math.round((run.value.done / run.value.total) * 100) : 0));
const runLabel = computed(() => {
  if (state.value === "planning") return "Codex составляет план";
  const rg = run.value?.regeneration;
  if (rg?.repair) return { generating: `Исправление области · кадр ${String(rg.frame).padStart(2, "0")}…`, completed: "Исправление завершено", failed: "Исправление остановлено" }[state.value as string] ?? "";
  if (rg) return { generating: `Перегенерация кадра ${String(rg.frame).padStart(2, "0")}…`, completed: "Перегенерация завершена", failed: "Перегенерация остановлена" }[state.value as string] ?? "";
  if (state.value === "generating") return `Генерация ${run.value?.done}/${run.value?.total}`;
  if (state.value === "completed") return "Генерация завершена";
  if (run.value?.errorCode === "RUN_CANCELLED") return "Генерация отменена";
  if (state.value === "failed") return "Генерация остановлена";
  return "";
});
onMounted(listen);
onBeforeUnmount(unlisten);
onMounted(startPolling);
onBeforeUnmount(stopPolling);
</script>

<template>
  <div class="shell" :class="{ studio: ui.view === 'create' || ui.view === 'settings' }">
    <header class="top">
      <div class="brand"><b>Neuro<span>Studio</span></b></div>

      <PilotTimer/>
      <nav class="tabs" aria-label="Разделы">
        <button v-for="t in tabs" :key="t.id" :class="{ on: ui.view === t.id }" :aria-current="ui.view === t.id ? 'page' : undefined" @click="go(t.id)">
          {{ t.label }}
          <span v-if="t.id === 'library' && pendingSelection" class="count" :title="`Требуется выбор лучших: ${nPlural(pendingSelection, W.collection)}`">{{ pendingSelection }}</span>
          <span v-if="t.id === 'activity' && running" class="live" aria-label="идёт генерация" />
          <span v-if="t.id === 'activity' && state === 'failed' && run?.errorCode !== 'RUN_CANCELLED'" class="live bad" aria-label="последняя генерация остановлена" />
        </button>
      </nav>

      <div class="right">
        <button v-if="state !== 'idle'" class="runpill" :class="run?.errorCode === 'RUN_CANCELLED' ? 'cancelled' : state" title="Открыть «Запуски»" @click="go('activity')">
          <span v-if="running" class="spinner" />
          <span v-else class="dot" />
          <span class="rl">{{ runLabel }}</span>
          <span v-if="state === 'generating'" class="mini"><span :style="{ width: pct + '%' }" /></span>
        </button>
        <button class="gear" aria-label="Настройки" title="Настройки" :aria-current="ui.view === 'settings' ? 'page' : undefined" @click="go('settings')">
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 2h4l.7 2.6 2 .9 2.4-1.3 2.2 3.6-2 2 .2 2.2-.2 2.2 2 2-2.2 3.6-2.4-1.3-2 .9L14 22h-4l-.7-2.6-2-.9-2.4 1.3-2.2-3.6 2-2L4.5 12l.2-2.2-2-2 2.2-3.6 2.4 1.3 2-.9Z"/>
            <circle cx="12" cy="12" r="3.3"/>
          </svg>
        </button>
      </div>
    </header>

    <p v-if="app.connection === 'lost'" class="lost" role="alert">
      Нет связи с сервером NeuroStudio. Показано последнее известное состояние. Связь проверяется автоматически.
    </p>

    <main :class="{ 'pose-main': ui.view === 'poses', gallery: ui.view === 'library' || ui.view === 'activity' }">
      <CreateView v-if="ui.view === 'create'" />
      <SettingsView v-else-if="ui.view === 'settings'" />
      <LibraryView v-else-if="ui.view === 'library'" />
      <Studio v-else-if="ui.view === 'poses'" />
      <ActivityView v-else />
    </main>

    <div class="toast" role="status" aria-live="polite">
      <div v-if="ui.toast" class="tmsg">{{ ui.toast }}</div>
    </div>
  </div>
</template>

<style scoped>
.top > .pilot { grid-column: 1 / -1; grid-row: 2; justify-self: center; flex-wrap: wrap; }
@media (max-width: 800px) { .top > .pilot { grid-row: 3; } }
.shell { min-height: 100vh; }
.top { position: sticky; top: 0; z-index: 20; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 20px; padding: 12px 32px; background: rgba(10, 11, 15, 0.88); backdrop-filter: blur(12px); border-bottom: 1px solid var(--line); }
.brand b { font-size: 20px; letter-spacing: -0.7px; }
.brand b span { color: var(--accent-2); }
.tabs { display: flex; gap: 4px; padding: 3px; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; }
.tabs button { position: relative; display: flex; align-items: center; gap: 8px; padding: 7px 22px; border: 0; border-radius: 9px; background: none; color: var(--text-2); font-weight: 500; font-size: 15px; }
.tabs button:hover:not(.on) { color: var(--text); background: var(--panel-2); }
.tabs button.on { background: var(--panel-3); color: var(--text); }
.count { min-width: 20px; padding: 0 6px; border-radius: 99px; background: var(--accent-soft); color: var(--accent-2); font-size: 12px; line-height: 20px; text-align: center; }
.live { width: 7px; height: 7px; border-radius: 50%; background: var(--accent-2); box-shadow: 0 0 0 3px var(--accent-soft); }
.live.bad { background: var(--bad); box-shadow: 0 0 0 3px var(--bad-soft); }
.right { display: flex; align-items: center; justify-content: flex-end; gap: 10px; min-width: 0; }
.runpill { display: flex; align-items: center; gap: 8px; padding: 5px 14px; border-radius: 99px; border: 1px solid var(--line-2); background: var(--panel); color: var(--text); font-size: 13px; min-width: 0; }
.runpill:hover { border-color: var(--accent); }
.runpill .dot { background: var(--ok); }
.runpill.cancelled .dot { background: var(--muted); }
.runpill.failed .dot { background: var(--bad); }
.runpill .rl { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini { width: 64px; height: 4px; border-radius: 99px; background: var(--panel-3); overflow: hidden; flex: none; }
.mini span { display: block; height: 100%; background: var(--accent-2); transition: width 0.4s; }
.gear { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: 11px; border: 1px solid var(--line-2); color: var(--text-2); background: var(--panel); }
.gear:hover, .gear[aria-current] { color: #cabbff; background: var(--accent-soft); border-color: var(--accent-2); }
.studio { background: radial-gradient(ellipse at 50% 0, #1b192b, transparent 62%), #0b0c11; }
.studio main { padding: clamp(24px, 5vh, 60px) 0 32px; width: 92%; }
.studio :deep(h1) { font-size: clamp(25px, 4vw, 32px); letter-spacing: -1px; margin-bottom: 18px; }
.lost { margin: 0; padding: 8px 32px; background: var(--warn-soft); color: #f7c06a; font-size: 14px; border-bottom: 1px solid rgba(245, 165, 36, 0.25); }
/* Desktop only (27" 2560×1440 primary, 1920×1080 secondary): wide but bounded content area. */
main { padding: 28px 40px 80px; max-width: 2240px; margin: 0 auto; }
.gallery { max-width: none; padding: 26px clamp(16px, 2.6vw, 64px) 48px; }
@media (max-width: 800px) { .gallery { padding: 18px 4% 32px; } }
.toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 50; pointer-events: none; }
.tmsg { background: var(--panel-3); border: 1px solid var(--line-2); color: var(--text); padding: 10px 18px; border-radius: 10px; box-shadow: var(--shadow); font-size: 14px; max-width: 640px; }
@media (max-width: 1360px) {
  .top { padding: 10px 20px; }
  main { padding: 20px 20px 80px; }
}
@media (max-width: 1030px) {
  .mini { display: none; }
  .tabs button { padding: 7px 12px; }
}
@media (max-width: 800px) {
  .top { grid-template-columns: auto minmax(0, 1fr); gap: 10px; padding: 10px 4%; }
  .tabs { grid-area: 2 / 1 / 3 / 3; justify-content: space-around; gap: 0; }
  .tabs button { justify-content: center; flex: 1; padding: 8px 3px; font-size: 13px; gap: 4px; }
  .runpill { padding: 5px 8px; }
  .studio main { padding-top: 24px; }
  .toast { width: 92%; }
}
main.pose-main { padding: 0; max-width: none; width: 100%; }
.shell:has(.pose-main) { height:100dvh;display:flex;flex-direction:column; }
.pose-main {flex:1;min-height:0;}
</style>
