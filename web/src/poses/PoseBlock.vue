<script setup lang="ts">
import { computed } from "vue";
import { studio, saved, manualCount, clearSeries, openSeries, setFree, target } from "./state";
import { profiles } from "./core";
const total = computed(() => saved.draft.scenes.filter(s => s.choice).length);
const mode = computed(() =>
  saved.manual
    ? saved.draft.scenes.slice(0, saved.draft.count).every((s) => s.locked)
      ? "Manual"
      : "Mixed"
    : "Free",
);
</script>
<template>
  <div class="ps-block">
    <strong>Позы</strong>
    <button type="button" class="btn" :aria-pressed="!saved.manual" @click="setFree">Free</button>
    <button type="button" class="btn" disabled title="Автоподбор пока не подключён">Auto 3D</button>
    <button type="button" class="btn ps-open" :disabled="studio.conflict" :aria-pressed="saved.manual" @click="openSeries">
      {{ saved.manual ? mode + " · " + manualCount + " / " + saved.draft.count : total ? "Черновик · " + total + " из " + saved.draft.scenes.length : "Собрать серию" }}
    </button>
    <small v-if="studio.conflict">Серия изменена в другом окне. Обновите страницу.</small>
    <small v-else>{{
      saved.manual
        ? "Черновик " + profiles[target].name + " · для запуска выберите Free."
        : total ? "Позы сохранены и не участвуют в запуске." : "Manual / Mixed · черновик. Автоподбор пока недоступен."
    }}</small>
    <button v-if="total" :disabled="studio.conflict" type="button" class="btn ghost" @click="clearSeries">Очистить серию</button>
  </div>
</template>
<style scoped>
.ps-block {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.ps-block strong {
  margin-right: 5px;
}
.ps-block .btn {
  font-size: 14px;
  padding: 5px 12px;
}
.ps-block .btn[aria-pressed="true"] {
  color: #ded6ff;
  background: var(--accent-soft);
  border-color: var(--accent);
}
.ps-block small {
  flex: 1 0 180px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.3;
}
</style>
