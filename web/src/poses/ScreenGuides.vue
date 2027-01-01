<script setup lang="ts">
import { computed } from "vue";
import type { Choice } from "./core";
import { screenZones, type Screen } from "./wallpaper";

const props = defineProps<{ choice: Choice; screen: Screen; guides: boolean; home: boolean }>();
const zones = computed(() => screenZones(props.choice, props.screen));
const pct = (n: number) => n * 100 + "%";
function place(box: typeof zones.value.safe) {
  return { left: pct(box.left), top: pct(box.top), width: pct(box.right - box.left), height: pct(box.bottom - box.top) };
}
</script>
<template>
  <div class="overlay" :class="{dark: screen.ink==='dark'}" aria-hidden="true">
    <template v-if="choice.profile === 'mobile'">
      <div v-if="zones.edge" class="cut" :style="{ insetInline: pct(zones.edge) }"></div>
      <template v-if="screen.clock !== 'none' || home">
        <div class="status" :style="{ insetInline: pct(zones.edge + .03) }"><span>● ● ●</span><span>▰</span></div>
        <div class="controls" :style="{ insetInline: pct(zones.edge + .05) }"><i/><b/><i/></div>
      </template>
      <div v-if="home" class="apps" :style="{ insetInline: pct(zones.edge + .05) }">
        <i v-for="i in 8" :key="i"></i>
      </div>
      <template v-else-if="screen.clock !== 'none'">
        <div class="clock" :class="screen.clock" :style="place(zones.clockBox)">
          <span>Понедельник, 15 июня</span><strong>09:41</strong>
        </div>
        <div v-if="screen.widgets" class="widgets" :style="place(zones.widgetsBox)">
          <i/><i/><i/>
        </div>
      </template>
      <div v-if="guides" class="line" :style="{ top: pct(choice.top) }"></div>
    </template>
    <template v-else-if="guides">
      <div class="icons" :style="place(zones.iconsBox)">Значки</div>
      <div class="bar" :class="{ dock: screen.dock }" :style="{ height: pct(zones.bottom) }">
        {{ screen.dock ? "Dock" : "Панель задач" }}
      </div>
    </template>
    <div v-if="guides" class="frame" :style="place(zones.safe)"></div>
  </div>
</template>
<style scoped>
.overlay { inset: 0; color: white; text-shadow: 0 1px 5px #1119; pointer-events: none; }
.overlay, .overlay > * { position: absolute; }
.cut { inset-block: 0; border-inline: 1px dashed #c5a4ff; box-shadow: 0 0 0 100vw #060610ae; }
.line { width: 100%; border-top: 1px dashed #c5a4ffbd; }
.frame { border: 1px dashed #c5a4ff80; }
.clock { display: flex; flex-direction: column; justify-content: center; align-items: center; container-type: inline-size; }
.clock span { font-size: 7.5cqw; }
.clock strong { font: 250 32cqw/1 "Segoe UI Light", "Segoe UI", sans-serif; }
.clock.left { align-items: start; }
.clock.large strong { font-size: 36cqw; }
.status,.controls,.widgets { display: flex; justify-content: space-between; align-items: center; }
.status { top: 1%; font-size: 3cqw; }
.controls { bottom: 1.5%; }
.controls i { border-radius: 50%; width: 7cqw; height: 7cqw; }
.overlay.dark {color:#101014; text-shadow:0 1px 5px #fff6;}
.controls b { background: currentColor; height: 1cqw; width: 35%; border-radius: 2cqw; align-self: end; }
.widgets i { width: 30%; height: 100%; border-radius: 3cqw; }
i { background: #d3ddf04f; border: 1px solid #fff9; }
.apps { bottom: 10%; display: grid; grid-template-columns: repeat(4,1fr); gap: 7%; }
.apps i { aspect-ratio: 1; border-radius: 26%; }
.icons { padding: 2cqw; border-inline: 1px dashed var(--accent-2); font-size: 2cqw;
  background: repeating-linear-gradient(135deg, #a99bff0a 0 8px, #a99bff18 8px 9px), #a99bff0d; }
.bar { inset: auto 0 0; border-top: 1px dashed var(--accent-2); background: #201c38ad; text-align: center; font-size: 1.55cqw; }
.dock { inset-inline: 18%; border-radius: 2cqw; }
</style>
