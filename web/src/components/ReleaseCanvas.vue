<script setup lang="ts">
import { clockWarning } from "../../../src/clockZone";
import { computed, ref, watch } from "vue";
import { crop, effective, type Point, type WorkMeta } from "../../../src/releaseMetadata";
import { pan, unit, downloadSize } from "../../../src/releaseReview";
const props = defineProps<{ work: WorkMeta; src: string; ratios: number[]; title: string; disabled: boolean }>();
const emit = defineEmits<{ adjusting:[boolean]; save: [field: string, value: Point | null, operation?: "local" | "accept" | "restore"] }>();
const modes = ["Оригинал", "Смартфон", "Обложка", "Карточка"] as const;
const mode = ref<(typeof modes)[number]>("Смартфон");
const skin = ref("Lock"),
  ratio = ref(props.ratios[0]),
  compare = ref(false),
  guides = ref(true);
const axis = ref<"portrait" | "landscape">("portrait");
const phone = computed(() => mode.value === "Смартфон");
const wide = computed(() => mode.value === "Обложка");
const raw = computed(() => mode.value === "Оригинал");
const card = computed(() => mode.value === "Карточка");
const wideRatio = ref(16 / 9);
const size = computed(() => downloadSize(props.work.width, props.work.height, props.ratios));
const field = computed(() => props.work.fields[axis.value]);
const source = computed(() => effective(field.value) as Point);
const pending = ref<Point>();
watch(pending, value=>emit("adjusting",!!value),{flush:"sync"});
watch(()=>props.disabled,disabled=>{if(disabled)end(true);},{flush:"sync"});
const focus = computed(() => pending.value ?? source.value);
const history = ref<(Point | null)[]>([]);
let drag: { x: number; y: number; start: Point; id: number } | undefined;
watch([() => props.work.sha256, axis], () => {
  drag = undefined;
  pending.value = undefined;
  history.value = [];
});
function save(value: Point | null, remember = true, operation?: "local" | "accept" | "restore") {
  if (props.disabled) return;
  if (remember) history.value.push((field.value.manual as Point) ?? null);
  emit("save", axis.value, value, operation);
}
function choose(next: (typeof modes)[number]) {
  mode.value = next;
  if (next === "Обложка") axis.value = "landscape";
  if (next === "Смартфон") axis.value = "portrait";
}
const views = computed(() => {
  const { width, height } = size.value;
  return (phone.value && compare.value ? props.ratios : [ratio.value]).map((t) => {
    const aspect = raw.value ? width / height : card.value ? 0.69 : wide.value ? wideRatio.value : 9 / t;
    const rect = crop(width, height, aspect, card.value ? [0.5, 0.5] : focus.value, phone.value);
    const subject = props.work.subject ?? props.work.center;
    const v = (subject[1] * height - rect.y) / rect.height;
    const u = (subject[0] * width - rect.x) / rect.width;
    const warning = phone.value ? clockWarning(props.work.regions,width,height,rect,1.56) : "";
    const risk = !!props.work.regions?.length && !!warning;
    return {
      t,
      aspect,
      rect,
      risk, warning,
      edge: Math.min(u, 1 - u, v, 1 - v) < 0.1,
      style: {
        width: (100 * width) / rect.width + "%",
        height: (100 * height) / rect.height + "%",
        left: (-100 * rect.x) / rect.width + "%",
        top: (-100 * rect.y) / rect.height + "%",
      },
    };
  });
});
function move(e: PointerEvent, aspect: number) {
  if (props.disabled || !drag || drag.id !== e.pointerId) return;
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const s = size.value;
  pending.value = raw.value
    ? [unit((e.clientX - r.left) / r.width), unit((e.clientY - r.top) / r.height)]
    : pan(
        s.width,
        s.height,
        aspect,
        drag.start,
        [(e.clientX - drag.x) / r.width, (e.clientY - drag.y) / r.height],
        phone.value,
      );
}
function down(e: PointerEvent, aspect: number) {
  if (card.value || props.disabled || e.button !== 0 || drag) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, id: e.pointerId, start: source.value };
  move(e, aspect);
}
function end(cancel = false) {
  if (!cancel && pending.value && String(pending.value) !== String(source.value)) save(pending.value);
  pending.value = undefined;
  drag = undefined;
}
function arrows(e: KeyboardEvent) {
  if (card.value || !e.key.startsWith("Arrow") || props.disabled) return;
  e.preventDefault();
  const a = e.key === "ArrowLeft" || e.key === "ArrowRight" ? 0 : 1;
  const p: Point = [...focus.value];
  p[a] = unit(p[a] + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) * (e.shiftKey ? 0.05 : 0.01));
  pending.value = p;
}
</script>
<template>
  <section class="canvas">
    <nav>
      <button v-for="name in modes" :key="name" :aria-pressed="mode === name" @click="choose(name)">
        {{ name }}
      </button>
    </nav>
    <div class="tools" v-if="phone">
      <button v-for="s in ['Clean', 'Lock', 'Home']" :key="s" :aria-pressed="skin === s" @click="skin = s">
        {{ s }}
      </button>
      <select aria-label="Пропорции" v-model="ratio" :disabled="compare">
        <option v-for="t in ratios" :key="t" :value="t">9:{{ t }}</option>
      </select>
      <button :aria-pressed="compare" @click="compare = !compare">Сравнить</button>
      <button v-if="skin !== 'Clean'" :aria-pressed="guides" @click="guides = !guides">Зоны</button>
    </div>
    <div class="tools" v-if="wide">
      <button
        v-for="[v, label] in [
          [16 / 9, '16:9'],
          [348 / 238, 'Узкая'],
          [2.2, 'Широкая'],
        ] as const"
        :key="v"
        :aria-pressed="wideRatio === v"
        @click="wideRatio = v"
      >
        {{ label }}
      </button>
    </div>
    <div class="tools" v-if="raw">
      <button :aria-pressed="axis === 'portrait'" @click="axis = 'portrait'">Портрет</button>
      <button :aria-pressed="axis === 'landscape'" @click="axis = 'landscape'">Альбом</button>
    </div>
    <div class="stage">
      <div v-for="v in views" :key="v.t" class="slot">
        <div
          class="surface"
          :class="{ phone, card }"
          :style="{ aspectRatio: String(v.aspect), width: 'min(100cqw,' + 100 * v.aspect + 'cqh)' }"
          :aria-disabled="disabled" :tabindex="card || disabled ? -1 : 0"
          aria-label="Фокус. Перетащите изображение или используйте стрелки"
          @pointerdown="down($event, v.aspect)"
          @pointermove="move($event, v.aspect)"
          @pointerup="end()"
          @pointercancel="end(true)"
          @lostpointercapture="end(true)"
          @keydown="arrows"
          @keyup="end()"
          @blur="end()"
        >
          <img :src="src" :style="v.style" draggable="false" :alt="title" />
          <span v-if="raw" class="pin" :style="{ left: 100 * focus[0] + '%', top: 100 * focus[1] + '%' }" />
          <template v-if="phone && skin !== 'Clean'">
            <div class="system">
              <span>{{ skin === "Home" ? "9:41" : "" }}</span
              ><span>●●● ▰</span>
            </div>
            <template v-if="skin === 'Lock'">
              <small class="date">Понедельник, 9 июня</small>
              <div class="clock" :style="{ fontSize: 9.5 / v.aspect + 'cqw' }">9:41</div>
            </template>
            <div v-else class="apps"><i v-for="n in 16" :key="n" /></div>
            <div class="dock" :class="{ lock: skin === 'Lock' }">
              <i v-for="n in skin === 'Lock' ? 2 : 4" :key="n" />
            </div>
            <div class="bar" />
            <div v-if="guides" class="guide" :class="{ risk: v.risk && skin === 'Lock' }" />
          </template>
        </div>
        <small v-if="phone">9:{{ v.t }} · {{ v.rect.width }} × {{ v.rect.height }}</small>
        <small v-if="card">{{ title }}</small>
      </div>
    </div>
    <p v-if="wide">Проверьте глаза, волосы, головной убор и края композиции</p>
    <p v-else-if="raw">Укажите фокус на оригинале или передвиньте маркер стрелками</p>
    <p v-else-if="phone">
      {{
        views.some((v) => v.warning) && skin === "Lock"
          ? views.filter(v=>v.warning).map(v=>"9:"+v.t+" · "+v.warning).join(" / ")
          : "Перетащите изображение для настройки фокуса"
      }}{{ views.some((v) => v.rect.width < 1080) ? " · ширина менее 1080 px" : "" }}
    </p>
    <p v-if="!raw && !card && views.some((v) => v.edge)">Главный объект у края кадра</p>
    <div v-if="!card" class="tools">
      <button :disabled="!history.length || disabled" @click="!disabled && save(history.pop()!, false)">↶ Отменить</button>
      <button
        :disabled="!(field.vision ?? field.suggestion) || disabled"
        @click="save(null,true,field.vision?'accept':'restore')"
      >
        Фокус Vision
      </button>
      <button :disabled="disabled" @click="save(null,true,'local')">Локальный</button>
    </div>
  </section>
</template>
<style scoped>
.canvas {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  gap: 12px;
  padding: 16px;
  background: radial-gradient(ellipse at center, #252337, #0c0d13 76%);
}
nav,
.tools,
.apps,
.dock,
.system {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
button,
select {
  font: inherit;
  font-size: 13px;
  border: 0;
  border-radius: 9px;
  padding: 8px 11px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
select {
  background: var(--panel-2);
  width: auto;
}
button:hover,
button[aria-pressed="true"] {
  color: white;
  background: #ffffff14;
}
nav button[aria-pressed="true"] {
  background: #433774;
  color: white;
}
button:disabled {
  opacity: 0.42;
}
.stage {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 10px;
}
.slot {
  flex: 1;
  min-width: 0;
  display: grid;
  place-items: center;
  container-type: size;
  position: relative;
  margin: 0 0 24px;
}
.surface {
  position: relative;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
  user-select: none;
  border-radius: 10px;
  box-shadow: 0 12px 40px #0006;
  container-type: inline-size;
}
.surface[aria-disabled=true] { cursor:default; }
.surface:active {
  cursor: grabbing;
}
.surface:focus-visible {
  outline: 2px solid #bca6ff;
}
.surface > * {
  pointer-events: none;
  position: absolute;
}
.surface img {
  max-width: none;
  max-height: none;
}
.phone {
  border-radius: 4cqh;
}
.card {
  cursor: default;
}
.pin {
  width: 20px;
  height: 20px;
  transform: translate(-50%, -50%);
  background: #8169ff;
  border-radius: 50%;
  border: 3px solid white;
  box-shadow: 0 0 0 6px #806cff77;
}
.system,
.clock {
  color: white;
  text-shadow: 0 1px 6px #000a;
  width: 100%;
  text-align: center;
}
.system {
  top: 2%;
  justify-content: space-between;
  padding: 0 7%;
  font-size: 3.5cqw;
}
.clock {
  top: 11%;
  line-height: 1.1;
  font-weight: 550;
  letter-spacing: -0.055em;
}
.date {
  top: 8%;
  width: 100%;
  text-align: center;
  font-size: 5cqw;
  color: white;
  text-shadow: 0 1px 6px #0007;
}
.guide {
  inset: 6% 0 13%;
  border-block: 1px dashed #ffffffbb;
}
.guide.risk {
  background: linear-gradient(transparent 6.17%, #ffb56329 6.17% 19.07%, transparent 19.07%);
}
.apps,
.dock {
  left: 5%;
  right: 5%;
  justify-content: space-between;
  gap: 7cqw;
  top: 10%;
}
i {
  border-radius: 28%;
  height: 15cqw;
  width: 15cqw;
  background: #f5f4ff99;
  backdrop-filter: blur(8px);
}
.dock {
  top: auto;
  bottom: 4%;
  gap: 0;
  padding: 4cqw;
  background: #fff3;
  border-radius: 8cqw;
}
.dock {
  bottom: 8cqw;
}
.dock:not(.lock) i {
  background: linear-gradient(#72e889, #16aa54);
}
.dock:not(.lock) i:nth-child(2) {
  background: linear-gradient(#73dcff, #1766ea);
}
.dock:not(.lock) i:last-child {
  background: linear-gradient(#ff89a5, #e82855);
}
.lock {
  background: none;
  padding: 0;
  left: 8%;
  right: 8%;
}
.lock i {
  background: #12121a66;
  border-radius: 100%;
  width: 13cqw;
  height: 13cqw;
}
.bar {
  bottom: 1%;
  width: 35%;
  height: 0.9%;
  left: 32.5%;
  background: #fff;
  border-radius: 12px;
}
p,
.slot > small {
  font-size: 13px;
  text-align: center;
  color: #c5bedf;
  overflow-wrap: anywhere;
}
.slot > small {
  position: absolute;
  top: calc(100% + 6px);
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
@media (max-width: 1250px) {
  .canvas {
    gap: 7px;
    padding: 9px;
  }
  button,
  select {
    padding: 7px;
  }
}
</style>
