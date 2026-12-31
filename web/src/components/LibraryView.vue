<script setup lang="ts">
import QualityStats from "./QualityStats.vue";
import { isLandscape } from "../../../src/resolution";
import { computed, watch } from "vue";
import { badgeOf, filterLibrary, finalOf, hasIssues, needsSelection, scenesOf, titleOf } from "../lib";
import { dateRu, nPlural, W } from "../ru";
import { app, currentCollection, go, ui } from "../store";
import ErrorNote from "./ErrorNote.vue";
import CollectionDetail from "./CollectionDetail.vue";
import Thumb from "./Thumb.vue";
import ReviewIcon from "./ReviewIcon.vue";
import PublicationStatus from "./PublicationStatus.vue";
import {ref as vueRef} from "vue"
import DesktopEdition from "./DesktopEdition.vue";
import ReleaseDrafts from "./ReleaseDrafts.vue";

const state = ui.library;
const filters = computed(() => [
  { id: "all", label: "Все", n: app.collections.length },
  { id: "select", label: "Требуется выбор", n: app.collections.filter(needsSelection).length },
  { id: "done", label: "Готово к экспорту", n: app.collections.filter(c => c.export.ready).length },
  { id: "issues", label: "С проблемами", n: app.collections.filter(hasIssues).length },
]);
const shown = computed(() => filterLibrary(app.collections, state));
watch(() => ui.openCollection, id => {
  if (id) return;
  const y = state.scroll;
  requestAnimationFrame(() => {
    if (!ui.openCollection && ui.view === "library") window.scrollTo(0, y);
  });
}, { immediate: true, flush: "post" });
const editions=vueRef<InstanceType<typeof DesktopEdition>>()
function showDraft(id:string,renew=false){
  if(id.startsWith("desktop:")) editions.value?.open(id);
  else if(renew) releases.value?.renew(id);
  else releases.value?.open(id);
}
const releases=vueRef<InstanceType<typeof ReleaseDrafts>>()
</script>

<template>
  <CollectionDetail v-if="currentCollection" :key="currentCollection.id" :c="currentCollection" />
  <div v-else-if="ui.openCollection" class="lib">
    <button class="btn ghost sm" @click="go('library')">← Библиотека</button>
    <p class="muted">Коллекция загружается или не найдена.</p>
  </div>
  <div v-else class="lib">
    <QualityStats v-if="app.status?.features?.statistics" />
    <div class="toolbar">
      <h1>Библиотека <small>{{ nPlural(app.collections.length, W.collection) }}</small></h1>
      <ReleaseDrafts ref="releases" />
      <DesktopEdition ref="editions" v-if="app.collections.some(c=>isLandscape(c.generation))" />
      <label class="search">
        <ReviewIcon name="search" />
        <input v-model="state.query" class="input" type="search" placeholder="Поиск по названию" aria-label="Поиск по названию коллекции" />
      </label>
      <select v-model="state.sort" aria-label="Сортировка">
        <option value="newest">Сначала новые</option>
        <option value="oldest">Сначала старые</option>
        <option value="rating">По оценке</option>
      </select>
    </div>
    <PublicationStatus @renew="showDraft($event,true)" @open="showDraft($event)"/>
    <div class="filters" role="group" aria-label="Фильтр коллекций">
      <button v-for="f in filters" :key="f.id" :aria-pressed="state.filter === f.id" @click="state.filter = f.id">
        {{ f.label }} <span>{{ f.n }}</span>
      </button>
    </div>
    <ErrorNote :error="app.collectionsError" />
    <div v-if="!shown.length && app.collectionsLoaded" class="empty">
      <p>{{ app.collections.length ? "Подходящих коллекций нет" : "Коллекций пока нет" }}</p>
      <button v-if="!app.collections.length" class="btn primary" @click="go('create')">Создать коллекцию</button>
      <button v-else class="btn" @click="state.filter = 'all'; state.query = ''">Показать все</button>
    </div>
    <div class="rows">
      <button v-for="c in shown" :key="c.id" class="row" :aria-label="'Открыть коллекцию «' + titleOf(c) + '»'" @click="go('library', c.id)">
        <span class="strip" :class="{ wide: isLandscape(c.generation) }">
          <span v-for="s in scenesOf(c)" :key="s.frame" class="th">
            <template v-for="file in [finalOf(c,s)?.image ?? s.variants.find(v => v.image)?.image]" :key="file">
              <Thumb v-if="file" :id="c.id" :file="file" :alt="'Кадр ' + s.frame" />
              <span v-else-if="c.status === 'running'" class="spinner" />
              <span v-else>Нет кадра</span>
            </template>
          </span>
          <span v-if="c.status !== 'done'" class="status" :class="badgeOf(c).cls">{{ badgeOf(c).text }}</span>
        </span>
        <span class="caption">
          <b>{{ titleOf(c) }}{{ c.generation?.contentMode==='scenery' ? " · Локации" : "" }}</b>
          <span v-if="c.feedback?.rating" class="rating" :aria-label="'Оценка ' + c.feedback.rating">★ {{ c.feedback.rating }}</span>
        </span>
        <time :datetime="c.createdAt">{{ dateRu(c.createdAt) }}</time>
      </button>
    </div>
  </div>
</template>

<style scoped>
.lib { max-width: 2400px; margin: auto; }
.toolbar, .caption, .filters { display: flex; align-items: center; gap: 12px; }
.toolbar { flex-wrap: wrap; }
h1 { margin-right: auto; font-size: 30px; letter-spacing: -.8px; }
small, time { font-weight: 400; font-size: 14px; color: #a7a9bb; letter-spacing: 0; }
small { margin-left: 8px; }
.search { position: relative; }
.search svg { position: absolute; top: 10px; left: 12px; color: var(--muted); }
.search input { padding-left: 40px; }
select { width: auto; }
.filters { margin: 18px 0 24px; flex-wrap: wrap; gap: 6px; }
.filters button { border: 0; padding: 7px 13px; font-size: 14px; border-radius: 20px; color: var(--text-2); background: var(--panel-2); }
.filters span { opacity: .75; margin-left: 5px; font-size: 12px; }
.filters button:hover { color: white; }
.filters [aria-pressed=true] { color: #d7ceff; background: #352c50; }
.empty { padding: 60px 0; text-align: center; color: var(--text-2); }
.empty button { margin-top: 16px; }
.rows { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 432px), 1fr)); gap: 30px 22px; }
.row { padding: 0; border: 0; border-radius: 12px; background: none; text-align: left; min-width: 0; align-self: start; }
.strip { position: relative; border-radius: 12px; display: flex; justify-content: center; gap: 2px; overflow: hidden; aspect-ratio: 45/17; background: #161720; }
.strip.wide { display:grid; grid-template-columns:repeat(2, 1fr); grid-auto-rows:1fr; aspect-ratio:16/9; }
.strip.wide .th { width:100%; min-height:0; }
.strip.wide .th:only-child { grid-column:1/-1; }
.th { display: grid; place-items: center; position: relative; min-width: 0; width: 25%; height: 100%; color: var(--muted); font-size: 12px; }
.th :deep(img) { position: absolute; }
.row:hover .strip { box-shadow: 0 0 0 2px #ad9cfd; }
.row:hover b { color: #cabbff; }
.caption { margin: 11px 1px 2px; justify-content: space-between; }
b { font-size: 17px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; }
.rating { color: #ffce75; flex: none; font-size: 14px; }
.status { position: absolute; top: 10px; left: 10px; padding: 4px 10px; background: #11121be8; border-radius: 7px; font-size: 12px; }
.bad { color: #ffa4af; }
.warn { color: #ffcd95; }
@media (max-width: 800px) {
  h1 { width: 100%; font-size: 25px; }
  .toolbar { gap: 6px; }
  .search { flex: 1; min-width: 120px; }
  .search input, select { font-size: 13px; }
  .filters button { font-size: 12px; padding: 7px 10px; }
  .filters { margin: 12px 0 18px; }
  .rows { gap: 22px; }
}
</style>
