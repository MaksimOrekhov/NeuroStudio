<script setup lang="ts">
import { onMounted, ref } from "vue";

interface Settings {
  repository: string;
  branch: string;
  paths: string[];
  path: string;
  currentSha?:string|null;
  last?: {
    at: string;
    node: string;
    message?: string;
    sha?: string;
    localCurrent?:boolean;
    desktop?: {message?:string; data?:{desktopVersion:number;provenance:string}};
    data?: { themes: string[]; colors: Record<string,string>; roles: string[]; format: string };
  };
}
const settings = ref<Settings>();
const path = ref("");
const busy = ref(false);
const error = ref("");

async function load(check = false) {
  busy.value = true;
  error.value = "";
  try {
    const response = await fetch("/api/publishing" + (check ? "/check" : "?fresh=1"), check ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: path.value }),
    } : {});
    const result = await response.json();
    if (!response.ok) error.value = result.message;
    else {
      settings.value = result;
      path.value = result.path;
    }
  } catch {
    error.value = "Сервер недоступен. Проверьте запуск NeuroStudio и повторите попытку.";
  } finally { busy.value = false; }
}
onMounted(() => load());
</script>

<template>
  <div class="bridge">
    <h3>NeuroDreamsVerse</h3>
    <template v-if="settings">
      <label>Локальная папка проекта
        <select v-model="path" :disabled="busy" @change="error = ''">
          <option v-for="p in settings.paths" :key="p">{{ p }}</option>
        </select>
      </label>
      <div class="target">{{ settings.repository }} <code>{{ settings.branch }}</code></div>
      <div class="actions">
        <button class="btn primary" :disabled="busy" @click="load(true)">{{ busy ? "Проверяем…" : "Проверить подключение" }}</button>
        <span class="muted">Папка сохраняется при проверке</span>
      </div>
      <div aria-live="polite">
        <p v-if="busy">Готовим отдельную рабочую папку. Это может занять несколько минут.</p>
        <template v-else-if="settings.last && path === settings.path">
          <p v-if="settings.currentSha===null" class="warn">Не удалось сверить main. Ниже последняя проверка.</p>
          <p v-else-if="settings.currentSha && settings.currentSha!==settings.last.sha" class="warn">main изменилась до {{settings.currentSha.slice(0,8)}}. Обновите подключение.</p>
          <p v-else-if="settings.last.sha" class="ok">Подключение актуально для main</p>
          <p>Mobile Publishing · CLI v1</p>
          <strong :class="settings.last.data ? 'ok' : 'warn'">{{ settings.last.data ? "Подключено" : "Нет подключения" }}</strong>
          <span class="muted"> · {{ new Date(settings.last.at).toLocaleString("ru-RU") }} · Node {{ settings.last.node }}</span>
          <p v-if="settings.last.message">{{ settings.last.message }}</p>
          <template v-else-if="settings.last.data">
            <p class="muted">{{ settings.last.data.themes.length }} тем · {{ Object.keys(settings.last.data.colors).length }} цветов · {{ settings.last.data.format }} · {{ settings.last.data.roles.join(" / ") }}</p>
          </template>
          <p>Desktop Publishing · CLI v1</p>
          <strong v-if="settings.last.desktop?.data" class="ok">Подключено · Desktop v{{ settings.last.desktop.data.desktopVersion }} · {{ settings.last.desktop.data.provenance }}</strong>
          <span v-else class="warn">{{ settings.last.desktop?.message || settings.last.message || "Обновите подключение для проверки Desktop" }}</span>
          <p v-if="settings.last.sha" class="muted">Проверенная main · {{ settings.last.sha.slice(0,8) }} · {{ settings.last.localCurrent===false ? "локальная копия отстаёт, используется изолированная main" : "на момент проверки" }}</p>
        </template>
        <span v-else class="muted">Подключение ещё не проверялось</span>
      </div>
    </template>
    <p v-if="error" class="warn" role="alert">{{ error }}</p>
    <button v-if="!settings && !busy" class="link" @click="load()">Повторить</button>
  </div>
</template>

<style scoped>
.bridge { display: grid; gap: 20px; margin-top: 20px; }
h3 { font-size: 17px; margin: 0; }
label { display: grid; gap: 8px; min-width: 0; }
select { width: 100%; min-width: 0; }
.actions, .target { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
code { background: #31294a; color: #d3c7ff; padding: 3px 9px; border-radius: 6px; }
.ok { color: #84dab5; }
p { margin: 8px 0 0; }
</style>
