<script setup lang="ts">
import { computed } from "vue";
import { imageUrl, type Collection, type Frame } from "../api";
import { bestBusy, chooseBest, openRegen, patchTaste, regen, repair, running, toggleVerdict } from "../store";
import ReviewIcon from "./ReviewIcon.vue";
const props = defineProps<{ c: Collection; f: Frame; multiple: boolean; viewer?: boolean }>();
defineEmits<{ panel: [section: "more" | "feedback" | "prompt", f: Frame] }>();
const feedback = computed(() => props.c.imageFeedback[props.f.frame + "-" + props.f.variant]);
const best = computed(() => props.c.selections[props.f.frame] === props.f.variant);
const bestLabel = computed(() => props.multiple ? best.value ? "Снять отметку «Лучший вариант»" : "Лучший вариант" : best.value ? "Исключить из ZIP" : "Включить в ZIP");
</script>

<template>
  <div class="actions" role="group" :aria-label="'Кадр ' + f.frame + ', вариант ' + f.variant">
    <button class="like" :aria-pressed="feedback?.verdict === 'like'" aria-label="Нравится" title="Нравится (L)" @click="toggleVerdict(c, f.frame, f.variant, 'like')"><ReviewIcon name="like" /></button>
    <button class="dislike" :aria-pressed="feedback?.verdict === 'dislike'" aria-label="Не нравится" title="Не нравится (D)" @click="toggleVerdict(c, f.frame, f.variant, 'dislike')"><ReviewIcon name="dislike" /></button>
    <button class="publish" :aria-pressed="feedback?.publish === true" title="Готов опубликовать в X" aria-label="Готов опубликовать в X" @click="patchTaste(c, f.frame, f.variant, cur => ({ publish: cur?.publish === true ? null : true }))">X</button>
    <button class="why" :class="{ annotated: feedback && (feedback.tags.length || feedback.reasons?.length || feedback.rating || feedback.note) }" aria-label="Причины и комментарий" title="Причины и комментарий" @click="$emit('panel', 'feedback', f)"><ReviewIcon name="note" /></button>
    <button class="best" :disabled="bestBusy[c.id]" :aria-pressed="best" :title="bestLabel + ' (B)'" :aria-label="bestLabel" @click="chooseBest(c, f.frame, f.variant)"><ReviewIcon :name="multiple ? 'star' : 'check'" /></button>
    <button v-if="viewer" title="Что применилось · промпты" aria-label="Что применилось" @click="$emit('panel', 'prompt', f)"><ReviewIcon name="text" /></button>
    <a v-if="viewer && f.image" :href="imageUrl(c.id, f.image, true)" download title="Скачать оригинал" aria-label="Скачать оригинал"><ReviewIcon name="download" /></a>
    <button :disabled="running || regen.submitting || repair.submitting || !!f.repair"
      :title="f.repair ? 'Перегенерируйте исходный вариант ' + f.sourceVariant : running ? 'Идёт генерация' : 'Перегенерировать кадр'"
      aria-label="Перегенерировать" @click="openRegen(c, f.frame, f.variant)"><ReviewIcon name="refresh" /></button>
    <button title="Дополнительные действия" aria-label="Дополнительные действия" @click="$emit('panel', 'more', f)"><ReviewIcon name="more" /></button>
  </div>
</template>

<style scoped>
.actions { display: flex; gap: 2px; align-items: center; justify-content: center; min-width: 0; }
button, a { display: grid; place-items: center; width: 38px; height: 38px; border: 0; color: #b8bac8; background: none; border-radius: 9px; padding: 0; }
button:hover:not(:disabled), a:hover { background: #272835; color: white; }
button:disabled { opacity: .35; }
.like[aria-pressed=true] { color: #59e4b7; background: var(--ok-soft); }
.dislike[aria-pressed=true] { color: #ff8296; background: var(--bad-soft); }
.best[aria-pressed=true] { color: #ffce75; background: #ffce7519; }
.publish[aria-pressed=true] { color: #59e4b7; background: var(--ok-soft); }
.annotated { color: #cabbff; }
</style>
