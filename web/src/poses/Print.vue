<script setup lang="ts">
import { computed } from "vue";
import { url, broken } from "./state";
import { layout, type Choice, type View } from "./core";
const props = defineProps<{ view: View; kind: string; choice?: Choice; alt?: string }>();
const src = computed(() => url(props.view, props.kind));
</script>
<template>
  <span class="ps-print" :class="{ mapped: choice, technical: kind === 'rgb' || kind === 'outline' }">
    <img
      v-if="!broken.has(src)"
      :key="src"
      :alt="alt ?? ''"
      :src="src"
      :loading="kind === 'full' ? 'eager' : 'lazy'"
      decoding="async"
      :style="choice ? layout(view, choice).style : undefined"
      @error="broken.add(($event.target as HTMLImageElement).getAttribute('src')!)"
    />
    <span v-else role="status">Превью недоступно</span>
  </span>
</template>
<style scoped>
.technical {
  background: #000;
}
.mapped:not(.technical) img {
  mask-image:
    linear-gradient(to right, transparent, #000 3%, #000 97%, transparent),
    linear-gradient(to bottom, transparent, #000 3%, #000 97%, transparent);
  mask-composite: intersect;
}
</style>
