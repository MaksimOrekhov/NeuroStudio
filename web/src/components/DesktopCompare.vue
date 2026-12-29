<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { formats } from "../../../src/desktopExport";

type Choice = "qhd" | "classic" | "ai";
const props = defineProps<{ urls: Partial<Record<Choice, string>> }>();
const choices = computed(() => (["qhd", "ai", "classic"] as Choice[]).filter(k => props.urls[k]));
const left = ref<Choice>("qhd");
const right = ref<Choice>("ai");
const zoom = ref(0);
const stage = ref<HTMLElement>();
const width = ref(0), height = ref(0);
const x = ref(.5), y = ref(.5);
const size = computed(() => zoom.value ? formats[right.value].width * zoom.value / window.devicePixelRatio :
  Math.min(width.value, height.value * 16/9));
function clamp(v: number, span: number) {
  const edge = Math.min(.5, span / 2);
  return Math.max(edge, Math.min(1-edge, v));
}
function move(dx = 0, dy = 0) {
  x.value = clamp(x.value - dx / size.value, width.value / size.value);
  y.value = clamp(y.value - dy / (size.value * 9/16), height.value / (size.value * 9/16));
}
let drag: [number,number] | undefined;
function begin(e: PointerEvent) {
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag = [e.clientX,e.clientY];
}
function pan(e: PointerEvent) {
  if (!drag) return;
  move(e.clientX-drag[0], e.clientY-drag[1]);
  drag = [e.clientX,e.clientY];
}
watch(choices, options => {
  if (!options.includes(left.value)) left.value = options[0];
  if (!options.includes(right.value)) right.value = options[1];
}, {immediate:true});
watch([size, width, height], () => { if (size.value) move(); });
let observer: ResizeObserver;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    width.value = entry.contentRect.width;
    height.value = entry.contentRect.height;
  });
  observer.observe(stage.value!);
});
onUnmounted(() => observer.disconnect());
</script>

<template>
  <div class="compare">
    <div class="controls">
      <select aria-label="Слева" v-model="left"><option v-for="k in choices" :key="k" :value="k">{{ formats[k].label }}</option></select>
      <button v-for="n in [0,1,2]" :key="n" :aria-pressed="zoom===n" @click="zoom=n">{{ n ? n*100+'%' : 'Вписать' }}</button>
      <select aria-label="Справа" v-model="right"><option v-for="k in choices" :key="k" :value="k">{{ formats[k].label }}</option></select>
    </div>
    <div class="panes" @pointerdown="begin" @pointermove="pan" @lostpointercapture="drag=undefined">
      <div ref="stage"></div>
      <div v-for="(key,i) in [left,right]" :key="i" class="pane">
        <img :src="urls[key]" :alt="formats[key].label" draggable="false"
          :style="{width:size+'px', transform:'translate('+(-100*x)+'%,'+(-100*y)+'%)'}">
      </div>
    </div>
    <p>Масштаб по правому файлу. Слева тот же участок. Перетаскивайте мышью. Проверьте шум на небе и искажения тонких линий.</p>
  </div>
</template>

<style scoped>
.controls,.panes{display:flex;gap:6px;align-items:center}
.controls{margin:12px 0}
select,button{background:#252633;color:inherit;padding:8px;border:1px solid #49475e;border-radius:8px;cursor:pointer}
select:first-child{margin-right:auto}select:last-child{margin-left:auto}
button[aria-pressed=true]{background:#baaaff;color:#171420}
.panes{position:relative;touch-action:none;cursor:grab;user-select:none;height:clamp(250px,48vh,660px)}
.panes>div:first-child{position:absolute;width:calc(50% - 3px);height:100%;pointer-events:none}
.pane{position:relative;overflow:hidden;background:#090a0d;flex:1;height:100%;border-radius:8px}
img{position:absolute;top:50%;left:50%;max-width:none;pointer-events:none}
p{font-size:13px;color:#b9b8cb;margin:8px 0}
</style>
