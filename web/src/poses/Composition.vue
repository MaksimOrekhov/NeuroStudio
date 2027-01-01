<script setup lang="ts">
import {app,quality,form} from "../store";
import { computed, ref } from "vue";
import { enabled, studio as s, editing, apply, back, target, pack, broken, url } from "./state";
import { profiles, matches, preferred, setView, crop, choose, title, warnings, supports, viewTitle, type Profile, type Pose } from "./core";
import { fitWallpaper, measureWallpaper, type Screen } from "./wallpaper";
import ScreenGuides from "./ScreenGuides.vue";
import MapMeasurements from "./MapMeasurements.vue";
import Icon from "./Icon.vue";
import Print from "./Print.vue";
import Angles from "./Angles.vue";
const c = computed(() => s.edit!);
const view = computed(() => editing.value!.v);
const query = ref(""),
  zoom = ref(100),
  home = ref(false),
  clock = ref(true),
  screenRatio = ref<16 | 19.5 | 20>(16),
  guides = ref(true),
  kind = ref("full"),
  notice = ref("");
const profile = computed(() => profiles[c.value.profile]);
const poses = computed(() =>
  pack.value.poses.filter(
    (p) => matches(p, query.value, "all", []) && p.views.some((v) => v.formats.includes(c.value.profile)),
  ),
);
const mobile = computed(() => c.value.profile === "mobile");
const wallpaper = computed(() => app.status?.features?.wallpapers && (mobile.value || c.value.profile === "desktop"));
const iconsSide=ref<"left"|"right"|"auto">("auto");
const clockStyle = ref<"center" | "large" | "left">("center");
const ink=ref<"white"|"dark">("white");
const widgets = ref(false), dock = ref(false), bottom = ref(8), side = ref(4);
const pins = ref({ x: false, y: false, zoom: false });
const showMeasurements = ref(false);
const screen = computed<Screen>(() => ({
  ratio: screenRatio.value, clock: clock.value ? clockStyle.value : "none", ink:ink.value,
  widgets: widgets.value, dock: dock.value, bottom: bottom.value / 100, side: side.value / 100,
  extraBottom: wallpaper.value && view.value.default === "portrait" ? .05 : 0,
  icons: iconsSide.value, pinned: pins.value,
}));
function fit(placement: Screen["placement"] = "auto") {
  s.edit = fitWallpaper(view.value, c.value, { ...screen.value, placement });
  notice.value = "";
}
const topHint=computed(()=>{
 const marks=view.value.projection.landmarks;
 const head=marks.head[1];
 const raised=Object.entries(marks).some(([key,p])=>key.startsWith("wrist")&&p[1]<=head);
 const highHair=/корон|шляп|высок[а-яё]* прич|головной убор|\bcrown\b|\bhat\b/i.test(form.theme);
 const large = screen.value.clock === "large";
 if (c.value.zoom >= 2 || highHair || (large && widgets.value)) return .35;
 if (c.value.zoom > 1.2 || raised || large || (clock.value && widgets.value)) return .30;
 return .25;
});
const alert = computed(() => wallpaper.value
  ? measureWallpaper(view.value, c.value, screen.value).warnings.join(" · ")
  : warnings(view.value, c.value, mobile.value && screenRatio.value, clock.value));
const alternate = computed(() => wallpaper.value && alert.value && editing.value?.p.views.find(v =>
  v.id !== view.value.id && v.geometry === "Ready" && supports(v, c.value.profile, c.value.mirror)
  && !measureWallpaper(v, c.value, screen.value).warnings.length));
const mismatch = computed(() => !!s.work && c.value.profile !== target.value);
function change(id: Profile) {
  if (!view.value.formats.includes(id)) {
    notice.value = "Этот ракурс не подходит для выбранного формата";
    return;
  }
  notice.value = "";
  setView(c.value, view.value, id);
}
function pick(p: Pose) {
  const v = preferred(p, c.value.profile, c.value.mirror);
  const prev = c.value;
  if (!v) {
    notice.value = "Для этой позы сначала отключите отражение";
    return;
  }
  notice.value = "";
  s.edit = { ...prev, pose: p.id, revision: p.revision, view: v.id };
}
function center(x = 0) {
  c.value.x = x;
  c.value.y = 0;
}
function reset() {
  const p = editing.value!.p;
  const initial = choose(pack.value, p, c.value.profile);
  s.edit = initial;
  notice.value = "";
}
let drag: { x: number; y: number; dx: number; dy: number; id: number } | null = null;
function start(e: PointerEvent) {
  if (e.button !== 0) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, dx: c.value.x, dy: c.value.y, id: e.pointerId };
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const clamp = (n: number, limit = 1) => Math.max(-limit, Math.min(limit, n));
  c.value.x = clamp(drag.dx + (e.clientX - drag.x) / box.width, .8);
  c.value.y = clamp(drag.dy + (e.clientY - drag.y) / box.height);
}
</script>
<template>
  <section v-if="editing" class="ps-composition">
    <div class="ps-heading ps-row">
      <h1>Pose Studio</h1>
      <span class="ps-flex" />
      <div class="segments">
        <button
          v-for="(item, id) in profiles"
          :key="id"
          :aria-pressed="c.profile === id"
          :disabled="!view.formats.includes(id)"
          :title="view.formats.includes(id) ? item.name : 'Не подходит для этого ракурса'"
          @click="change(id)"
        >
          {{ item.name }}
        </button>
      </div>
      <button class="btn ghost" @click="back">Отмена</button>
    </div>
    <aside class="card ps-browser">
      <h3>Позы</h3>
      <label class="ps-search"
        ><Icon name="search" /><input
          type="search"
          v-model="query"
          placeholder="Поиск поз…"
          aria-label="Поиск в композиции"
      /></label>
      <div class="ps-mini">
        <button
          v-for="p in poses"
          :key="p.id"
          class="ps-tile"
          :aria-label="title(p)"
          :title="title(p)"
          :aria-pressed="c.pose === p.id"
          @click="pick(p)"
        >
          <Print :view="p.views.find((v) => v.formats.includes(c.profile))!" kind="card" />
        </button>
        <p v-if="!poses.length">Нет поз</p>
      </div>
    </aside>
    <div class="ps-stage card">
      <div class="ps-viewport">
        <div
          class="ps-paper"
          :style="{ '--ratio': profile.output[0] / profile.output[1], transform: 'scale(' + zoom / 100 + ')' }"
          :class="{ technical: kind !== 'full' }"
          @pointerdown="start"
          @pointermove="move"
          @lostpointercapture="drag = null"
        >
          <Print :view="view" :choice="c" :kind="kind" />
          <ScreenGuides v-if="mobile || c.profile === 'desktop'" :choice="c" :screen="screen" :guides="guides" :home="home" />
        </div>
      </div>
      <div class="ps-row">
        <span>{{ (enabled && !quality.premium && (c.profile==="portrait" || c.profile==="landscape") ? profile.control : profile.output).join(" × ") }}</span><span class="ps-flex" /><button
          class="btn"
          aria-label="Уменьшить просмотр"
          @click="zoom = Math.max(50, zoom - 10)"
        >
          −</button
        ><button class="btn" title="Сброс просмотра" @click="zoom = 100">{{ zoom }} %</button
        ><button class="btn" aria-label="Увеличить просмотр" @click="zoom = Math.min(180, zoom + 10)">+</button>
      </div>
    </div>
    <aside class="card ps-tools">
      <h3>Композиция</h3>
      <div class="ps-scroll">
        <Angles :pose="editing.p" :choice="c" />
        <label
          >Масштаб
          <div class="ps-row">
            <input
              class="ps-flex"
              aria-label="Масштаб манекена"
              type="range"
              min=".4"
              max="3"
              step=".01"
              v-model.number="c.zoom"
            />{{ Math.round(c.zoom * 100) }} %
          </div></label
        >
        <div class="ps-row">
          <button
            class="btn ps-flex"
            :disabled="!view.mirror"
            :aria-pressed="c.mirror"
            @click="c.mirror = !c.mirror"
          >
            <Icon name="mirror" />Отразить</button
          ><button class="btn ps-flex" @click="center()"><Icon name="center" />По центру</button>
        </div>
        <div v-if="editing.p.crops.includes('waist') && (mobile || c.profile === 'portrait')" class="segments presets">
          <button @click="crop(view, c, 1)">В рост</button>
          <button @click="crop(view, c, 2.26)">По пояс</button>
          <button @click="crop(view, c, 3)">Портрет</button>
          <button v-if="mobile" title="Рекомендуемая композиция Mobile" @click="c.top = .25; crop(view, c, 1.52)">Mobile · 25%</button>
        </div>
        <template v-if="c.profile==='desktop' && app.status?.features?.wallpapers">
          <div class="segments presets" aria-label="Расположение на рабочем столе">
            <button v-for="(place,i) in ['left','center','right'] as const" :key="place" :disabled="pins.x"
              @click="fit(place)">{{['Слева','Центр','Справа'][i]}}</button>
          </div>
          <label v-if="guides">Значки <select v-model="iconsSide"><option value="auto">Авто</option><option value="left">Слева</option><option value="right">Справа</option></select></label>
          <small v-if="c.pose==='doorway' && Math.abs(c.x)>.1">Для «У порога» попробуйте центр. При боковом смещении в двух пробах появилась вторая фигура.</small>
          <small v-else-if="Math.abs(c.x)>.15">Проверьте свободную сторону и нижний край. При боковой композиции в нативном QHD возможны лишние конечности.</small>
        </template>
        <template v-if="mobile">
          <div class="segments" v-if="app.status?.features?.wallpapers">
            <button v-for="preset in ['Clean','Lock','Home']" :key="preset" :aria-pressed="preset===(home?'Home':clock?'Lock':'Clean')" @click="home=preset==='Home';clock=preset==='Lock';guides=false">{{preset}}</button>
          </div>
          <small v-if="c.zoom>1.8 && clock">Для портрета проверьте волосы и глаза под часами. Примерьте отступ 30%.</small>
          <label class="ps-row"
            >Зона часов<span class="ps-flex" /><input type="checkbox" class="switch" v-model="clock" @change="home=false"
          /></label>
          <div v-if="wallpaper && clock" class="ps-row">
            <select aria-label="Вариант часов" v-model="clockStyle">
              <option value="center">iOS · центр</option>
              <option value="left">Android · слева</option>
              <option value="large">Крупные</option>
            </select>
            <label><input type="checkbox" v-model="widgets" /> Виджеты</label>
          </div>
          <label v-if="wallpaper && clock">Цвет часов <select v-model="ink"><option value="white">Белый</option><option value="dark">Тёмный</option></select></label>
          <div class="segments">
            <button v-for="ratio in [16,19.5,20] as const" :key="ratio" :aria-pressed="screenRatio===ratio" @click="screenRatio=ratio">9:{{ratio}}</button>
          </div>
          <div class="segments presets" aria-label="Свободное пространство сверху">
            <button v-for="(label, i) in ['Компактный', 'Стандартный', 'Свободный', 'Увеличенный']"
              :key="label" :title="label" :aria-pressed="c.top === (20 + 5 * i) / 100"
              @click="c.top = (20 + 5 * i) / 100">{{ 20 + i * 5 }}%</button>
          </div>
          <button v-if="wallpaper" class="btn" @click="c.top=topHint">Рекомендуемый верх · {{Math.round(topHint*100)}}%</button>
          <small v-if="clock">Сверьте волосы и глаза с часами на готовом кадре. Модель может изменить отступ.</small>
          <label class="ps-row"
            >Верх<input
              type="range"
              aria-label="Свободный верх"
              class="ps-flex"
              v-model.number="c.top"
              min="0"
              max=".5"
              step=".01"
            />{{ Math.round(c.top * 100) }}%</label
          >
        </template>
        <div v-if="c.profile === 'desktop' && !app.status?.features?.wallpapers" class="segments">
          <button v-for="(label, i) in ['Слева', 'Центр', 'Справа']" :key="label"
            :aria-pressed="c.x === (i - 1) * .23" @click="center((i - 1) * .23)">{{ label }}</button>
        </div>
        <button v-if="wallpaper" class="btn" :disabled="pins.x && pins.y && pins.zoom" @click="fit()">Авто · вписать целиком</button>
        <p role="status" v-if="notice || alert || mismatch">
          {{ notice || alert }} {{ mismatch ? "Для серии верните " + profiles[target].name : "" }}
          <template v-if="alternate">Попробуйте ракурс «{{ viewTitle(alternate) }}».</template>
        </p>
        <details @toggle="showMeasurements = ($event.target as HTMLDetailsElement).open">
          <summary>Смещение и направляющие</summary>
          <label v-for="axis in ['x', 'y'] as const" :key="axis"
            >{{ axis.toUpperCase() }}
            <input type="range" v-model.number="c[axis]" :min="axis === 'x' ? -.8 : -1" :max="axis === 'x' ? .8 : 1" step=".01" />{{
              Math.round(c[axis] * 100)
            }}
            %</label
          >
          <label><input type="checkbox" v-model="guides" /> Направляющие</label>
          <template v-if="wallpaper">
            <div class="settings">
              <template v-if="!mobile">
                <label><input type="checkbox" v-model="dock" /> Dock вместо панели</label>
                <label>Снизу <input type="range" min="5" max="8" v-model.number="bottom" /> {{ bottom }}%</label>
                <label>Сбоку <input type="range" min="3" max="5" v-model.number="side" /> {{ side }}%</label>
              </template>
              <small>При подгонке оставить без изменений</small>
              <div class="ps-row">
                <label v-for="axis in ['x','y','zoom'] as const" :key="axis">
                  <input type="checkbox" v-model="pins[axis]" /> {{ axis === 'zoom' ? 'Масштаб' : axis.toUpperCase() }}
                </label>
              </div>
              <MapMeasurements v-if="showMeasurements" :choice="c" :view="view" :screen="screen" :rgb="url(view,'rgb')" />
            </div>
          </template>
          <select aria-label="Слой" v-model="kind">
            <option value="full">Манекен</option>
            <option value="rgb">RGB</option>
            <option value="outline">Outline</option>
          </select>
        </details>
        <small
          >Первый проход {{ (app.status?.features?.wallpapers && !(app.status.features.premium && quality.premium) && (mobile || c.profile==="desktop")?profile.output:profile.control).join(" × ") }} · карта {{ profiles[view.default].control.join(" × ") }} <template v-if="!enabled || (!app.status?.features?.wallpapers && (mobile || c.profile==='mobile' || c.profile==='desktop'))">· целевой размер {{ profile.output.join(" × ") }} · только примерка</template></small
        >
      </div>
      <div class="ps-row">
        <button class="btn" @click="reset" title="Сбросить композицию"><Icon name="reset" /></button
        ><button class="btn primary ps-flex" :disabled="mismatch || broken.has(url(view, 'full'))" @click="apply">
          Применить
        </button>
      </div>
    </aside>
  </section>
</template>
<style scoped>
.ps-composition {
  grid-template-columns: 22% 1fr 27%;
  grid-template-rows: auto minmax(0, 1fr);
}
.ps-heading {
  grid-column: 1/-1;
}
.ps-browser,
.ps-tools,
.ps-stage {
  padding: var(--pad);
  display: grid;
  grid-template-rows: auto auto 1fr;
  gap: var(--gap);
  overflow: hidden !important;
}
.ps-tools {
  grid-template-rows: auto 1fr auto;
}
.ps-scroll {
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.85em;
}
.ps-scroll > * {
  flex: none;
}
.ps-scroll input {
  min-width: 0;
}
.ps-scroll p {
  color: var(--warn);
  font-size: 0.87em;
}
.ps-stage {
  grid-template-rows: 1fr auto;
  padding: 0.45em;
  gap: 0.4em;
}
.ps-stage > .ps-row {
  font-size: 0.85em;
  color: var(--text-2);
  justify-self: center;
  width: min(100%, 520px);
}
.ps-stage button {
  min-height: 0;
  padding: 2px 10px;
}
h3 {
  border-bottom: 1px solid var(--line-2);
  padding-bottom: 0.65em;
}
.ps-mini {
  overflow: auto;
  display: grid;
  grid-template-columns: repeat(2, minmax(0,1fr));
  grid-auto-rows: max-content;
  gap: 0.6em;
  align-content: start;
}
.ps-mini button {
  width: 100%;
  min-height: 84px;
  aspect-ratio: 0.86;
}
.ps-viewport {
  container-type: size;
  display: grid;
  place-items: center;
  overflow: hidden;
}
.ps-paper {
  width: min(100cqw, 100cqh * var(--ratio));
  aspect-ratio: var(--ratio);
  overflow: hidden;
  position: relative;
  touch-action: none;
  cursor: grab;
  container-type: inline-size;
  border: 1px solid var(--line-2);
}
.ps-paper {
  background: radial-gradient(ellipse at 50% 45%, #41424d, #24252e 76%, #1c1d26);
}
.ps-paper.technical { background: black; }
.ps-paper:not(:active) :deep(.mapped img) {
  transition: left .14s ease, top .14s ease, width .14s ease, height .14s ease;
}
.ps-tools .presets button { padding: .48em .2em; }
@media (max-width: 1300px) {
  .ps-tools .presets button { font-size: .85em; }
}
.ps-paper:active {
  cursor: grabbing;
}
.ps-paper > * {
  pointer-events: none;
  user-select: none;
}
.settings { display: grid; gap: .6em; margin: .6em 0; }
.settings label { display: flex; align-items: center; gap: .4em; }
.segments {
  display: flex;
  border: 1px solid var(--line-2);
  background: var(--panel-2);
  border-radius: 8px;
  overflow: hidden;
}
.segments button {
  background: none;
  border: none;
  padding: 0.55em 1.1em;
  flex: 1;
  white-space: nowrap;
  border-radius: 7px;
}
.segments button[aria-pressed="true"] {
  background: var(--accent-2);
  color: var(--bg);
  font-weight: 600;
}
.segments button:disabled {
  opacity: 0.38;
}
.switch {
  appearance: none;
  background: var(--panel-3);
  border-radius: 40px;
  width: 2.6em;
  height: 1.45em;
  padding: 3px;
  cursor: pointer;
}
.switch:checked {
  background: var(--accent);
}
.switch:before {
  display: block;
  content: "";
  height: 100%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: white;
}
.switch:checked:before {
  margin-left: auto;
}
@media (max-width: 1300px) {
  .ps-composition {
    grid-template-columns: 22% 1fr 30%;
  }
  .ps-scroll {
    gap: 0.52em;
  }
  .ps-scroll .btn {
    padding-inline: 6px;
  }
  .ps-tools {
    padding: 10px;
  }
}
</style>
