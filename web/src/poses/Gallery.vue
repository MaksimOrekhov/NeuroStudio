<script setup lang="ts">
import Examples from "./Examples.vue";
import {trials} from "./research";
import {app as hostApp} from "../store";
import { computed, ref, onMounted, onBeforeUnmount, watch, nextTick } from "vue";
import {
  pack,
  enabled,
  saved,
  studio as s,
  scenes,
  active,
  selected,
  select,
  favorite,
  compose,
  replace,
  target,
  modelConflict,
  back,
  broken,
  url,
  compatible,
} from "./state";
import { supports, choose, resolve, matches, title, category, profiles, type Pose } from "./core";
import { eligible } from "./control";
import Icon from "./Icon.vue";
import Print from "./Print.vue";
import Angles from "./Angles.vue";
// Hover previews are independent of both the selection and assigned scenes.
const preview = ref({ pose: "", index: 0 });
function indexFor(p: Pose) {
  if (preview.value.pose === p.id) return preview.value.index;
  const preferred = s.angle || (s.selection?.pose === p.id ? s.selection.view : p.recommended);
  const match=p.views.findIndex(v=>v.id===preferred && reviewMatch(v));
  return match>=0 ? match : Math.max(0,p.views.findIndex(reviewMatch));
}
function step(p: Pose, by: number) {
  preview.value = { pose: p.id, index: (indexFor(p) + by + p.views.length) % p.views.length };
}
function leave(p: Pose) {
  if (preview.value.pose === p.id) preview.value.pose = "";
}
const autoEligible = computed(() => {
  const profile=s.selection?.profile;
  return enabled.value && (profile==="portrait" || profile==="landscape") &&
    selected.value?.p.art==="accepted" && eligible(selected.value.v,{
      profile,mode:"auto",method:saved.method??"recommended",rows:[]
    });
});
const technical = ref("full"),
  grid = ref<HTMLElement>(),
  panel = ref(false);
function warning(value: string) {
  const key = value.split(" ")[0];
  if (value.includes("possibly hidden"))
    return (
      (key === "head"
        ? "Голова"
        : key.startsWith("foot")
          ? "Стопа"
          : key.startsWith("finger")
            ? "Пальцы"
            : "Кисть") +
      " " +
      (key.endsWith(".R") ? "справа" : "слева") +
      " · возможно перекрытие"
    );
  if (value.startsWith("balance")) return "Требуется опора";
  if (value.startsWith("check palm")) return "Проверить контакт ладони";
  if (value.startsWith("spine")) return "Сильный поворот корпуса";
  return value;
}
const count = (group: string) => pack.value.poses.filter((p) => matches(p, "", group, saved.stars)).length;
const order = [
  "standing-raised",
  "seated-cross",
  "kneeling-turn",
  "wall-rest",
  "elegant-walk",
  "floor-recline",
  "weight-shift",
  "graceful-gesture",
  "side-recline",
  "prone-rest",
  "side-seat",
  "dreaming",
];
const reviewFilter = ref("");
function reviewMatch(v: Pose["views"][number]) {
  switch (reviewFilter.value) {
    case "trial": return v.geometry==="Ready"&&trials.some(([, , ,method,sha])=>v.files[method]===sha);
    case "ready": return v.geometry === "Ready";
    case "review": return v.geometry === "Review";
    case "approved": return v.art === "accepted";
    case "experimental": return v.art === "experimental";
    case "tested": return v.anima;
    default: return true;
  }
}
const results = computed(() =>
  pack.value.poses
    .filter(
      (p) =>
        matches(p, s.query, s.group, saved.stars) &&
        (!s.crop || p.crops.includes(s.crop)) &&
        p.views.some(
          (v) =>
            (!s.profile || v.formats.includes(s.profile)) &&
            reviewMatch(v) && (!s.angle || v.id === s.angle) &&
            (!s.compatible || compatible(v)),
        ),
    )
    .sort((a, b) =>
      s.sort === "name"
        ? title(a).localeCompare(title(b), "ru")
        : s.sort === "favorite"
          ? Number(saved.stars.includes(b.id)) - Number(saved.stars.includes(a.id))
          : order.indexOf(a.id) - order.indexOf(b.id),
    ),
);
function reset() {
  reviewFilter.value = "";
  Object.assign(s, { query: "", group: "all", angle: "", profile: "", compatible: false, crop: "" });
}
function pick(p: Pose) {
  select(p);
  const match = [...p.views].sort((a,b)=>Number(b.id===p.recommended)-Number(a.id===p.recommended)).find(
    (v) =>
      (!s.angle || s.angle === v.id) &&
      (!s.profile || v.formats.includes(s.profile)) &&
      (!s.compatible || compatible(v)) && (!s.work || compatible(v)),
  );
  if (match) {
    const requested = s.work ? target.value : s.profile as keyof typeof profiles;
    const profile = requested && match.formats.includes(requested) ? requested : match.default;
    s.selection = choose(pack.value, p, profile, match, s.work ? active.value.choice : undefined);
  }
  technical.value = "full";
  panel.value = true;
}
const candidates = computed(() => results.value.flatMap(p => p.views.flatMap(v => {
  const profile = s.work ? target.value : (s.profile as keyof typeof profiles || target.value);
  if ((s.profile && s.profile !== profile) || (s.angle && v.id !== s.angle) ||
      !reviewMatch(v) || !supports(v, profile) || broken.has(url(v, "full"))) return [];
  return [{ p, v, profile }];
})));
function random() {
  const pair = candidates.value[Math.floor(Math.random() * candidates.value.length)];
  if (!pair) return;
  const previous = s.selection ?? active.value.choice;
  s.selection = choose(pack.value, pair.p, pair.profile, pair.v, previous);
  technical.value = "full";
  panel.value = true;
}
const incompatible = computed(() => s.work && s.selection?.profile !== target.value);
onMounted(() => {
  if (grid.value) grid.value.scrollTop = s.grid;
});
onBeforeUnmount(() => {
  if (grid.value) s.grid = grid.value.scrollTop;
});
watch(
  () => [reviewFilter.value,s.query, s.group, s.angle, s.profile, s.sort, s.crop, s.compatible],
  () => {
    if (grid.value) grid.value.scrollTop = 0;
  },
);
watch(
  () => s.gallery,
  () => {
    technical.value = "full";
  },
);
</script>
<template>
  <section class="ps-gallery">
    <div class="ps-heading ps-row">
      <h1>Pose Studio</h1>
      <span>{{ pack.poses.length }} поз</span>
    </div>
    <div class="ps-searchbar ps-row">
      <label class="ps-search"
        ><Icon name="search" /><input
          v-model="s.query"
          placeholder="Поиск поз"
          type="search"
          aria-label="Поиск поз"
      /></label>
      <select v-model="s.sort" aria-label="Сортировка">
        <option value="default">Подборка</option>
        <option value="name">По названию</option>
        <option value="favorite">Сначала избранное</option>
      </select>
      <button v-if="s.work" class="btn" @click="back">Отмена</button>
    </div>
    <aside class="card ps-nav">
      <h3>Категории</h3>
      <button
        v-for="(label, key) in category"
        :key="key"
        class="ps-row"
        :aria-pressed="s.group === key"
        @click="s.group = key"
      >
        <Icon :name="key" />{{ label }}<span class="ps-flex" />{{ count(key) }}
      </button>
      <details>
        <summary>Фильтры</summary>
        <label
          >Ракурс<select v-model="s.angle">
            <option value="">Любой</option>
            <option value="main">Основной</option>
            <option value="alt-a">Второй</option>
            <option value="alt-b">Третий</option>
          </select></label
        >
        <label
          >Формат<select v-model="s.profile">
            <option value="">Все</option>
            <option v-for="(p, k) in profiles" :key="k" :value="k">{{ p.name }}</option>
          </select></label
        >
        <label
          >Крупность<select v-model="s.crop">
            <option value="">Любая</option>
            <option value="full-body">В полный рост</option>
            <option value="portrait">Портрет</option>
          </select></label
        >
        <label v-if="pack.version>=5">Проверка<select v-model="reviewFilter">
          <option value="">Все ракурсы</option>
          <option v-if="hostApp.status?.features?.research && pack.version===6" value="trial">Кандидат Auto 3D</option>
          <option value="ready">Геометрия проверена</option>
          <option value="review">Проверить геометрию</option>
          <option value="tested">Проверены в Anima</option>
          <option value="approved">Приняты владельцем</option>
          <option value="experimental">На ревью</option>
        </select></label>
        <label><input type="checkbox" v-model="s.compatible" /> Подходит для {{ profiles[target].name }}</label>
        <button class="btn" @click="reset">Сбросить</button>
      </details>
      <button class="btn" @click="random" :disabled="!candidates.length">
        <Icon name="swap" />Случайная
      </button>
      <small v-if="!candidates.length">Нет совместимых ракурсов. Измените фильтры или формат.</small>
    </aside>
    <div class="ps-grid" ref="grid">
      <article v-for="p in results" :key="p.id" @mouseleave="leave(p)"
        @focusout="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && leave(p)"
        @keydown.left.prevent="step(p, -1)" @keydown.right.prevent="step(p, 1)" :class="['ps-card', { wide: p.category === 'lying' }]">
        <button class="ps-tile" :aria-pressed="s.selection?.pose === p.id" :title="title(p)" @click="pick(p)">
          <Print :view="p.views[indexFor(p)]" kind="card" />
          <span class="ps-row ps-caption"
            ><span>{{ title(p) }}</span
            ><small :title="p.views[indexFor(p)].geometry === 'Review' ? 'Требует проверки' : 'Геометрия проверена'"
              >{{ p.views[indexFor(p)].geometry === "Review" ? "· " : "" }}{{ p.views.length }}</small
            ></span
          >
        </button>
        <template v-if="p.views.length > 1">
          <button v-for="direction in [-1, 1]" :key="direction" class="ps-ico ps-peek"
            :class="{ next: direction > 0 }"
            :aria-label="(direction > 0 ? 'Следующий ракурс · ' : 'Предыдущий ракурс · ') + title(p)"
            @click="step(p, direction)">
            <Icon :name="direction > 0 ? 'right' : 'left'" />
          </button>
          <span class="ps-dots"><i v-for="(v, i) in p.views" :key="v.id" :class="{ on: i === indexFor(p) }" /></span>
        </template>
        <button
          class="ps-ico ps-heart"
          :aria-pressed="saved.stars.includes(p.id)"
          :aria-label="'Избранное · ' + title(p)"
          @click="favorite(p.id)"
        >
          <Icon name="favorite" />
        </button>
      </article>
      <div v-if="!results.length" class="ps-empty">
        Нет подходящих поз <button class="btn" @click="reset">Показать все</button>
      </div>
    </div>
    <aside v-if="selected && s.selection" class="card ps-panel" :class="{ revealed: panel }">
      <div class="ps-large">
        <Print
          :view="selected.v"
          :kind="technical"
          :choice="s.selection"
          :style="{
            '--ratio': profiles[s.selection.profile].control[0] / profiles[s.selection.profile].control[1],
          }"
          :alt="title(selected.p)"
        />
        <button
          class="ps-ico ps-heart"
          :aria-pressed="saved.stars.includes(selected.p.id)"
          aria-label="В избранное"
          @click="favorite(selected.p.id)"
        >
          <Icon name="favorite" />
        </button>
        <button class="ps-ico ps-dismiss" aria-label="Скрыть панель" @click="panel = false">
          <Icon name="close" />
        </button>
      </div>
      <h2>{{ title(selected.p) }}</h2>
      <small v-if="s.work && !incompatible && !modelConflict(scenes.indexOf(active))">Подходит для кадра {{ scenes.indexOf(active) + 1 }} · {{ profiles[target].name }}</small>
      <Angles :pose="selected.p" :choice="s.selection" />
      <Examples v-if="(hostApp.status?.features?.reuse || hostApp.status?.features?.statistics) && enabled" :choice="s.selection" />
      <details @toggle="!($event.target as HTMLDetailsElement).open && (technical = 'full')">
        <summary>Подробнее</summary>
        <p>
          Геометрия {{ selected.v.geometry }} ·
          {{ selected.p.art === "accepted" && selected.v.art === "accepted" ? "Принято" : "На ревью" }} · Anima
          {{ selected.v.anima ? "есть опыт" : "без проверки" }} · {{ autoEligible ? "Ракурс допущен к Auto" : "Auto недоступен" }}
        </p>
        <p v-if="hostApp.status?.features?.research && pack.version===6 && trials.some(t=>selected?.v.files[t[3]]===t[4])">Кандидат исследовательского Auto. Требуется художественное ревью.</p>
        <p v-if="selected.v.projection.warnings.length">
          {{ selected.v.projection.warnings.map(warning).join(" · ") }}
        </p>
        <select aria-label="Карта" v-model="technical">
          <option value="full">Манекен</option>
          <option value="rgb">RGB</option>
          <option value="outline">Outline</option>
        </select>
      </details>
      <div class="ps-row">
        <select
          v-if="!s.work"
          v-model="s.active"
          aria-label="Кадр черновика"
          @change="
            nextTick(() => {
              const c = active.choice;
              if (c && resolve(pack, c)) s.selection = { ...c };
            })
          "
        >
          <option v-for="(scene, i) in scenes" :value="scene.id" :key="scene.id">
            Кадр {{ i + 1 }}{{ scene.choice ? " •" : "" }}
          </option>
        </select>
        <span v-else>Кадр {{ scenes.indexOf(active) + 1 }}</span>
        <button class="btn ps-flex" @click="compose"><Icon name="adjust" />Композиция</button>
      </div>
      <small v-if="broken.has(url(selected.v, 'full'))">Нет превью. Выберите другой ракурс.</small>
      <small v-else-if="incompatible">В серии выбран {{ profiles[target].name }}. Нужен совместимый ракурс.</small>
      <small v-else-if="modelConflict(scenes.indexOf(active))">Для модели кадра доступна только примерка</small>
      <button
        class="btn primary"
        :disabled="!!incompatible || s.conflict || broken.has(url(selected.v, 'full'))"
        @click="replace(s.selection!)"
      >
        Выбрать позу
      </button>
    </aside>
  </section>
</template>
