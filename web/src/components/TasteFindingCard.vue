<script setup lang="ts">
import { tasteCategories, tasteConfidence, type TasteCitation, type TasteFinding } from "../../../src/tasteAnalysis";
defineProps<{ finding: TasteFinding; citeUrl: (c: TasteCitation) => string }>();
</script>
<template>
  <b>{{ finding.ru }}</b>
  <p class="muted small">{{ tasteCategories[finding.category] }} · {{ tasteConfidence[finding.confidence] }} · сцен {{ finding.scenes }}
    <template v-if="finding.direction === 'caution'"> · предостережение</template>
    <template v-if="finding.pinned"> · закреплено</template><template v-if="finding.manual"> · ручная правка</template>
    <template v-if="finding.excluded"> · исключено из планирования</template>
  </p>
  <details>
    <summary>Основания и текст для планировщика</summary>
    <p>{{ finding.explanation }}</p>
    <p class="muted">{{ finding.en }}</p>
    <p v-for="source in finding.support" :key="'+'+source.id">
      + <a v-if="citeUrl(source)" :href="citeUrl(source)" target="_blank" rel="noopener">{{ source.source }} · {{ source.scene }}</a>
      <span v-else>{{ source.source }} · {{ source.scene }}</span>
      <template v-if="source.concept"> · {{ source.concept }}</template><template v-if="source.note"> · {{ source.note }}</template>
    </p>
    <p v-for="source in finding.counter" :key="'-'+source.id">
      − <a v-if="citeUrl(source)" :href="citeUrl(source)" target="_blank" rel="noopener">{{ source.source }} · {{ source.scene }}</a>
      <span v-else>{{ source.source }} · {{ source.scene }}</span>
      <template v-if="source.concept"> · {{ source.concept }}</template><template v-if="source.note"> · {{ source.note }}</template>
    </p>
  </details>
</template>
<style scoped>
p { margin: 5px 0; overflow-wrap: anywhere; }
details { margin: 7px 0; }
summary { cursor: pointer; }
</style>
