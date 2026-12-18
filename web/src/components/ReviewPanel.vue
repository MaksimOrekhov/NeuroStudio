<script setup lang="ts">
import { onMounted, ref } from "vue";
import ReviewIcon from "./ReviewIcon.vue";
defineProps<{ title: string }>();
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLDialogElement>();
onMounted(() => panel.value?.showModal());
</script>
<template>
  <dialog ref="panel" :aria-label="title" @cancel.prevent="emit('close')" @click.self="emit('close')">
    <article>
      <header>
        <h2>{{ title }}</h2>
        <button aria-label="Закрыть" title="Закрыть (Esc)" @click="emit('close')"><ReviewIcon name="close" /></button>
      </header>
      <slot />
    </article>
  </dialog>
</template>
<style scoped>
dialog { background: #171820; color: var(--text); border: 1px solid #373844; width: min(560px, 94vw); max-height: 88dvh; border-radius: 18px; padding: 0; overflow-wrap: anywhere; }
dialog::backdrop { background: #05060bb8; }
article { padding: clamp(16px, 3vw, 24px); }
header { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
h2 { font-size: 19px; }
button { border: 0; padding: 6px; display: grid; background: transparent; color: var(--text-2); border-radius: 8px; }
button:hover { background: var(--panel-3); }
</style>
