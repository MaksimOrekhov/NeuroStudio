<script setup lang="ts">
import { ref, watch } from "vue";
import { form } from "../store";
import { formats } from "../formats";
import { tasteRequest, type Taste } from "../api";
import { tasteReasons } from "../../../src/tasteSignals";
import TasteExperimentImport from "./TasteExperimentImport.vue";
import { IMAGE_TAG_RU, COLLECTION_TAG_RU } from "../ru";

const emit = defineEmits<{ enabled: [value: boolean] }>();
const view = ref<Taste>();
const busy = ref(false);
const error = ref("");
const personal = ref<Record<string, string>>({});
const newPreference = ref("");
const confidence: Record<string, string> = { confirmed: "Подтверждено", limited: "Мало наблюдений", mixed: "Смешанные отзывы" };
const drafts = ref<Record<string, string>>({});
const status: Record<string, string> = { ready: "Актуален", missing: "Не построен", pending: "Есть новые данные", partial: "Часть выводов устарела", stale: "Нужна полная пересборка", empty: "Нет данных с причинами", error: "Ошибка анализа" };
const kind: Record<string, string> = { explicit: "Личный отзыв", pattern: "Закономерность", defect: "Дефект", fatigue: "Усталость", conflict: "Противоречие", hypothesis: "Гипотеза" };
async function load(action?: object) {
  if (busy.value) return;
  const format = form.collectionFormat;
  busy.value = true;
  error.value = "";
  try {
    const data = await tasteRequest(format, action);
    view.value = data;
    emit("enabled", data.enabled);
    personal.value = Object.fromEntries(data.profile.explicit.map(v => [v.id, v.text]));
    drafts.value = Object.fromEntries(data.findings.map(f => [f.key, f.edit?.text ?? ""]));
  } catch (e) {
    error.value = (e as Error).message;
    view.value = action ? await tasteRequest(format).catch(() => undefined) : undefined;
  } finally {
    busy.value = false;
    if (format !== form.collectionFormat) void load();
  }
}
async function addPreference() {
  await load({ action: "preference", text: newPreference.value });
  if (!error.value) newPreference.value = "";
}
function rebuild() {
  if (confirm("Отправить теги и полные комментарии с оценками, датами и моделями в Codex CLI для анализа? Без изображений. Результат заменит сводку. Правки сохранятся по ключу вывода.")) void load({ action: "rebuild" });
}
function edit(key: string, excluded: boolean) {
  void load({ action: "edit", hash: view.value?.hash, key, text: drafts.value[key], excluded });
}
function example(i: number) {
  const e = view.value!.sources[i];
  const tags = e.frame ? IMAGE_TAG_RU : COLLECTION_TAG_RU;
  return [e.date.slice(0,10), e.collection, e.frame && `кадр ${e.frame} / ${e.variant} · ${e.model}`,
    typeof e.verdict === "number" ? e.verdict + " ★" : e.verdict, ...e.tags.map(t => tags[t] || t), e.note].filter(Boolean).join(" · ");
}
watch(() => form.collectionFormat, () => load(), { immediate: true });
</script>

<template>
  <section class="block taste">
    <div class="line">
      <h3>Профиль вкуса 2.0</h3>
      <span v-if="view" class="chip">{{ view.profile.text ? 'Есть рекомендации' : status[view.status] }}</span>
      <button class="link" :disabled="busy" @click="load()">Обновить</button>
    </div>
    <p v-if="busy" role="status">Обновляем профиль…</p>
    <p v-if="error || view?.error" role="alert">{{ view?.error ? 'Последний анализ не удался · ' : '' }}{{ error || view?.error }}</p>
    <template v-if="view">
      <label class="line">
        <input type="checkbox" :checked="view.enabled" :disabled="busy" @change="load({ action: 'toggle', enabled: !view.enabled })" />
        Учитывать профиль при планировании
      </label>
      <p class="muted small" aria-live="polite">
        {{ formats[form.collectionFormat].name }} · {{ view.enabled ? 'В запросе ' + view.stats.applied : 'Профиль выключен' }}

      </p>
      <details>
        <summary>Текущий профиль и запрос</summary>
        <p>Оценено {{ view.profile.counts.rated }} · для X {{ view.profile.counts.publish }} · дефекты {{ view.profile.counts.defects }}</p>
        <template v-if="view.preview">
          <small v-if="!view.enabled">Предпросмотр при включении профиля</small>
          <pre>{{ view.preview }}</pre>
        </template>
        <p v-else>Недостаточно подтверждённых наблюдений.</p>
        <div v-for="axis in view.profile.axes" :key="axis.id" class="line">
          <span>{{ tasteReasons[axis.id][0] }} · {{ confidence[axis.confidence] }} · сцен {{ axis.scenes }} · источников {{ axis.sources }}{{ axis.axis === 'defect' ? ' · дефект результата' : '' }}</span>
          <button v-if="axis.axis !== 'defect'" class="link" :disabled="busy" @click="load({action:'signal',id:axis.id,excluded:!axis.excluded})">{{ axis.excluded ? 'Вернуть' : 'Исключить' }}</button>
        </div>
        <div v-for="pref in view.profile.explicit" :key="pref.id" class="item">
          <textarea v-model="personal[pref.id]" aria-label="Личное предпочтение" maxlength="140" />
          <div class="line">
            <button class="link" :disabled="busy || !personal[pref.id]?.trim()" @click="load({action:'preference',id:pref.id,text:personal[pref.id]})">Сохранить</button>
            <button class="link" :disabled="busy" @click="load({action:'preference',id:pref.id,text:''})">Удалить</button>
          </div>
        </div>
        <form v-if="view.profile.explicit.length < 5" @submit.prevent="addPreference">
          <label>Личное предпочтение<textarea v-model="newPreference" maxlength="140" rows="2" placeholder="Например, люблю выразительные профили и мягкий контровой свет" /></label>
          <button class="link" :disabled="busy || !newPreference.trim()">Добавить</button>
        </form>
      </details>
      <TasteExperimentImport />
      <details @toggle="($event.target as HTMLDetailsElement).open && !busy && load()">
        <summary>Архив профиля 1.0 · выводов {{ view.findings.length }}</summary>
        <p class="muted small">Всего коллекций {{ view.stats.collections }} · с обратной связью {{ view.stats.withFeedback }} · с основаниями {{ view.stats.withReasons }}</p>
        <p class="muted small">Новых или обновлённых отзывов {{ view.stats.pending }} · снято {{ view.stats.removed }} · изменений Best и Arena {{ view.stats.pendingChoices }}</p>
        <p v-if="view.invalid.length">Пропущено из-за изменения или удаления источников · {{ view.invalid.length }} ({{ view.invalid.join(", ") }})</p>
        <p class="muted small">{{ view.stats.likes }} Like · {{ view.stats.dislikes }} Dislike · {{ view.stats.stars }} со звёздами · {{ view.stats.notes }} заметок · {{ view.stats.best }} лучших вариантов · {{ view.stats.arena }} пар Arena</p>
        <p v-if="view.createdAt">{{ view.mode === 'local' ? 'Локальные теги' : 'Анализ Codex' }} · {{ new Date(view.createdAt).toLocaleString('ru') }}</p>
        <div class="line">
          <button class="link" :disabled="busy" @click="load({ action: 'local' })">Собрать по тегам локально</button>
          <button class="link" :disabled="busy" @click="rebuild">Пересобрать с анализом комментариев в Codex</button>
        </div>
        <p class="muted small">Локальная сборка оставляет заметки для ручной проверки. Каждая сборка заменяет предыдущую. Исправления привязаны к ключам выводов.</p>
        <p v-if="view.unmatched.length" role="alert">Сохранённые правки без совпадений в этой версии. Проверьте новые формулировки перед применением · {{ view.unmatched.join(", ") }}</p>
        <details v-if="view.preview">
          <summary>{{ view.enabled ? 'Текст для следующего запроса' : 'Текст при включении' }}</summary>
          <pre>{{ view.preview }}</pre>
        </details>
        <p v-else>Пока нечего передавать.</p>
        <details v-for="f in view.findings" :key="f.key" class="item">
          <summary>
            <small>{{ f.omission || (view.enabled ? 'В сводке' : 'При включении') }} · {{ kind[f.kind] }} · {{ f.confidence }} · {{ f.groups }} колл. · {{ f.latest?.slice(0,10) }} {{ f.model }}</small>
            {{ f.edit?.text || f.text }}<template v-if="f.key.startsWith('note-')"> · {{ view.sources[f.support[0]]?.note }}</template>
          </summary>
          <p v-if="f.edit?.text">Исходный вывод — {{ f.text }}</p>
          <div class="examples">
          <p v-for="i in f.support" :key="i" class="small">+ {{ example(i) }}</p>
          <p v-for="i in f.counter" :key="'c'+i" class="small">− {{ example(i) }}</p>
          </div>
          <textarea v-model="drafts[f.key]" maxlength="300" aria-label="Исправленный вывод" placeholder="Ваша формулировка для сводки. Очистите для сброса." />
          <div class="line">
            <button class="link" :disabled="busy" @click="edit(f.key, !!f.edit?.excluded)">Сохранить</button>
            <button class="link" :disabled="busy" @click="edit(f.key, !f.edit?.excluded)">{{ f.edit?.excluded ? 'Вернуть' : 'Исключить' }}</button>
          </div>
        </details>
      </details>
    </template>
  </section>
</template>

<style scoped>
.taste { padding: 16px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
h3 { font-size: 15px; }
.line { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin:8px 0; }
details { margin-top:10px; }
summary { cursor:pointer; }
.item { padding:12px; background:var(--panel-2); border:1px solid var(--line); border-radius:10px; }
.examples { max-height: 180px; overflow: auto; }
small { color:var(--accent-2); display:block; margin-bottom:5px; }
textarea { width:100%; margin-top:10px; }
p,pre { margin:8px 0; white-space:pre-wrap; }
pre { font-size:12px; }
</style>
