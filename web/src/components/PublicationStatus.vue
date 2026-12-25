<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from "vue";
import {observeQueue} from "../pilot"
import { stages, pullRequestUrl, type Progress } from "../../../src/publication";
const props = defineProps<{ draftId?: string }>();
defineEmits<{ open: [string] }>();
const rows = ref<Progress[]>([]),
  error = ref(""),
  busy = ref(false),
  copied = ref("");
const shown = computed(() =>
  props.draftId ? rows.value.filter((j) => j.draftId === props.draftId).slice(0, 1) : rows.value,
);
let failures = 0,
  timer: number,
  closed = false,
  seq = 0;
async function refresh(action = "list", id?: string) {
  if (busy.value) return;
  const token = ++seq;
  window.clearTimeout(timer);
  busy.value = action !== "list";
  try {
    const res = await fetch("/api/publications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, id }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (token !== seq) return;
    if (!res.ok) {
      error.value = data.message;
      return;
    }
    rows.value = data;
    observeQueue(rows.value);
    error.value = "";
    failures = 0;
    if (action !== "list") window.dispatchEvent(new Event("publication"));
  } catch {
    failures++;
    error.value = "Нет связи с очередью выпусков.";
  } finally {
    if (token === seq) {
      busy.value = false;
      if (!closed && failures < 5 && rows.value.some((j) => active(j)))
        timer = window.setTimeout(() => refresh(), 3000);
    }
  }
}
function active(j: Progress) {
  return !["failed", "live", "cancelled", "review"].includes(j.stage);
}
function listen() {
  if (!busy.value) refresh();
}
onMounted(() => {
  listen();
  window.addEventListener("publication", listen);
  window.addEventListener("focus", listen);
});
onUnmounted(() => {
  closed = true;
  window.clearTimeout(timer);
  window.removeEventListener("publication", listen);
  window.removeEventListener("focus", listen);
});
async function copy(url: string) {
  try {
    await navigator.clipboard.writeText(url);
    copied.value = url;
  } catch {
    error.value = "Разрешите доступ к буферу обмена или скопируйте адрес ссылки.";
  }
}
</script>
<template>
  <div v-if="error || shown.length" class="publications">
    <p v-if="error" role="alert">{{ error }} <button class="link" @click="listen">Обновить</button></p>
    <article v-for="j in shown" :key="j.id">
      <div>
        <b>{{ j.title }}</b> · {{ j.mode === "auto" ? "Запрошено автослияние" : "Ручное слияние" }}
      </div>
      <strong role="status">{{ stages[j.stage] }}</strong>
      <span v-if="j.ci">{{ j.ci }}</span><span v-if="j.deployment">{{ j.deployment }}</span>
      <span v-if="j.message" class="warn">{{ j.message }}</span>
      <a
        v-if="j.pr"
        :data-operation="j.id"
        :data-draft="j.draftId"
        :href="pullRequestUrl(j.pr)"
        target="_blank"
        rel="noreferrer"
        >Открыть PR ↗</a
      >
      <button v-if="j.stage === 'failed'" class="btn sm" :disabled="busy" @click="refresh('retry', j.id)">
        Повторить проверку
      </button>
      <button
        v-if="!j.merged && (active(j) || j.stage === 'failed')"
        class="btn sm"
        :disabled="busy"
        @click="refresh('cancel', j.id)"
      >
        {{ j.exposed ? "Остановить автоматизацию" : "Отменить" }}
      </button>
      <button
        v-if="!active(j) && j.stage !== 'failed' && j.stage !== 'live'"
        class="link"
        @click="$emit('open', j.draftId)"
      >
        В редактор
      </button>
      <template v-if="j.stage === 'live'">
        <div v-for="(url, i) in j.links" :key="url">
          <a :href="url" target="_blank" rel="noreferrer">{{ i ? "Работа " + i : "Коллекция" }} ↗</a>
          <button class="link" @click="copy(url)">{{ copied === url ? "Скопировано" : "Копировать" }}</button>
        </div>
      </template>
    </article>
  </div>
</template>
<style scoped>
.publications {
  max-height: 32vh;
  overflow: auto;
  flex: none;
}
article {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 14px 20px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 14px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
strong,
a {
  color: var(--accent-2);
}
span {
  color: var(--text-2);
}
a {
  margin-right: 8px;
}
</style>
