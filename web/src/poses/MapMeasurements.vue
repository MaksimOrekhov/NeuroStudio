<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { layout, profiles, type View, type Choice } from "./core";
import { maskCoverage, measureWallpaper, percent, screenZones, type Screen } from "./wallpaper";

const props = defineProps<{ choice: Choice; view: View; screen: Screen; rgb: string }>();
const measure = computed(() => measureWallpaper(props.view, props.choice, props.screen));
const coverage = ref("");
const image = ref<HTMLImageElement>();
watch(() => props.rgb, (src, _, onCleanup) => {
  image.value = undefined;
  coverage.value = "";
  const img = new Image();
  img.onload = () => { image.value = img; };
  img.src = src;
  onCleanup(() => { img.onload = null; });
}, { immediate: true });

// Low resolution raster only for the open diagnostics panel. Never touch the output canvas.
watch([image, measure], ([img], _, onCleanup) => {
  if (!img) return;
  const timer = setTimeout(() => {
    const canvas = document.createElement("canvas");
    const [w, h] = profiles[props.choice.profile].control;
    canvas.width = w / 4;
    canvas.height = h / 4;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const { point } = layout(props.view, props.choice);
    const [x, y] = point(0, 0), [r, b] = point(1, 1);
    try {
      ctx.setTransform((r - x) * canvas.width / img.width, 0, 0, (b - y) * canvas.height / img.height,
        x * canvas.width, y * canvas.height);
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      coverage.value = percent(maskCoverage(data, canvas.width, canvas.height, screenZones(props.choice, props.screen).edge));
    } catch { coverage.value = ""; }
  }, 100);
  onCleanup(() => clearTimeout(timer));
}, { immediate: true });
</script>
<template>
  <small>
    Поля карты слева, сверху, справа и снизу
    {{ [measure.box.left, measure.box.top, 1 - measure.box.right, 1 - measure.box.bottom].map(percent).join(" · ") }}.
    Маска с опорой занимает {{ coverage || "—" }} экрана.
    Голова ≈ {{ percent(measure.head.top) }}–{{ percent(measure.head.bottom) }} высоты.
    <template v-if="measure.handTop != null">Верх кистей {{ percent(measure.handTop) }}.</template>
    <template v-if="measure.closeup">Укрупнение. Нижняя граница ног не оценивается.</template>
    <template v-else-if="measure.footBottom != null">Стопы до {{ percent(measure.footBottom) }}.</template>
  </small>
</template>
