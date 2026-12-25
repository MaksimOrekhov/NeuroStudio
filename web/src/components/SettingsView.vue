<script setup lang="ts">
import { ref } from "vue";
import { AUTO_MIX_MODELS } from "../../../src/imageModels";
import { FRAME_CHOICES, VARIATION_CHOICES, modelName, modelById } from "../models";
import { app, applyPlannerDefaults, form, planner, resetSettings, ui } from "../store";
import AdvancedSettings from "./AdvancedSettings.vue";
import PublishingSettings from "./PublishingSettings.vue";

const sections = {
  generation: "Генерация",
  models: "Модели изображений",
  codex: "Codex",
  personal: "Персонализация",
  publishing: "Публикация",
  experimental: "Экспериментальные возможности",
};
const section = ref<keyof typeof sections>("generation");

function restore() {
  if (confirm("Вернуть настройки по умолчанию, включая Codex и Prompt Evolution? Профиль вкуса, оценки и история сохранятся.")) resetSettings();
}
</script>

<template>
  <div class="settings">
    <h1>Настройки</h1>
    <div class="layout">
      <nav aria-label="Разделы настроек">
        <button v-for="(label, id) in sections" :key="id" :aria-current="id === section ? 'true' : undefined" @click="section = id">{{ label }}</button>
        <select v-model="section" aria-label="Раздел настроек">
          <option v-for="(label, id) in sections" :key="id" :value="id">{{ label }}</option>
        </select>
      </nav>
      <div>
        <section class="panel" aria-labelledby="section-title">
          <h2 id="section-title">{{ sections[section] }}</h2>
          <div v-if="section === 'generation'" class="generation">
            <template v-if="app.status?.director !== 'classic'">
              <label>Планирование
                <select v-model="planner.mode" class="resolution">
                  <option value="enhanced">Enhanced Creative Freedom</option>
                  <option value="freedom">Creative Freedom</option>
                </select>
              </label>
              <label>Art Direction
                <select v-model="planner.artDirection" class="resolution">
                  <option value="character">Character Focus</option>
                  <option value="cinematic">Cinematic</option>
                  <option value="auto">Auto</option>
                </select>
              </label>
              <button class="link" @click="applyPlannerDefaults">Применить рекомендации Enhanced</button>
              <small>Character Focus, Auto Mix и библиотека. Без обязательного запроса, Evolution, автопоз и Depth. Память и профиль сохраняются.</small>
              <template v-if="planner.mode === 'enhanced'">
                <label>Anima Reference Library
                  <input type="checkbox" v-model="planner.referenceLibrary" />
                </label>
                <label>Обязательное использование Anima Skills
                  <input type="checkbox" v-model="planner.requireReference" />
                </label>
                <small>Обычно Codex выбирает материалы сам. При включении семь разделов передаются планировщику до запуска. Иначе генерация остановится.</small>
              </template>
              <label>Creative Memory
                <input type="checkbox" v-model="planner.memory" />
              </label>
            </template>
            <label>Кадров в коллекции
              <select id="frames" v-model="form.frames">
                <option v-for="n in FRAME_CHOICES" :key="n" :value="n">{{ n }}</option>
              </select>
            </label>
            <label>Вариантов каждого кадра
              <select id="variations" v-model="form.variations">
                <option v-for="n in VARIATION_CHOICES" :key="n" :value="n">{{ n }}</option>
              </select>
            </label>
            <label>Разрешение
              <select class="resolution" v-model="form.resolutionProfile">
                <option value="standard">Standard</option>
                <option value="wallpaper">Wallpaper · 1440 × 2560</option>
              </select>
            </label>
          </div>
          <div v-else-if="section === 'models'" class="models">
            <label>
              <input v-model="form.modelMode" type="radio" name="model" value="auto" />
              <span>Обе модели <small>{{ AUTO_MIX_MODELS.map(id => modelName(id)).join(" + ") }}</small></span>
            </label>
            <label v-for="id in AUTO_MIX_MODELS" :key="id">
              <input v-model="form.modelMode" type="radio" name="model" :value="'only:' + id" />
              Только {{ modelName(id) }} <i class="dot" :style="{ background: modelById(id)?.color }" />
            </label>
          </div>
          <PublishingSettings v-else-if="section === 'publishing'" />
          <AdvancedSettings v-else :section="section" />
        </section>
        <footer v-if="section !== 'publishing'">
          <span v-if="ui.storageError" class="note warn" role="alert">Браузер не смог сохранить настройки.</span>
          <span v-else>Изменения сохраняются автоматически</span>
          <button class="link" @click="restore">Вернуть настройки по умолчанию</button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings { max-width: 1080px; margin: auto; }
.layout { display: grid; grid-template-columns: 252px minmax(0, 1fr); gap: 32px; }
nav { display: flex; flex-direction: column; gap: 4px; }
nav select { display: none; }
nav button { border: 0; background: none; text-align: left; padding: 12px 16px; border-radius: 10px; color: var(--text-2); }
nav button:hover { background: var(--panel-3); }
nav button[aria-current] { background: #31294a; color: #d3c7ff; font-weight: 600; }
.panel { background: #161720; border: 1px solid #323440; border-radius: 18px; padding: clamp(16px, 3vw, 28px); overflow-wrap: anywhere; }
h2 { font-size: 20px; letter-spacing: -.4px; padding-bottom: 16px; border-bottom: 1px solid #31323e; }
.generation label, footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.generation label { padding-top: 20px; flex-wrap: wrap; }
.generation .link { margin: 14px 0 4px; }
.generation small { display: block; }
.generation select.resolution { width: auto; max-width: 100%; }
.generation select { width: 96px; flex: none; }
.panel :deep(select), nav select { background: #21222e; min-height: 42px; }
.panel :deep(.field > span), .panel :deep(.muted), footer, small { color: #acaec1; font-size: 13px; }
.models { display: grid; gap: 10px; margin-top: 20px; }
.models label { display: flex; align-items: center; gap: 12px; border-radius: 10px; padding: 14px; cursor: pointer; border: 1px solid #393a49; }
.models label:hover, .models label:has(:checked) { border-color: #a998ff; }
.models label:has(:checked) { background: #28233d; }
.models input { accent-color: #b4a2ff; height: 17px; width: 17px; flex: none; margin: 0; }
small { display: block; }
footer { margin-top: 16px; flex-wrap: wrap; }
@media (max-width: 820px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  nav button { display: none; }
  nav select { display: block; }
  .generation select { width: 68px; }
  .panel :deep(.btn) { white-space: normal; }
}
</style>
