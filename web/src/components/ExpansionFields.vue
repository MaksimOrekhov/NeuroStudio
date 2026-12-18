<script setup lang="ts">
import { nextTick } from "vue";
import { MAX_SOURCE_PROMPT, type ExpansionLock } from "../../../src/promptExpansion";
import { MAX_FRAMES, modelName, VARIATION_CHOICES } from "../models";
import type { ExpansionDraft } from "../request";

const props = defineProps<{ draft: ExpansionDraft }>();
const locks: Record<ExpansionLock, string> = {
  identity: "Внешность", hair: "Причёска и цвет волос", outfit: "Одежда и аксессуары",
  style: "Художественная манера", palette: "Атмосфера и палитра",
};

function includeOriginal(event: Event) {
  const include = (event.target as HTMLInputElement).checked;
  props.draft.includeOriginal = include;
  props.draft.frames = Math.min(props.draft.frames, MAX_FRAMES - Number(include));
}

// Textareas normalize CRLF on display. Keep the pasted text in the draft and map the selection to that text.
async function paste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData("text/plain");
  if (!text) return;
  const field = event.target as HTMLTextAreaElement;
  const value = props.draft.positive;
  const indexInDraft = (offset: number) => {
    let index = 0;
    for (let i = 0; i < offset; i++, index++) {
      if (value[index] === "\r" && value[index + 1] === "\n") index++;
    }
    return index;
  };
  event.preventDefault();
  const start = field.selectionStart;
  props.draft.positive = value.slice(0, indexInDraft(start)) + text + value.slice(indexInDraft(field.selectionEnd));
  await nextTick();
  const caret = start + text.replaceAll("\r\n", "\n").length;
  field.setSelectionRange(caret, caret);
}
</script>

<template>
  <div class="expansion">
    <template v-if="draft.gallery">
      <p class="source">
        <strong>{{ draft.gallery.source.title }}</strong>
        <span class="muted"> · Кадр {{ draft.gallery.source.frame }}, вариант {{ draft.gallery.source.variant }} · {{ modelName(draft.gallery.source.model) }}</span>
      </p>
      <details>
        <summary>Исходный промпт</summary>
        <blockquote>{{ draft.positive }}</blockquote>
      </details>
    </template>
    <template v-else>
      <label for="expansion-prompt">Исходный промпт</label>
      <textarea id="expansion-prompt" v-model="draft.positive" rows="5" spellcheck="false" @paste="paste"
        placeholder="Вставьте положительный промпт" />
      <p v-if="draft.positive.length > MAX_SOURCE_PROMPT" class="note warn">Промпт превышает {{ MAX_SOURCE_PROMPT }} символов.</p>
    </template>
    <div class="fields">
      <label>Развитие образа
        <select v-model="draft.mode">
          <option value="preserve">Сохранить образ</option>
          <option value="develop">Творческое развитие</option>
          <option value="inspired">По мотивам</option>
        </select>
      </label>
      <label>Новые кадры
        <select v-model.number="draft.frames">
          <option v-for="n in MAX_FRAMES - Number(draft.includeOriginal)" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <label>Seed-варианты на кадр
        <select v-model.number="draft.variations">
          <option v-for="n in VARIATION_CHOICES" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
    </div>
    <label v-if="draft.gallery" class="check">
      <input type="checkbox" :checked="draft.includeOriginal" @change="includeOriginal" /> Включить оригинал
    </label>
    <label v-else class="check">
      <input v-model="draft.exactFirst" type="checkbox" /> Использовать исходный текст для первого кадра
    </label>
    <details>
      <summary>Дополнительные настройки</summary>
      <label class="model">Модели новых кадров
        <select v-model="draft.models">
          <option v-if="draft.gallery?.modelAvailable" value="source">Модель оригинала</option>
          <option value="settings">Как в настройках</option>
          <option value="auto">Обе модели</option>
          <option value="only:crimson-oath-v03">Crimson Oath v0.3</option>
          <option value="only:duskrose">Duskrose v4</option>
        </select>
      </label>
      <p v-if="draft.gallery && !draft.gallery.modelAvailable" class="muted small">Модель оригинала сейчас не установлена.</p>
      <fieldset>
        <legend>Сохранить из исходного образа</legend>
        <label v-for="(label, key) in locks" :key="key"><input v-model="draft.locks" type="checkbox" :value="key" /> {{ label }}</label>
      </fieldset>
    </details>
  </div>
</template>

<style scoped>
.expansion { display: grid; gap: 16px; }
.source { margin: 0; overflow-wrap: anywhere; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 14px; }
.fields label, .model { display: grid; gap: 6px; align-content: start; }
textarea, select { background: var(--panel-2); border: 1px solid var(--line); padding: 9px 12px; border-radius: 9px; }
textarea { width: 100%; resize: vertical; }
summary { cursor: pointer; color: var(--accent-2); width: fit-content; }
blockquote { max-height: 12em; overflow-y: auto; margin: 8px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-2); }
.check, fieldset label { display: inline-flex; gap: 7px; align-items: center; }
.model { margin: 12px 0; width: fit-content; }
fieldset { display: flex; flex-wrap: wrap; gap: 10px 16px; margin: 0; padding: 8px 0 0; border: 0; }
legend { padding: 0; }
</style>
