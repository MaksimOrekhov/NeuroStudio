<script setup lang="ts">
import { resolutions } from "../../../src/resolution";
import { sceneryHint } from "../../../src/contentMode";
import { computed, onMounted, toRef } from "vue";
import { AUTO_MIX_MODELS } from "../../../src/imageModels";
import { modelName, modelById } from "../models";
import { app, go, order, applyPlannerDefaults, form, planner, resetSettings, ui } from "../store";
import AdvancedSettings from "./AdvancedSettings.vue";
import PublishingSettings from "./PublishingSettings.vue";

const scenery = computed(()=>form.contentMode==="scenery");
const sections = {
  generation: "Генерация",
  models: "Модели изображений",
  codex: "Codex",
  personal: "Персонализация",
  publishing: "Публикация",
  experimental: "Экспериментальные возможности",
};
const section = toRef(ui,"settingsSection");
onMounted(() => {
  const target = section.value === "experimental" && ui.openScene !== null
    ? document.querySelector<HTMLElement>("#scene-comp-"+ui.openScene+" select") : document.getElementById("section-title");
  target?.focus({preventScroll:true});
  if (target?.tagName === "SELECT") target.scrollIntoView({block:"center"});
});

function restore() {
  if (confirm("Вернуть настройки по умолчанию, включая Codex и Prompt Evolution? Профиль вкуса, оценки и история сохранятся.")) resetSettings();
}
</script>

<template>
  <div class="settings">
    <div class="topline"><h1>Настройки</h1><button class="link" @click="go('create')">← К созданию</button></div>
    <div class="layout">
      <nav aria-label="Разделы настроек">
        <button v-for="(label, id) in sections" :key="id" :aria-current="id === section ? 'true' : undefined" @click="section = id">{{ label }}</button>
        <select v-model="section" aria-label="Раздел настроек">
          <option v-for="(label, id) in sections" :key="id" :value="id">{{ label }}</option>
        </select>
      </nav>
      <div>
        <section class="panel" aria-labelledby="section-title">
          <h2 tabindex="-1" id="section-title">{{ sections[section] }}</h2>
          <div v-if="section === 'generation'" class="generation">
            <label>Размер
              <select v-model="form.resolutionProfile" class="resolution">
                <option v-for="({ name, width, height }, id) in resolutions" :key="id" :value="id">{{ name }} · {{ width }} × {{ height }}</option>
              </select>
            </label>
            <p class="intro">Кадры и варианты <button class="link" @click="go('create')">на экране создания</button>.</p>
            <template v-if="scenery || app.status?.director !== 'classic'">
              <label>Планирование
                <select v-model="planner.mode" class="resolution">
                  <option value="enhanced">Enhanced Creative Freedom</option>
                  <option value="freedom">Creative Freedom</option>
                </select>
              </label>
              <small>{{ planner.mode === "enhanced" ? "Enhanced добавляет материалы Anima и больше контекста. Подходит для сложной сцены." : "Creative Freedom подходит для повседневных серий. Codex сам выбирает детали в рамках темы." }}</small>
              <label>Art Direction
                <select v-if="scenery" v-model="form.sceneryDirection" class="resolution"><option value="auto">Auto</option><option value="cinematic">Cinematic</option></select>
                <select v-else v-model="planner.artDirection" class="resolution">
                  <option value="character">Character Focus</option>
                  <option value="cinematic">Cinematic</option>
                  <option value="auto">Auto</option>
                </select>
              </label>
              <small v-if="scenery">Auto оставляет выбор за Codex. Cinematic подчёркивает свет, масштаб и глубину. {{ sceneryHint }}</small>
              <small v-else>{{ planner.artDirection === "character" ? "Character Focus выделяет героиню, её образ и выражение лица." : planner.artDirection === "cinematic" ? "Cinematic даёт больше места окружению, движению и сюжету." : "Авто оставляет выбор направления за Codex." }}</small>
              <details v-if="scenery && planner.mode==='enhanced'"><summary>Материалы Anima для локаций</summary>
                <label>Примеры окружения, света и перспективы<input type="checkbox" v-model="planner.referenceLibrary" :disabled="planner.requireReference" /></label>
                <label>Обязательные материалы Anima<input type="checkbox" v-model="planner.requireReference" /></label>
                <small>При обязательном использовании подборка включается независимо от переключателя примеров.</small>
              </details>
              <details v-else-if="!scenery"><summary>Материалы Anima и рекомендации</summary>
              <button class="link" @click="applyPlannerDefaults">Применить рекомендации Creative Freedom</button>
              <small>Включит Creative Freedom, Character Focus и обе модели. Отключит обязательные Skills, Prompt Evolution, каталог поз и Depth. Память и профиль сохранятся.</small>
              <template v-if="planner.mode === 'enhanced'">
                <label>Anima Reference Library
                  <input type="checkbox" v-model="planner.referenceLibrary" />
                </label>
                <small>Подборка примеров для планировщика. Включите, если нужны идеи для деталей.</small>
                <label>Обязательное использование Anima Skills
                  <input type="checkbox" v-model="planner.requireReference" />
                </label>
                <small>Обычно Codex выбирает материалы сам. При включении семь разделов передаются планировщику до запуска. Иначе генерация остановится.</small>
              </template>
              <small v-else>Библиотека примеров и обязательные Skills доступны только в Enhanced. Сохранённый выбор не изменится.</small>
              </details>
              <label>Creative Memory
                <input type="checkbox" v-model="planner.memory" />
              </label>
              <small v-if="scenery">Учитывает только недавние серии локаций без частных заказов.</small>
              <small v-else>Подсказывает, что уже встречалось в недавних сериях. В обычном режиме с темой используется только для тематической серии. В заказе учитывает только ракурсы и позы.</small>
            </template>
            <p v-else class="intro">На сервере выбран Classic. Сохранённые настройки Creative Freedom временно не применяются.</p>
          </div>
          <div v-else-if="section === 'models'" class="models">
            <p class="intro">{{ order.active ? "Для заказа модель выбирается на экране создания. Смена общего выбора также обновит модель черновика." : "Авто распределяет кадры между моделями. Для одинакового стиля на всей серии выберите одну модель." }}</p>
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
          <p v-else-if="scenery && (section==='personal' || section==='experimental')" class="intro">{{ sceneryHint }}</p>
          <AdvancedSettings v-else :section="section" />
        </section>
        <footer v-if="section !== 'publishing'">
          <span v-if="ui.storageError" class="note warn" role="alert">Браузер не смог сохранить настройки.</span>
          <span v-else>Сохраняется для следующих запусков. Текущий запуск не изменится.</span>
          <button class="link" @click="restore">Вернуть настройки по умолчанию</button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.topline { display:flex; align-items:baseline; justify-content:space-between; }
.intro, details { margin-top:16px; }
.intro { color:var(--text-2); }
summary { color:var(--accent-2); cursor:pointer; }
.generation small { margin-top:6px; max-width:64ch; line-height:1.55; }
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
.generation details .link { display:block; margin:14px 0 4px; }
.generation small { display: block; }
.generation select.resolution { width: auto; max-width: 100%; }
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
  .panel :deep(.btn) { white-space: normal; }
}
</style>
