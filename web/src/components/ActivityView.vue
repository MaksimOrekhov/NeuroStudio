<script setup lang="ts">
const tasteReason: Record<string, string> = {
  missing: "Профиль ещё не построен", stale: "Нужна полная пересборка", empty: "Недостаточно данных",
  partial: "Не осталось подходящих подтверждённых выводов", pending: "Есть новые данные, подходящих выводов пока нет",
  "no-eligible": "Нет подходящих рекомендаций для этого запуска",
};
import { computed, ref, watch } from "vue";
import { elapsed, failedBeforeImages, stage } from "../activity";
import ExportActions from "./ExportActions.vue";
import { describeRunError } from "../errors";
import { formats } from "../formats";
import { pad2, titleOf } from "../lib";
import { formula, modelUsage, sceneList } from "../models";
import { dateFullRu, effortRu } from "../ru";
import { app, cancelGeneration, go, resultCollection, run as r, running } from "../store";
import CollectionDetail from "./CollectionDetail.vue";
import ErrorNote from "./ErrorNote.vue";
import LiveGrid from "./LiveGrid.vue";
import ReviewIcon from "./ReviewIcon.vue";
import RunHistory from "./RunHistory.vue";

const now = ref(Date.now());
watch(running, (active, _, cleanup) => {
  if (!active) return;
  now.value = Date.now();
  const timer = setInterval(() => now.value = Date.now(), 1000);
  cleanup(() => clearInterval(timer));
}, { immediate: true });

const cancelled = computed(() => r.value?.errorCode === "RUN_CANCELLED");
const failed = computed(() => r.value?.status === "failed" && !cancelled.value);
const planningFailed = computed(() => failedBeforeImages(r.value));
const groups = computed(() => {
  const x = r.value;
  if (!x || x.status === "idle" || planningFailed.value) return [];
  return Array.from({ length: x.collections }, (_, i) => {
    const id = x.finished[i] ?? (x.collection === i + 1 ? x.collectionId : undefined);
    const c = id ? resultCollection(id) : undefined;
    const title = c ? titleOf(c) : x.titles?.[i] ?? (id && id === x.collectionId ? x.title : undefined);
    return { c, title: title || "Коллекция " + (i + 1), active: x.status === "generating" && x.collection === i + 1 };
  });
});
</script>

<template>
  <div class="activity">
    <template v-if="r && r.status !== 'idle'">
      <section class="progress" :class="{ failed, cancelled }">
        <div class="headline">
          <h1 aria-live="polite">{{ stage(r) }}</h1>
          <div class="metrics">
            <b v-if="running && r.passes && ['Проверка качества','Восстановление'].includes(r.passes.stage)">{{ r.passes.stage }}</b>
            <b v-else>{{ r.done }} из {{ r.total }}{{r.passes?.skipped?' этапов':''}}</b>
            <time>{{ elapsed(r.startedAt, r.finishedAt, now) }}</time>
          </div>
          <button v-if="running && !r.regeneration && r.runId" class="btn sm cancel"
            :disabled="app.cancelling || r.cancelRequested || app.connection !== 'ok' "
            @click="cancelGeneration">{{ r.cancelRequested ? "Останавливаем…" : "Отменить" }}</button>
          <button v-if="!running" class="btn primary sm create" @click="go('create')">{{ planningFailed ? "Вернуться к созданию" : "Создать коллекцию" }}</button>
        </div>
        <p v-if="r.passes" aria-live="polite">{{r.passes.stage}} <template v-if="r.passes.state">· {{ ({queued:'Подготовлено',sending:'Отправка',submitted:'Подтверждено',running:'Выполняется',done:'Готово',recover:'Нужна сверка',cancelled:'Отменено',failed:'Ошибка'} as Record<string,string>)[r.passes.state] }}</template> · {{r.passes.file || (r.currentFrame ? 'Кадр '+r.currentFrame : '')}}
          · Standard {{r.passes.standard}} · Premium {{r.passes.premium}} <template v-if="r.passes.skipped"> · отложено {{r.passes.skipped}}</template><template v-if="r.total>r.done"> · осталось {{r.total-r.done}}</template>
          <span v-if="running && r.startedAt && r.done && r.total>r.done"> · примерно {{Math.ceil((now-Date.parse(r.startedAt))*(r.total-r.done)/r.done/60000)}} мин</span>
        </p>
        <div v-if="!planningFailed && !(running && r.done===r.total)" class="track" role="progressbar" aria-label="Обработанные этапы" :aria-valuenow="r.done" :aria-valuemax="r.total">
          <div :style="{ width: (100 * r.done / r.total) + '%' }" />
        </div>
        <ErrorNote v-if="failed" :error="describeRunError(r.error, r.errorCode)" />
        <ErrorNote v-if="running" :error="app.startError" />
        <ErrorNote :error="app.resultsError" />
        <p v-if="cancelled" class="muted small">{{ r.done ? "Готовые изображения сохранены в библиотеке." : "Изображения не создавались." }}</p>
      </section>

      <section v-for="(group, i) in groups" :key="(r.runId || r.startedAt || '') + '/' + i" class="group" :class="{ current: group.active }">
        <header>
          <span v-if="r.collections > 1" class="index">{{ pad2(i + 1) }}</span>
          <h2 :title="group.title">{{ group.title }}</h2>
          <template v-if="group.c">
            <button class="library" @click="go('library', group.c.id)">В библиотеку <ReviewIcon name="right" /></button>
            <ExportActions :c="group.c" />
          </template>
        </header>
        <CollectionDetail v-if="group.c" :key="group.c.id" :c="group.c" live />
        <LiveGrid v-else :run="r" />
      </section>

      <details class="params">
        <summary>Параметры запуска</summary>
        <p v-if="r.startedAt">{{ dateFullRu(r.startedAt) }} · {{ formula(r.collections, r.frames, r.variations) }}</p>
        <p v-if="r.theme">{{ r.theme }}</p>
        <p v-if="r.collectionFormat">{{ formats[r.collectionFormat].name }}</p>
        <p v-if="r.regeneration">Кадр {{ r.regeneration.frame }} · вариант {{ r.regeneration.variant }} из варианта {{ r.regeneration.sourceVariant }}</p>
        <p v-for="u in r.imageModels ? modelUsage(r.imageModels.models) : []" :key="u.model.id">{{ u.model.name }} · {{ sceneList(u.scenes) }}</p>
        <p v-if="r.codex">Codex · {{ r.codex.model || "По умолчанию" }} <template v-if="r.codex.reasoningEffort">· {{ effortRu(r.codex.reasoningEffort) }}</template></p>
        <p v-if="r.depth?.warning">{{ r.depth.warning }}</p>
        <template v-if="r.taste && r.taste.enabled !== false">
          <p>Профиль вкуса · {{ r.taste.text ? "подсказок в запросе " + r.taste.stats?.applied : "пропущен" }}</p>
          <p>{{ r.taste.error || r.taste.text || tasteReason[r.taste.reason] || r.taste.reason }}</p>
        </template>
        <p v-else-if="r.evolution?.enabled">Prompt Evolution · {{ r.evolution.applied ? "добавлен в запрос" : r.evolution.error || "пропущен" }}</p>
      </details>
    </template>
    <div v-else class="headline">
      <h1>{{ !r ? "Проверка состояния…" : "Нет активной генерации" }}</h1>
      <button v-if="r" class="btn primary sm create" @click="go('create')">Создать коллекцию</button>
    </div>
    <RunHistory />
  </div>
</template>

<style scoped>
.activity { max-width:1770px; margin:auto; }
.headline, header, .metrics, .library { display:flex; align-items:center; gap:12px; }
.headline { min-height:40px; }
h1 { margin-right:auto; font-size:clamp(23px,2.1vw,32px); line-height:1.2; letter-spacing:-.7px; }
.metrics { font-size:17px; font-variant-numeric:tabular-nums; white-space:nowrap; gap:20px; margin-right:12px; }
time { font-size:15px; color:var(--text-2); }
.track { background:var(--panel-3); height:4px; border-radius:4px; margin-top:17px; overflow:hidden; }
.track div { height:100%; background:var(--accent-2); border-radius:inherit; }
.failed .track div { background:var(--bad); }
.cancelled .track div { background:var(--muted); }
.progress p,.progress :deep(.note) { margin-top:12px; }
.group { margin-top:23px; }
.group + .group { border-top:1px solid var(--line); padding-top:21px; margin-top:32px; }
header { min-height:38px; margin-bottom:13px; gap:10px; }
.index { padding:4px 8px; font-size:13px; background:var(--panel-2); color:var(--muted); border-radius:7px; }
.current .index { background:var(--accent-soft); color:var(--accent-2); }
h2 { font-size:clamp(18px,1.45vw,23px); letter-spacing:-.35px; margin-right:auto; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.library { text-decoration:none; white-space:nowrap; background:none; border:none; font-size:14px; gap:3px; color:var(--text-2); padding:7px; border-radius:8px; }
.library:hover { color:var(--accent-2); background:var(--panel-2); }
.params { margin-top:25px; color:var(--text-2); font-size:14px; overflow-wrap:anywhere; }
.params p { margin-top:8px; white-space:pre-wrap; }
summary { cursor:pointer; width:fit-content; }
@media(max-width:720px) {
  .headline, header { flex-wrap:wrap; gap:8px; }
  h1 { width:100%; font-size:22px; }
  .metrics { margin-right:auto; gap:10px; font-size:15px; }
  .create { font-size:13px; padding:8px; }
  header { min-height:70px; }
  h2 { width:calc(100% - 50px); }
  .library { margin-right:auto; padding-left:0; }
}
</style>
