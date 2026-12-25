<script setup lang="ts">
import { onMounted, ref } from "vue";
import { tasteImportRequest, type TasteImport } from "../api";

const options = {
  ns050: "after-midnight.json",
  ns050b: "last-day-of-summer.json",
  ns050c: "four-portraits.json",
};
const experiment = ref<keyof typeof options>("ns050");
const view = ref<TasteImport>();
const pending = ref<{ filename: string; votes: unknown; experiment: keyof typeof options }>();
const busy = ref(false);
const error = ref("");

async function request(action?: object) {
  busy.value = true;
  error.value = "";
  try {
    view.value = await tasteImportRequest(action);
    return true;
  } catch (e) {
    error.value = (e as Error).message;
    return false;
  } finally { busy.value = false; }
}

onMounted(() => request());
async function inspect(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  pending.value = undefined;
  if (view.value) delete view.value.candidate;
  if (!file) return;
  try {
    if (file.size > 500_000) throw new Error("Экспорт превышает 500 КБ");
    const payload = { filename: file.name, votes: JSON.parse((await file.text()).replace(/^\uFEFF/, "")), experiment: experiment.value };
    if (await request({ ...payload, action: "preview" })) pending.value = payload;
  } catch { error.value = "Проверьте размер и формат JSON."; }
}

async function commit() {
  if (pending.value && await request({ ...pending.value, action: "stage" })) pending.value = undefined;
}

function change() {
  pending.value = undefined;
  if (view.value) delete view.value.candidate;
}
</script>

<template>
  <details class="imports">
    <summary>Экспериментальные оценки</summary>
    <p>Импорт хранится отдельно от рабочего профиля. Выберите экспорт после голосования.</p>
    <label>Эксперимент
      <select v-model="experiment" :disabled="busy" @change="change">
        <option v-for="(_, id) in options" :key="id" :value="id">{{ id.toUpperCase() }}</option>
      </select>
    </label>
    <label>Файл {{ options[experiment] }}
      <input type="file" accept=".json,application/json" :disabled="busy" @change="inspect" />
    </label>
    <p v-if="error" class="note warn" role="alert">{{ error }}</p>
    <template v-if="pending && view?.candidate">
      <p>Проверено {{ view.candidate.profile.counts.images }} работ. С оценкой {{ view.candidate.profile.counts.rated }}, для X {{ view.candidate.profile.counts.publish }}.</p>
      <details>
        <summary>Предпросмотр оценок и комментариев</summary>
        <ul>
          <li v-for="row in view.candidate.datasets[0]?.rows" :key="row.number">
            {{ row.number }} · {{ row.rating === null ? 'оценка пропущена' : row.rating + ' ★' }} · {{ row.publish ? 'для X' : 'без отметки X' }}
            <template v-if="row.comment"> · {{ row.comment }}</template>
          </li>
        </ul>
      </details>
      <button class="link" :disabled="busy" @click="commit">Сохранить в изолированное хранилище</button>
    </template>
    <template v-if="view?.datasets.length">
      <h4>Предварительный профиль</h4>
      <p>Работ {{ view.profile.counts.images }} · оценено {{ view.profile.counts.rated }} · для X {{ view.profile.counts.publish }} · с замечаниями к рендеру {{ view.profile.counts.defects }}</p>
      <p v-if="!view.profile.selected.length">Подтверждённых рекомендаций для планирования пока нет.</p>
      <ul v-else>
        <li v-for="axis in view.profile.axes.filter(a => view?.profile.selected.includes(a.id))" :key="axis.id">{{ axis.label }} · сцен {{ axis.scenes }}</li>
      </ul>
      <div v-for="item in view.datasets" :key="item.experiment" class="entry">
        <span>{{ item.experiment.toUpperCase() }} · {{ item.rows.length }} работ</span>
        <button class="link" :disabled="busy" @click="request({action:'rollback', experiment:item.experiment})">Откатить импорт</button>
      </div>
    </template>
  </details>
</template>

<style scoped>
.imports { margin-top: 16px; }
summary { cursor: pointer; }
label { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0; color: var(--text-2); }
p, ul { margin: 10px 0; }
ul { padding-left: 20px; max-height: 230px; overflow: auto; }
.entry { display: flex; align-items: center; gap: 12px; }
</style>
