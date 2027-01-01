<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {preferredUnavailable,preferredUrl} from "../preferred";
import { imageUrl, type Collection, type Frame } from "../api";
import { titleOf } from "../lib";
import { bestError, chooseBest, imageFbError, regen, repair, toggleVerdict } from "../store";
import { fit, gesture, transform, type Point } from "../zoom";
import ImageActions from "./ImageActions.vue";
import ReviewIcon from "./ReviewIcon.vue";
import ScreenGuides from "../poses/ScreenGuides.vue";
import {clockAdvice,screenZones,type Screen} from "../poses/wallpaper";
import {app} from "../store";

const props = defineProps<{ c: Collection; frame: number; variant: number; blocked: boolean }>();
const emit = defineEmits<{ close: []; move: [frame: number, variant: number]; panel: [section: "more" | "feedback" | "prompt", f: Frame] }>();
const images = computed(() => props.c.frames.filter(f => f.image).sort((a,b) => a.frame - b.frame || a.variant - b.variant));
const idx = computed(() => images.value.findIndex(f => f.frame === props.frame && f.variant === props.variant));
const f = computed(() => images.value[idx.value]);
const multiple = computed(() => props.c.frames.filter(x => x.frame === props.frame).length > 1);
const unavailable = computed(() => !!f.value?.image&&preferredUnavailable(props.c.id,f.value.image));
const url = computed(() => f.value?.image&&!unavailable.value ? preferredUrl(props.c.id,f.value.image)||imageUrl(props.c.id, f.value.image) : "");
const neighbour = (d: number) => images.value[(idx.value + d + images.value.length) % images.value.length];
function step(d: number) {
  const n = neighbour(d);
  if (n) emit("move", n.frame, n.variant);
}

const viewer = ref<HTMLElement>();
const stage = ref<HTMLElement>();
const view = reactive({ width: 1, height: 1 });
const image = reactive({ width: 1, height: 1 });
const zoom = ref({ scale: 1, x: 0, y: 0 });
const minimum = computed(() => fit(view, image));
const fitted = computed(() => zoom.value.scale <= minimum.value + 0.00001);
const ready = ref(false);
const original=ref<HTMLImageElement>();
const screen=reactive<Screen>({clock:"center",ink:"white",ratio:20,icons:"auto"});
const overlay=ref(false);
const choice=computed(()=>f.value?.poseControl?.scene.choice);
const showScreen=computed(()=>app.status?.features?.wallpapers && ready.value &&
  (choice.value?.profile==="mobile" || choice.value?.profile==="desktop"));
const contrast=computed(()=>{
  const img=original.value, c=choice.value;
  if(!overlay.value || !ready.value || !img || !c || c.profile!=="mobile")return "";
  const {left,right,top,bottom}=screenZones(c,screen).clockBox;
  const sample=document.createElement("canvas");
  sample.width=96;sample.height=40;
  try{
    const ctx=sample.getContext("2d");
    if(ctx) {
      ctx.drawImage(img,left*image.width,top*image.height,(right-left)*image.width,(bottom-top)*image.height,0,0,96,40);
      return clockAdvice(ctx.getImageData(0,0,96,40).data);
    }
  }catch{ /* Image no longer available or origin is not readable. */ }
  return "Недостаточно данных";
});
const failed = ref(false);
const centre = { x: 0, y: 0 };
const pointers = new Map<number, Point>();
let swipe: Point | undefined;
const preloads = new Map<string, HTMLImageElement>();
watch(url, value => {
  ready.value = failed.value = false;
  pointers.clear();
  swipe = undefined;
  if (!value) emit("close");
});

function reset() {
  zoom.value = { scale: minimum.value, x: 0, y: 0 };
}
function resize() {
  if (!stage.value) return;
  view.width = stage.value.clientWidth;
  view.height = stage.value.clientHeight;
  reset();
}
function loaded(e: Event) {
  const img = e.target as HTMLImageElement;
  image.width = img.naturalWidth;
  image.height = img.naturalHeight;
  resize();
  ready.value = true;
  // Only after the current original has loaded, retain at most its two neighbours.
  const next = new Set([-1, 1].map(d => imageUrl(props.c.id, neighbour(d).image!)));
  next.delete(url.value);
  for (const key of preloads.keys()) if (!next.has(key)) preloads.delete(key);
  for (const key of next) if (!preloads.has(key)) {
    const preload = new Image();
    preload.fetchPriority = "low";
    preload.src = key;
    preloads.set(key, preload);
  }
}
function point(e: MouseEvent) {
  const box = stage.value!.getBoundingClientRect();
  return { x: e.clientX - box.left - box.width / 2, y: e.clientY - box.top - box.height / 2 };
}
function scaleTo(scale: number, at = centre) {
  if (ready.value) zoom.value = transform(view, image, zoom.value, scale, at, at);
}
function toggle(at = centre) {
  if (fitted.value) scaleTo(1, at);
  else reset();
}
function wheel(e: WheelEvent) {
  const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.height : 1);
  scaleTo(zoom.value.scale * Math.exp(-delta * .002), point(e));
}
function down(e: PointerEvent) {
  if (e.button !== 0 || !ready.value || pointers.size >= 2) return;
  stage.value!.setPointerCapture(e.pointerId);
  const p = point(e);
  pointers.set(e.pointerId, p);
  swipe = pointers.size === 1 && fitted.value && e.pointerType === "touch" ? p : undefined;
}
function drag(e: PointerEvent) {
  if (!pointers.has(e.pointerId)) return;
  const before = gesture([...pointers.values()]);
  pointers.set(e.pointerId, point(e));
  const after = gesture([...pointers.values()]);
  const ratio = before.distance ? after.distance / before.distance : 1;
  zoom.value = transform(view, image, zoom.value, zoom.value.scale * ratio, before, after);
}
function up(e: PointerEvent) {
  if (!pointers.delete(e.pointerId)) return;
  if (swipe && e.type === "pointerup" && fitted.value) {
    const p = point(e);
    const dx = p.x - swipe.x;
    if (Math.abs(dx) > Math.max(48, 1.5 * Math.abs(p.y - swipe.y))) step(dx < 0 ? 1 : -1);
  }
  swipe = undefined;
}
function onKey(e: KeyboardEvent) {
  if (props.blocked || regen.target || repair.target || (e.repeat && e.key !== "Tab") || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
  if ((e.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true],dialog")) return;
  if (e.key === "Tab") {
    const buttons = viewer.value!.querySelectorAll<HTMLElement>("button:not(:disabled),a[href]");
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (e.shiftKey && (e.target === first || e.target === viewer.value)) last.focus();
    else if (!e.shiftKey && e.target === last) first.focus();
    else return;
  } else if (e.key === "Escape") emit("close");
  else if (e.key === "ArrowRight") step(1);
  else if (e.key === "ArrowLeft") step(-1);
  else if (e.code === "KeyF") toggle();
  else if (e.code === "KeyB") void chooseBest(props.c, props.frame, props.variant);
  else if (e.code === "KeyL" || e.code === "KeyD") void toggleVerdict(props.c, props.frame, props.variant, e.code === "KeyL" ? "like" : "dislike");
  else return;
  e.preventDefault();
}

let observer: ResizeObserver;
const previous = document.activeElement as HTMLElement | null;
watch(() => props.blocked, blocked => {
  if (!blocked) viewer.value?.focus({ preventScroll: true });
}, { flush: "post" });
onMounted(() => {
  viewer.value?.focus({ preventScroll: true });
  observer = new ResizeObserver(resize);
  observer.observe(stage.value!);
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  observer.disconnect();
  window.removeEventListener("keydown", onKey);
  preloads.clear();
  previous?.focus({ preventScroll: true });
});
</script>

<template>
  <div ref="viewer" class="viewer" role="dialog" aria-modal="true" tabindex="-1" :aria-label="titleOf(c)" :inert="blocked">
    <div ref="stage" class="stage" :class="{ enlarged: !fitted }"
      @wheel.prevent="wheel" @dblclick="fitted ? scaleTo(Math.max(1, minimum * 2), point($event)) : reset()"
      @pointerdown="down" @pointermove="drag" @pointerup="up" @pointercancel="up" @lostpointercapture="up">
      <img ref="original" v-if="url && !failed" :key="url" :src="url" :alt="'Кадр ' + frame + ', вариант ' + variant" draggable="false"
        :style="{ visibility: ready ? 'visible' : 'hidden', transform: 'translate(-50%, -50%) translate(' + zoom.x + 'px,' + zoom.y + 'px) scale(' + zoom.scale + ')' }"
        @load="loaded" @error="failed = true" />
      <div v-if="showScreen && overlay && choice" class="screen-preview"
        :style="{width:image.width*zoom.scale+'px',height:image.height*zoom.scale+'px',transform:'translate(-50%,-50%) translate('+zoom.x+'px,'+zoom.y+'px)'}">
        <ScreenGuides :choice="choice" :screen="screen" :guides="choice.profile==='desktop'" :home="false"/>
      </div>
      <span v-if="failed">Выбранная версия недоступна</span>
      <span v-else-if="!ready" class="spinner" />
    </div>

    <header>
      <div v-if="showScreen" class="screen-options">
        <button :aria-pressed="overlay" @click="overlay=!overlay">Примерка</button>
        <template v-if="overlay && choice?.profile==='mobile'">
          <select aria-label="Экран" v-model="screen.ratio"><option v-for="ratio in [16,19.5,20]" :key="ratio" :value="ratio">9:{{ratio}}</option></select>
          <select aria-label="Часы" v-model="screen.clock"><option value="center">iOS</option><option value="left">Android</option><option value="large">Крупные</option></select>
          <button @click="screen.ink=screen.ink==='dark'?'white':'dark'">{{screen.ink==='dark'?'Тёмные':'Белые'}}</button>
          <small>{{contrast}}</small>
        </template>
        <select v-if="overlay && choice?.profile==='desktop'" aria-label="Значки" v-model="screen.icons">
          <option value="auto">Авто</option><option value="left">Слева</option><option value="right">Справа</option>
        </select>
      </div>
      <span aria-live="polite">{{ idx + 1 }} / {{ images.length }} · Кадр {{ frame }}<template v-if="multiple"> · Вар. {{ variant }}</template></span>
      <button aria-label="Закрыть просмотр" title="Закрыть (Esc)" @click="emit('close')"><ReviewIcon name="close" /></button>
    </header>
    <template v-if="images.length > 1">
      <button class="nav prev" aria-label="Предыдущее изображение" @click="step(-1)"><ReviewIcon name="left" /></button>
      <button class="nav next" aria-label="Следующее изображение" @click="step(1)"><ReviewIcon name="right" /></button>
    </template>
    <footer>
      <div class="zoom">
        <button aria-label="Уменьшить" :disabled="fitted" @click="scaleTo(zoom.scale / 1.3)"><ReviewIcon name="minus" /></button>
        <button class="percent" :title="fitted ? 'Масштаб 100% (F)' : 'Вписать (F)'" @click="toggle()">{{ ready ? Math.round(zoom.scale * 100) + '%' : '—' }}</button>
        <button aria-label="Увеличить" @click="scaleTo(zoom.scale * 1.3)"><ReviewIcon name="plus" /></button>
        <button title="Сбросить масштаб" aria-label="Вписать" @click="reset"><ReviewIcon name="fit" /></button>
      </div>
      <a v-if="f?.image&&preferredUrl(c.id,f.image)" :href="url" download>Скачать выбранную версию</a>
      <ImageActions v-if="f" :c="c" :f="f" :multiple="multiple" viewer @panel="(section, frame) => emit('panel', section, frame)" />
    </footer>
    <p v-if="unavailable" role="alert" class="note bad">Выбранная версия недоступна. Выберите её заново в Library.</p>
    <p v-else-if="imageFbError[c.id] || bestError[c.id]" role="alert" class="note bad">{{ imageFbError[c.id] || bestError[c.id] }}</p>
  </div>
</template>

<style scoped>
.screen-preview {position:absolute;top:50%;left:50%;overflow:hidden;container-type:inline-size;pointer-events:none}
.screen-options {display:flex;align-items:center;gap:6px;max-width:min(270px,27vw);flex-wrap:wrap;background:#18191ee6;pointer-events:auto;border-radius:12px;padding:5px 8px}
.screen-options small {padding:2px 5px}
header:has(.screen-options) {align-items:flex-start}
header:has(.screen-options) span {margin-left:auto;margin-right:8px}
.screen-options button {width:auto;padding-inline:8px;font-size:13px}
.screen-options select {width:auto;font-size:13px}
.screen-options [aria-pressed=true] {color:var(--accent-2)}
.viewer { position: fixed; inset: 0; z-index: 40; background: #090a0d; box-shadow: none; user-select: none; }
.stage { position: absolute; inset: 0 0 58px; display: grid; place-items: center; overflow: hidden; touch-action: none; cursor: zoom-in; }
.stage.enlarged { cursor: grab; }
.stage.enlarged:active { cursor: grabbing; }
img { position: absolute; top: 50%; left: 50%; max-width: none; pointer-events: none; }
header { position: absolute; inset: 14px 16px auto; display: flex; justify-content: space-between; align-items: center; pointer-events: none; }
header span, header button, .nav { background: #18191ed9; border-radius: 22px; }
header span { font-size: 13px; padding: 8px 14px; }
button { display: grid; place-items: center; border: 0; background: none; border-radius: 9px; color: #d3d4dd; width: 38px; height: 38px; pointer-events: auto; }
button:disabled { opacity: .4; }
button:hover:not(:disabled) { color: white; background: #34353e; }
.nav { position: absolute; top: calc(50% - 48px); width: 44px; height: 44px; }
.prev { left: 16px; }
.next { right: 16px; }
footer, .zoom { display: flex; align-items: center; justify-content: center; }
footer { position: absolute; bottom: 0; background: #111216; gap: 18px; width: 100%; height: 58px; }
.zoom { border-right: 1px solid #353641; padding-right: 16px; }
.percent { width: 64px; font-size: 14px; font-variant-numeric: tabular-nums; }
.note { position: absolute; bottom: 110px; left: 5%; right: 5%; background: #3a1720; }
@media (max-width: 650px) {
  .stage { inset: 48px 0 calc(96px + env(safe-area-inset-bottom)); }
  header { inset: 5px 8px auto; }
  .nav { width: 32px; height: 36px; top: calc(50% - 40px); background: #15151b99; }
  .prev { left: 2px; }
  .next { right: 2px; }
  footer { flex-direction: column; height: calc(96px + env(safe-area-inset-bottom)); padding-bottom: env(safe-area-inset-bottom); gap: 4px; }
  .zoom { border: 0; padding: 0; }
  footer :deep(.actions > *) { width: min(11.6vw, 40px); }
}
</style>
