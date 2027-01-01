<script setup lang="ts">
import {app} from '../store';
import { computed, ref, onMounted, onBeforeUnmount } from "vue";
import {
  enabled, fill, notice, available, editorMode, modeLabel,
  studio as s,
  broken,
  url,
  scenes,
  dirty,
  active,
  pack,
  draft,
  saved,
  modelConflict,
  target,
  compose,
  openGallery,
  finish,
  replace,
} from "./state";
import { resolve, assign, toggleLock, resize, title, choose, profiles, matches, type Scene, type Pose } from "./core";
import Print from "./Print.vue";
import Icon from "./Icon.vue";
const strip = ref<HTMLElement>();
const modelNote = computed(() =>
  scenes.value
    .map((_, i) => (modelConflict(i) ? i + 1 : null))
    .filter(Boolean)
    .join(", "),
);
const options = computed(() =>
  pack.value.poses.filter(
    (p) => matches(p, "", s.quick, saved.stars) && p.views.some((v) => v.formats.includes(target.value)),
  ),
);
const info = (scene: Scene) => resolve(pack.value, scene.choice);
const allLocked = computed(() => scenes.value.every((s) => s.locked));
const count = computed(() => scenes.value.filter((s) => s.locked).length);
const conflicts = computed(() =>
  scenes.value.some((scene) => {
    const item = info(scene);
    return scene.choice && (!item || scene.choice.profile !== target.value ||
      broken.has(url(item.v, "card")) || broken.has(url(item.v, "full")));
  }),
);
function move(index: number, delta: number) {
  const rows = draft.value.scenes;
  const [row] = rows.splice(index, 1);
  rows.splice(index + delta, 0, row);
  draft.value.generation++;
  s.active = row.id;
}
function change(n: number) {
  resize(draft.value, n);
  s.active = active.value.id;
}
function applyPose(p: Pose) {
  const liked=saved.views?.[p.id];
  const c=liked && liked.profile===target.value && resolve(pack.value,liked)?liked:
    choose(pack.value, p, target.value, undefined, active.value.choice);
  replace(c);
}
function shuffle(scene:Scene){
  const pool=options.value.filter(p=>p.id!==scene.choice?.pose && p.views.some(v=>
    v.formats.includes(target.value) && v.geometry!=="Invalid" && !broken.has(url(v,"card"))));
  if(!pool.length){notice.value="Нет других совместимых поз в фильтре";return;}
  s.active=scene.id;
  applyPose(pool[Math.floor(Math.random()*pool.length)]);
}
function visit(scene: Scene) {
  s.active = scene.id;
  if (info(scene)) compose();
  else openGallery();
}
onMounted(() => {
  if (strip.value) strip.value.scrollLeft = s.ribbon;
});
onBeforeUnmount(() => {
  if (strip.value) s.ribbon = strip.value.scrollLeft;
});
</script>
<template>
  <section class="ps-series">
    <div class="ps-heading ps-row">
      <h1>Pose Studio</h1>
      <select
        aria-label="Размер черновика"
        :value="draft.count"
        @change="change(Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="n in 16" :key="n" :value="n">
          {{ n }} {{ n === 1 ? "кадр" : n < 5 ? "кадра" : "кадров" }}
        </option>
      </select>
      <small
        >{{ enabled ? modeLabel[editorMode] : count === draft.count ? "Manual" : count ? "Mixed" : "Черновик" }} · {{ profiles[target].name }}</small
      >
      <span v-if="dirty" class="ps-pending" role="status">Не применено</span>
      <span class="ps-flex" />
      <button class="btn ghost" @click="finish(false)">Отмена</button>
      <button v-if="enabled" class="btn" :disabled="allLocked" @click="fill"><Icon name="swap" />Подобрать заново</button>
      <button v-else class="btn" disabled :title="allLocked ? 'Все кадры закреплены' : 'Автоподбор пока не подключён'">
        <Icon name="swap" />Подобрать заново
      </button>
      <button class="btn primary" :disabled="conflicts" @click="finish(true)">Применить к серии</button>
    </div>
    <div class="ps-frames">
      <article
        v-for="(scene, i) in scenes"
        :key="scene.id"
        class="ps-frame card"
        :class="{ current: scene.id === active.id }"
        :data-id="scene.id"
        @click="s.active = scene.id"
      >
        <header class="ps-row">
          <button @click="s.active = scene.id">Кадр {{ i + 1 }}</button><span class="ps-flex" />
          <button v-if="app.status?.features?.research && !scene.locked" class="ps-ico" title="Случайная ручная замена из фильтра" @click="shuffle(scene)">⚄</button>
          <button v-if="scene.choice" class="ps-ico" title="Убрать позу" @click="assign(draft, scene.id)">
            <Icon name="close" />
          </button>
          <button
            class="ps-ico"
            :disabled="!scene.choice"
            :aria-pressed="scene.locked"
            :title="scene.locked ? 'Открепить' : 'Закрепить'"
            @click="toggleLock(draft, scene.id)"
          >
            <Icon :name="scene.locked ? 'lock' : 'unlock'" />
          </button>
        </header>
        <button class="ps-frame-img" :aria-label="'Открыть кадр ' + (i + 1)" @click="visit(scene)">
          <span
            v-if="info(scene) && scene.choice"
            class="ps-canvas"
            :style="{
              '--ratio': profiles[scene.choice.profile].control[0] / profiles[scene.choice.profile].control[1],
            }"
          >
            <Print :view="info(scene)!.v" :choice="scene.choice" kind="card" />
          </span>
          <span class="ps-placeholder" v-else>
            <Icon name="swap" />{{ scene.choice ? "Ревизия изменилась · заменить" : "Выбрать позу" }}
          </span>
        </button>
        <small v-if="scene.choice && scene.choice.profile !== target">Другой профиль · замените позу</small>

        <footer class="ps-row">
          <button class="ps-ico" :disabled="!i" title="Сдвинуть влево" @click="move(i, -1)">
            <Icon name="left" />
          </button>
          <button class="ps-ico" :disabled="i === scenes.length - 1" title="Сдвинуть вправо" @click="move(i, 1)">
            <Icon name="right" />
          </button>
          <span class="ps-flex">{{ info(scene) ? title(info(scene)!.p) : "Без позы" }}<small v-if="pack.archived?.some(p => p.id === scene.choice?.pose)"> · архив</small></span>
          <button
            class="ps-ico"
            title="Заменить"
            @click="
              s.active = scene.id;
              openGallery();
            "
          >
            <Icon name="swap" />
          </button>
        </footer>
      </article>
    </div>
    <div class="ps-replacements card">
      <small v-if="enabled && notice" class="ps-model">{{notice}}</small>
      <small v-else-if="modelNote" class="ps-model"
        >Только примерка · модель без поддержки 3D в кадрах {{ modelNote }}</small
      >
      <div class="ps-row">
        <h3>Замена для кадра {{ scenes.indexOf(active) + 1 }}</h3>
        <button
          v-for="(label, id) in { all: 'Все', chair: 'Сидя', wall: 'С опорой', favorite: 'Избранное' }"
          :key="id"
          class="btn"
          :aria-pressed="s.quick === id"
          @click="s.quick = id"
        >
          {{ label }}
        </button>
        <span class="ps-flex" /><small>{{ allLocked ? "Все кадры закреплены" : enabled ? (active.reason || "Auto · "+available+" доступно") : "Автоподбор недоступен" }}</small>
        <button class="btn" :disabled="!info(active)" @click="compose">Композиция</button>
        <button class="btn" @click="openGallery">Все позы</button>
      </div>
      <div class="ps-row ps-strip">
        <button class="btn" aria-label="Назад" @click="strip?.scrollBy({ left: -500, behavior: 'smooth' })">
          <Icon name="left" />
        </button>
        <div ref="strip">
          <button
            v-for="p in options"
            :key="p.id"
            :title="title(p)"
            :aria-label="title(p)"
            class="ps-tile"
            :aria-pressed="active.choice?.pose === p.id"
            @click="applyPose(p)"
          >
            <Print :view="p.views.find((v) => v.formats.includes(target))!" kind="card" />
          </button>
          <span v-if="!options.length">Нет подходящих поз</span>
        </div>
        <button class="btn" aria-label="Вперёд" @click="strip?.scrollBy({ left: 500, behavior: 'smooth' })">
          <Icon name="right" />
        </button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.ps-series .ps-heading select {
  background: transparent;
  border: none;
  border-left: 1px solid var(--line-2);
  border-radius: 0;
}
.ps-series .ps-heading option {
  background: var(--panel);
}
.ps-series .ps-heading {
  gap: 0.65em;
}
.ps-frame small {
  position: absolute;
  top: 3.3em;
  background: #111426aa;
  font-size: 0.7em;
  border-radius: 20px;
  align-self: flex-end;
  margin-right: 8px;
  pointer-events: none;
}
@media (max-width: 1250px) {
  .ps-series .ps-heading small {
    display: none;
  }
  .ps-series h1 {
    font-size: 23px;
  }
}
.ps-series {
  grid-template-rows: auto minmax(0, 1fr) 32%;
}
.ps-frames {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  grid-auto-rows: 100%;
  overflow: auto;
  gap: var(--gap);
  padding: 2px;
  scroll-snap-type: y proximity;
}
.ps-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  scroll-snap-align: start;
}
.ps-frame header {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  padding: 0.55em 0.75em;
  background: linear-gradient(#0b0c1166, transparent);
  text-shadow: 0 1px 5px #000;
}
.ps-frame button {
  border: 0;
  background: none;
  color: inherit;
  padding: 0.25em;
}
.ps-frame button:disabled {
  opacity: 0.44;
}
.ps-frame button[aria-pressed="true"] {
  color: #c7a6ff;
}
.ps-pending {
  font-size: .79em;
  color: var(--accent-2);
}
.ps-placeholder {
  padding: 1em;
  border-radius: var(--radius-sm);
  border: 1px dashed #737489;
  display: flex;
  align-items: center;
  gap: .6em;
  color: #e2def3;
}
.ps-frame header button[aria-pressed="true"] {
  color: #e2ccff;
  background: #382850;
  border: 1px solid #9377ba;
}
.ps-frame footer button { background: var(--panel-2); border: 1px solid var(--line-2); }
.ps-frame button:enabled:hover { background: var(--accent-soft); }
.ps-frame .ps-frame-img {
  flex: 1;
  display: grid;
  place-items: center;
  container-type: size;
  background: radial-gradient(#393a43, #20212a);
  padding: 0;
}
.ps-canvas {
  display: block;
  width: min(100cqw, 100cqh * var(--ratio));
  aspect-ratio: var(--ratio);
}
.ps-frame footer {
  padding: 0.44em 0.7em;
  gap: 0.24em;
}
.ps-frame footer span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ps-frame small {
  padding: 0.2em 1em;
  color: var(--accent-2);
}
.ps-model {
  grid-row: 3;
  grid-column: 1;
  justify-self: end;
  font-size: 0.73em;
}
.ps-replacements {
  padding: var(--pad);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: var(--gap);
}
.ps-replacements .btn {
  font-size: 0.87em;
  min-height: 2em;
  padding: 0.35em 0.8em;
}
.ps-strip > div {
  flex: 1;
  display: flex;
  overflow: auto;
  gap: 0.65em;
  height: 100%;
}
.ps-strip .ps-tile {
  flex: none;
  width: max(115px, calc((100% - 5.2em) / 9));
}
@media (max-width: 1300px) {
  .ps-series .ps-heading,
  .ps-replacements > .ps-row {
    gap: 7px;
  }
  .ps-series .btn {
    padding-inline: 9px;
  }
  .ps-replacements .ps-row small {
    display: none;
  }
  .ps-frame footer {
    font-size: 13px;
  }
}
</style>
