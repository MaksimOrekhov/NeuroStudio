<script setup lang="ts">
import { onMounted, ref } from "vue";
import { getVariantPrompt, type Frame } from "../api";
import { describeError } from "../errors";

const props = defineProps<{ id: string; f: Frame }>();
const text = ref("");
const error = ref("");
const result = ref("");
onMounted(async () => {
  try {
    const p = await getVariantPrompt(props.id, props.f.frame, props.f.variant);
    if (p.available) text.value = p.positive;
    else error.value = "Промпт этого варианта недоступен. " + p.reason;
  } catch (e) {
    error.value = describeError(e).message;
  }
});
async function copy() {
  try {
    await navigator.clipboard.writeText(text.value);
    result.value = "Скопировано";
  } catch {
    result.value = "Нет доступа к буферу. Выделите текст и скопируйте вручную.";
  }
}
</script>
<template>
  <p v-if="error" class="note warn">{{ error }}</p>
  <template v-else-if="text">
    <p class="prompt" lang="en">{{ text }}</p>
    <button class="btn" @click="copy">Скопировать</button>
    <span role="status">{{ result }}</span>
  </template>
  <p v-else>Загрузка…</p>
</template>
<style scoped>
.prompt { white-space: pre-wrap; user-select: text; max-height: 53dvh; overflow-y: auto; margin-bottom: 16px; }
span { color: #bcaeff; margin-left: 10px; }
</style>
