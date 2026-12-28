<script setup lang="ts">
import { computed } from "vue";
import type { RunRecord } from "../api";
import { elapsed, historyCount, outcome } from "../activity";
import { describeRunError } from "../errors";
import { formats } from "../formats";
import { formula } from "../models";
import { dateFullRu, effortRu } from "../ru";
import { app, go, run, running } from "../store";
import ErrorNote from "./ErrorNote.vue";
import Thumb from "./Thumb.vue";

const records = computed(() => app.runs.filter(h => !running.value || h.id !== run.value?.runId));
const status = (h: RunRecord) => h.status === "completed" ? "Завершено" : h.status === "interrupted" ? "Прервано"
  : h.status === "running" ? "В работе" : outcome(h);
</script>

<template>
  <details class="history" :open="!running">
    <summary>История запусков</summary>
    <ErrorNote :error="app.runsError" />
    <p v-if="app.runsLoaded && !records.length" class="muted">Предыдущих запусков пока нет</p>
    <article v-for="h in records" :key="h.id">
      <div class="info">
        <time>{{ Number.isFinite(Date.parse(h.createdAt)) ? dateFullRu(h.createdAt) : "Дата неизвестна" }}</time>
        <h3>{{ h.theme || (h.collections > 1 ? "Коллекций: " + h.collections : h.results?.[0]?.title || "Без темы") }}</h3>
        <div class="stats">
          <span :class="h.errorCode === 'RUN_CANCELLED' ? '' : h.status">{{ status(h) }}</span>
          <span>{{ historyCount(h) }} из {{ h.totalImages }}</span>
          <span :title="h.finishedAt ? 'Длительность' : 'Время окончания не записано'">{{ elapsed(h.createdAt, h.finishedAt) }}</span>
        </div>
      </div>
      <div class="links">
        <button v-for="c in h.results" :key="c.id" @click="go('library', c.id)">
          <span v-if="c.preview" class="mini" :class="{ wide:c.landscape }"><Thumb :id="c.id" :file="c.preview" /></span>
          <span>{{ c.title }}{{ c.scenery ? " · Локации" : "" }}</span>
        </button>
      </div>
      <details class="more">
        <summary>Подробнее</summary>
        <div>
          <p>{{ formula(h.collections,h.frames,h.variations) }} <template v-if="h.collectionFormat"> · {{ formats[h.collectionFormat].name }}</template></p>
          <p v-if="h.imageModels">{{ h.imageModels.models.join(" · ") }}</p>
          <p v-if="h.codex">Codex · {{ h.codex.model || "По умолчанию" }} <template v-if="h.codex.reasoningEffort">· {{ effortRu(h.codex.reasoningEffort) }}</template> <template v-if="h.codex.seconds != null">· {{ Number(h.codex.seconds).toFixed(1) }} с</template></p>
          <p v-if="h.personalized != null">Профиль вкуса {{ h.personalized ? "добавлен в запрос" : "не использован" }}</p>
          <p v-if="h.status === 'interrupted'">Запуск прерван при остановке сервера.</p>
          <ErrorNote v-if="h.errorCode !== 'RUN_CANCELLED' && (h.error || h.errorCode)" :error="describeRunError(h.error, h.errorCode)" />
        </div>
      </details>
    </article>
    <p v-if="app.runs.length >= 50" class="muted">Показаны последние 50 запусков</p>
  </details>
</template>

<style scoped>
.history { scroll-margin-top:90px; border-top:1px solid var(--line); margin-top:32px; padding-top:20px; }
summary { cursor:pointer; font-size:20px; font-weight:600; width:fit-content; }
summary::marker { font-size:12px; color:var(--muted); }
article { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1.4fr) auto; gap:20px; align-items:center; padding:19px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
time,.stats,.more,.muted { font-size:13px; color:var(--text-2); }
.stats,.links,button { display:flex; align-items:center; gap:14px; }
.stats,.links { flex-wrap:wrap; }
h3 { font-size:16px; margin:4px 0 6px; }
.completed { color:var(--ok); }
.failed { color:var(--bad); }
.links { gap:8px; }
button { padding:4px 10px 4px 4px; background:var(--panel); border:1px solid var(--line); border-radius:9px; color:var(--text); font-size:13px; text-align:left; gap:9px; max-width:100%; }
button:hover { border-color:var(--accent-2); }
button span:last-child { max-width:15ch; }
.mini.wide { width:90px; aspect-ratio:16/9; }
.mini { width:42px; aspect-ratio:45/68; flex:none; position:relative; border-radius:5px; overflow:hidden; }
.more summary { font-size:14px; font-weight:400; }
.more[open] { grid-column:1/-1; }
.more[open] summary { color:var(--accent-2); }
.more div,.muted { margin-top:12px; }
@media(max-width:780px) {
  article { grid-template-columns:1fr; gap:10px; }
  .links:empty { display:none; }
}
</style>
