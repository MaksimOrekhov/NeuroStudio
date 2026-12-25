<script setup lang="ts">
import { computed, onBeforeUnmount } from "vue";
import { tasteReasons, type TasteReason } from "../../../src/tasteSignals";
import { IMAGE_NOTE_MAX } from "../../../src/imageFeedback";
import type { Collection } from "../api";
import { IMAGE_BAD_GROUPS, IMAGE_GOOD_TAGS } from "../ru";
import { imageFbBusy, imageFbError, imageNotes, patchTaste, persistImageNote, toggleImageTag } from "../store";

const props = defineProps<{ c: Collection; frame: number; variant: number }>();
const fb = computed(() => props.c.imageFeedback[props.frame + "-" + props.variant]);
const groups = computed(() => fb.value?.verdict === "dislike" ? IMAGE_BAD_GROUPS : [["", IMAGE_GOOD_TAGS]] as const);
const reasonGroups = ([1, -1] as const).map(direction => ({ direction,
  ids: (Object.keys(tasteReasons) as TasteReason[]).filter(id => tasteReasons[id][3] === direction) }));
function toggleReason(id: TasteReason) {
  void patchTaste(props.c, props.frame, props.variant, cur => {
    const reasons = cur?.reasons ?? [];
    return { reasons: reasons.includes(id) ? reasons.filter(x => x !== id) : [...reasons, id] };
  });
}
const target = props.c.id + "/" + props.frame + "-" + props.variant;
const note = computed({
  get: () => imageNotes[target] ?? fb.value?.note ?? "",
  set: (value: string) => { imageNotes[target] = value; },
});
const allowNewNote = !fb.value;
const saveNote = () => persistImageNote(props.c, props.frame, props.variant, allowNewNote);
onBeforeUnmount(saveNote);
</script>
<template>
  <div class="reasons">
    <fieldset>
      <legend>Оценка кадра</legend>
      <div class="tg">
        <button v-for="rating in 5" :key="rating" class="t" :class="{ on: (fb?.rating ?? 0) >= rating }" :aria-label="rating + ' из 5'" :aria-pressed="fb?.rating === rating"
          @click="patchTaste(c, frame, variant, cur => ({ rating: cur?.rating === rating ? null : rating }))">★</button>
        <button v-if="fb?.rating" class="t" @click="patchTaste(c, frame, variant, () => ({ rating: null }))">Снять оценку</button>
      </div>
    </fieldset>
    <div class="tg" aria-label="Решение о публикации">
      <button class="t dislike" :class="{ on: fb?.publish === false }" :aria-pressed="fb?.publish === false"
        @click="patchTaste(c, frame, variant, cur => ({ publish: cur?.publish === false ? null : false }))">Не готов публиковать</button>
      <button v-if="fb?.publish !== undefined" class="t" @click="patchTaste(c, frame, variant, () => ({ publish: null }))">Снять решение</button>
    </div>
    <fieldset v-for="group in reasonGroups" :key="group.direction">
      <legend>{{ group.direction === 1 ? 'Что понравилось' : 'Что помешало' }}</legend>
      <div class="tg">
        <button v-for="id in group.ids" :key="id" class="t" :class="[group.direction === 1 ? 'like' : 'dislike', { on: fb?.reasons?.includes(id) }]"
          :aria-pressed="fb?.reasons?.includes(id) ?? false" @click="toggleReason(id)">{{ tasteReasons[id][0] }}</button>
      </div>
    </fieldset>
    <details v-if="fb?.verdict && fb.tags.length">
    <summary>Прежние причины</summary>
    <fieldset v-for="[label, tags] in groups" :key="label">
      <legend v-if="label">{{ label }}</legend>
      <div class="tg">
        <button v-for="[k, l] in tags" :key="k" class="t" :class="[fb.verdict, { on: fb.tags.includes(k) }]" :aria-pressed="fb.tags.includes(k)" @click="toggleImageTag(c, frame, variant, k)">{{ l }}</button>
      </div>
    </fieldset>
    </details>
    <form class="note-form" @submit.prevent="saveNote">
      <label>Комментарий к изображению
        <textarea v-model="note" class="image-note" :maxlength="IMAGE_NOTE_MAX" rows="2" @keydown.stop />
      </label>
      <small class="muted">Комментарий сохранится и при закрытии.</small>
      <button class="t" type="submit" :disabled="imageFbBusy[c.id] || note.trim() === (fb?.note ?? '')">Сохранить комментарий</button>
    </form>
    <p v-if="imageFbError[c.id]" class="note bad" role="alert">{{ imageFbError[c.id] }}</p>
  </div>
</template>
<style scoped>
.reasons, .note-form { display: grid; gap: 12px; }
fieldset { min-width: 0; border: 0; margin: 0; padding: 0; }
legend, .note-form label { font-size: 13px; color: var(--text-2); }
.image-note { display: block; width: 100%; box-sizing: border-box; resize: vertical; margin-top: 3px; }
.note-form button { justify-self: start; }
.tg { display: flex; flex-wrap: wrap; gap: 4px; }
.t { padding: 5px 10px; font-size: 13px; border-radius: 99px; background: var(--panel-2); color: var(--text-2); border: 1px solid var(--line); }
.t.on { color: #ffce75; border-color: #ffce75; }
.t.like.on { background: var(--ok-soft); color: var(--ok); border-color: var(--ok); }
.t.dislike.on { background: var(--bad-soft); color: var(--bad); border-color: var(--bad); }
</style>
