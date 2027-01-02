<script setup lang="ts">
import { sizeLabel } from "../../../src/resolution";
import { sceneryHint } from "../../../src/contentMode";
import { computed, ref, watch } from "vue";
import type { GenerationPreview } from "../../../src/generationPreview";
import { launch } from "../poses/state";
import { previewRun } from "../api";
import { compositionGuided } from "../request";
import { quality, app, editSettings, form, generationRequest, resetConstraints, running, ui } from "../store";
import { modelName, modelUsage, formula } from "../models";
import { formats } from "../formats";
import { directions, modes, memoryLabels, tasteLabels, evolutionLabels, negativeLabels, sceneText } from "../preview";

const preview = ref<GenerationPreview>();
const failed = ref(false);
const revision = ref(0);
watch([()=>({...generationRequest(),...(launch.value.control?{poseControl:launch.value.control,...(app.status?.features?.recovery && app.status.features.checks && quality.recovery!=="off"?{recovery:{...(quality.afterPass&&app.status.features.premium&&quality.premium&&quality.policy==="defer"&&quality.recovery!=="review"?{afterPass:true}:{}),mode:quality.recovery,attempts:quality.attempts,budget:quality.budget}}:{}),...(app.status?.features?.premium && quality.premium?{premium:true,enhancement:{profile:quality.profile,policy:quality.policy}}:{})}:{})}), revision, running], ([request], _, cleanup) => {
  const controller = new AbortController();
  const { signal } = controller;
  preview.value = undefined;
  failed.value = false;
  const timer = setTimeout(async () => {
    try {
      const result = await previewRun(request, signal);
      if (!signal.aborted) preview.value = result;
    } catch {
      if (!signal.aborted) failed.value = true;
    }
  }, 220);
  cleanup(() => {
    clearTimeout(timer);
    controller.abort();
  });
}, { immediate: true });

const scenery = computed(()=>preview.value?.contentMode==="scenery");
const sceneryProfile = computed(() => scenery.value && generationRequest().premium
  ? (quality.scenery === "gentle" ? "Gentle" : "Balanced") : "");
const composer = computed(() => !scenery.value && !preview.value?.custom && compositionGuided(form));
const highlights = computed(() => {
  const p = preview.value;
  if (!p) return [];
  return [
    ...modelUsage(p.frames.map(f => f.model)).map(({model, scenes}) => model.name + " × " + scenes.length),
    scenery.value && "Локации",
    sceneryProfile.value && ("Premium " + sceneryProfile.value + " · 1280×720 → 2560×1440"), modes[p.mode], p.direction && directions[p.direction],
    p.mode === "enhanced" && !p.library && "Без библиотеки Anima",
    p.requireReference && "Skills обязательны",
    p.memory === "off" && "Без памяти",
    p.taste !== "off" && "Профиль вкуса · " + tasteLabels[p.taste].toLowerCase(),
    p.evolution !== "off" && p.evolution !== "custom" && "Evolution · " + evolutionLabels[p.evolution].toLowerCase(),
    p.poses === "auto" && "Каталог поз",
    p.depth === "conditional" && "Depth по возможности",
    p.depth === "unavailable" && "Depth недоступен",
    composer.value && "Поля композиции",
    form.codexModel && "Codex · " + form.codexModel, form.codexEffort,
    p.frames.some(f => f.conflict) && "Есть конфликт в брифе",
  ].filter(Boolean);
});
function editBrief() {
  document.getElementById(preview.value?.custom ? "brief" : "theme")?.focus();
}
function changeFrame(index: number) {
  if (preview.value?.custom) editBrief();
  else editSettings("experimental", index);
}
</script>

<template>
  <div v-if="ui.storageError" class="note warn" role="alert">Браузер не смог сохранить настройки.</div>
  <details class="summary">
    <summary>
      <strong>Что будет применено</strong>
      <span class="highlights" role="status">{{ preview ? highlights.join(" · ") : failed ? "Сводка недоступна" : "Проверяем настройки…" }}</span>
    </summary>
    <button v-if="failed" type="button" class="link" @click="revision++">Повторить проверку</button>
    <template v-if="preview">
      <p>{{ formula(preview.collections, preview.frames.length, preview.variations) }} · {{ formats[preview.format].name }}
        <template v-if="preview.size"> · {{ sizeLabel(preview.size) }} пикс.<span v-if="sceneryProfile"> → 2560×1440 · Premium {{ sceneryProfile }}</span></template>
      </p>
      <p v-if="preview.explicitCast">Состав героинь из брифа имеет приоритет над форматом серии.</p>
      <p>Кадр — отдельная сцена. Варианты повторяют её с небольшими случайными различиями. {{ form.resolutionProfile === "wallpaper" ? "В обоях планировщик оставляет место для часов." : form.resolutionProfile === "desktop" ? "Планировщик учтёт значки слева и панель задач внизу, если в описании нет других пожеланий." : "" }}</p>
      <dl>
        <dt><button type="button" class="link" @click="editSettings('generation')">Планирование ↗</button></dt>
        <dd>{{ modes[preview.mode] }}<template v-if="preview.direction"> · Art Direction — {{ directions[preview.direction] }}</template>.
          <template v-if="scenery && preview.mode==='enhanced'">{{ preview.library || preview.requireReference ? "Материалы Anima для локаций включены." : "Без примеров Anima." }}</template>
          <template v-else-if="preview.mode === 'enhanced'">Примеры Anima {{ preview.library ? "включены" : "выключены" }}. Skills {{ preview.requireReference ? "обязательны" : "на выбор Codex" }}.</template>
          <template v-else>Настройки материалов Enhanced не применяются.</template>
        </dd>
        <dt><button type="button" class="link" @click="editSettings('generation')">Creative Memory ↗</button></dt>
        <dd>Недавние серии · {{ memoryLabels[preview.memory] }}</dd>
        <template v-if="scenery"><dt>Локации</dt><dd>{{ sceneryHint }}</dd></template>
        <template v-else>
        <dt><button type="button" class="link" @click="editSettings('personal')">Профиль вкуса ↗</button></dt>
        <dd>Личные предпочтения · {{ tasteLabels[preview.taste] }}</dd>
        <dt><button type="button" class="link" @click="editSettings('personal')">Prompt Evolution ↗</button></dt>
        <dd>Подсказки из оценок · {{ evolutionLabels[preview.evolution] }}</dd>
        <dt><button type="button" class="link" @click="editSettings('experimental')">Позы и Depth ↗</button></dt>
        <dd v-if="preview.custom">По брифу. Общие поля композиции, каталог поз и Depth не применяются.</dd>
        <dd v-else-if="launch.control || launch.error">Pose Studio · {{ launch.error || launch.control?.mode }}</dd>
        <dd v-else>{{ preview.poses === 'free' ? 'Поза на выбор Codex.' : 'Codex может взять позу из каталога или предложить свою.' }}
          {{ preview.depth === 'conditional' ? 'Depth возможен при наличии подходящей карты и поддержке ComfyUI.' :
             preview.depth === 'unavailable' ? 'Depth включён, нет подходящих проверенных карт.' :
             form.depthMode === 'auto' ? 'Depth сохранён, но требует каталога поз.' : 'Depth выключен.' }}</dd>
        </template>
        <dt>Negative Prompt</dt><dd>{{ negativeLabels[preview.negative] }}</dd>
        <dt><button type="button" class="link" @click="editSettings('codex')">Codex ↗</button></dt>
        <dd>{{ form.codexModel || 'Модель по умолчанию' }} · {{ form.codexEffort || 'Глубина по умолчанию' }}</dd>
      </dl>
      <button v-if="!preview.custom" type="button" class="link" @click="editSettings('models')">Модели изображений ↗</button>
      <button type="button" class="link brief" @click="editBrief">{{ preview.custom ? "К брифу" : "К теме" }} ↑</button>
      <p v-if="!preview.custom && !scenery">«Как в общих» наследует общее поле. «Авто» в кадре его отменяет. Явные указания в теме учитываются отдельно.</p>
      <div v-for="f in preview.frames" :key="f.frame" class="frame">
        <span v-if="scenery">Кадр {{ f.frame }}</span>
        <button v-else type="button" class="link" @click="changeFrame(f.frame - 1)">Кадр {{ f.frame }} ↗</button>
        <span>{{ modelName(f.model) }} · {{ scenery ? "Локация" : sceneText(f) }}<strong v-if="f.conflict"> · Уточните противоречие в брифе</strong></span>
      </div>
      <button v-if="preview.poses === 'auto' || composer" type="button" class="link" @click="resetConstraints">Сбросить ограничения</button>
      <p>Это условия планирования. Вид готового изображения может отличаться.</p>
    </template>
  </details>
</template>

<style scoped>
.summary { margin:20px 0; border-block:1px solid #343543; padding:14px 0; font-size:14px; line-height:1.5; color:var(--text-2); overflow-wrap:anywhere; }
summary { scroll-margin-top:82px; cursor:pointer; color:#d5c9ff; }
.highlights { display:block; color:#cbcbdc; padding-top:4px; }
dl, .frame { display:grid; grid-template-columns: minmax(140px, 26%) 1fr; gap:9px; margin:14px 0; }
dd { margin:0; }
p { margin:8px 0 0; }
.link { text-align:left; justify-self:start; align-self:start; }
.link + .brief { margin-left:18px; }
.frame { border-top:1px solid #343543; padding-top:10px; }
.frame strong { color:#ffcd95; }
@media (max-height:840px) { .summary { padding:9px 0; margin:12px 0; } }
@media (max-width:560px) { dl, .frame { grid-template-columns:1fr; } }
</style>
