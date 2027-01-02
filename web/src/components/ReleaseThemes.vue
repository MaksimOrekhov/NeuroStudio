<script setup lang="ts">
import { computed, ref } from "vue";
import { origin, pinned, effective, themeIssue, themeList, type Catalog, type Field } from "../../../src/releaseMetadata";

const props = defineProps<{ canAnalyze?:boolean; field?: Field; catalog: Catalog; locked: boolean }>();
const emit = defineEmits<{ unlock: []; set: [keys: string[] | null]; accept: []; reject: []; refresh: [] }>();
const selected = computed(() => themeList(effective(props.field)));
const multi = computed(() => props.catalog.collectionThemes?.primaryFirst);
const problem = computed(() => themeIssue(selected.value, props.catalog));
const offered = computed(() => themeList(props.field?.vision ?? props.field?.suggestion));
const options = computed(() => props.catalog.themes.filter((k) => !selected.value.includes(k)));
const confidence = { low: "низкая", medium: "средняя", high: "высокая" };
const adding = ref(false);

function choose(key: string) {
  adding.value = false;
  emit("set", multi.value && !problem.value ? [...selected.value, key] : [key]);
}
function move(index: number, to: number) {
  const keys = selected.value.slice();
  keys.splice(to, 0, ...keys.splice(index, 1));
  emit("set", keys);
}
</script>

<template>
  <div class="themes" role="group" aria-label="Темы выпуска" data-key="0theme" tabindex="-1">
    <div class="heading">
      <strong>Темы выпуска</strong>
      <small v-if="effective(field)">{{origin(field)==="vision"?"Vision":origin(field)==="manual"?"Вручную":"Источник неизвестен"}}{{pinned(field)?" · закреплено":""}}</small>
      <button v-if="pinned(field)" type="button" class="link" :disabled="locked" @click="emit('unlock')">Снять закрепление</button>
      <button v-if="canAnalyze!==false" type="button" class="link" :disabled="locked" @click="emit('refresh')">Обновить Vision</button>
    </div>
    <div class="chips">
      <div
        v-for="(key, i) in selected"
        :key="key"
        class="chip"
        :class="{ primary: !i }"
        :title="catalog.themeDescriptions?.[key]"
      >
        <button
          type="button"
          :disabled="locked || !i || !!problem"
          :aria-label="i ? 'Сделать основной · ' + key : 'Основная тема · ' + key"
          @click="move(i, 0)"
        >
          {{ !i ? "★ " : "" }}{{ key }}
        </button>
        <button
          v-if="i > 1 && !problem"
          type="button"
          :disabled="locked"
          :aria-label="'Переместить раньше · ' + key"
          title="Переместить раньше"
          @click="move(i, i - 1)"
        >
          ←
        </button>
        <button
          v-if="i && !problem"
          type="button"
          :disabled="locked"
          :aria-label="'Удалить · ' + key"
          title="Удалить тему"
          @click="
            emit(
              'set',
              selected.filter((_, n) => n !== i),
            )
          "
        >
          ×
        </button>
      </div>
      <button
        v-if="!adding && (options.length || problem)"
        class="link"
        type="button"
        :disabled="locked"
        @click="adding = true"
      >
        {{
          !selected.length
            ? "Выбрать тему"
            : problem
              ? "Выбрать заново"
              : multi
                ? "+ Добавить тему"
                : "Заменить тему"
        }}
      </button>
    </div>
    <small v-if="problem && selected.length" class="warn" role="alert">{{ problem }}</small>
    <small v-else-if="selected.length > 1">★ Основная. Нажмите на другую тему, чтобы сделать её основной.</small>
    <small v-if="field?.staleVision" role="alert" class="warn">
      Прежняя рекомендация Vision больше недоступна. Проверьте темы вручную или обновите Vision.
    </small>
    <div v-if="adding" class="choices">
      <button
        v-for="key in problem ? catalog.themes : options"
        :key="key"
        type="button"
        :disabled="locked"
        @click="choose(key)"
      >
        <b>{{ problem && selected.length ? "Оставить только " : "" }}{{ key }}</b>
        <small v-if="catalog.themeDescriptions">{{ catalog.themeDescriptions[key] }}</small>
      </button>
      <button type="button" class="link" @click="adding = false">Отмена</button>
    </div>
    <div v-if="offered.length" class="advice">
      <small>Vision · {{ offered.join(" · ") }}</small>
      <template v-if="field?.advice">
        <p>{{ field.advice.reason }}</p>
        <small :class="{ warn: field.advice.review }"
          >Уверенность {{ confidence[field.advice.confidence]
          }}{{ field.advice.review ? " · Проверьте темы вручную" : "" }}</small
        >
      </template>
      <div class="actions">
        <button v-if="field?.vision" class="link" :disabled="locked" @click="emit('accept')">
          {{ field.manual !== undefined ? "Заменить мои темы" : "Принять" }}
        </button>
        <button v-if="field?.vision" class="link" :disabled="locked" @click="emit('reject')">Отклонить</button>
        <button v-else class="link" :disabled="locked" @click="emit('set', null)">Вернуть темы Vision</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.themes {
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.heading,
.chips,
.actions,
.chip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.heading .link {
  margin-left: auto;
}
.chips,
.advice,
.choices {
  margin: 9px 0;
}
.chip {
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--panel-2);
  max-width: 100%;
  gap: 0;
  padding: 2px 6px;
}
.primary {
  border-color: var(--accent);
  color: var(--accent-2);
}
.chip button,
.choices button {
  font: inherit;
  background: transparent;
  color: inherit;
  text-align: left;
  border: 0;
  padding: 5px;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.primary button {
  opacity: 1;
  cursor: default;
}
.choices {
  max-height: 230px;
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 10px;
}
.choices button {
  display: block;
  width: 100%;
  padding: 8px;
  border-radius: 6px;
}
.choices button:hover,
.choices button:focus-visible {
  background: var(--panel-2);
}
.chip button:enabled:hover {
  color: var(--accent-2);
  text-decoration: underline;
}
small,
.advice,
.link {
  font-size: 13px;
  line-height: 1.45;
}
small {
  display: block;
  color: var(--text-2);
}
.advice {
  background: var(--panel-2);
  border-radius: 10px;
  padding: 10px;
}
.advice p {
  margin: 5px 0;
}
.actions:not(:empty) {
  margin-top: 7px;
}
.warn {
  color: #edbf6c;
}
</style>
