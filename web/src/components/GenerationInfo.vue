<script setup lang="ts">
import { computed } from "vue";
import { COMPOSITION_FIELDS } from "../../../src/composition";
import type { Collection, Frame } from "../api";
import { formats } from "../formats";
import { modelById } from "../models";
import { pad2, scenesOf, summaryOf } from "../lib";
import { AUTO_RU, dateFullRu, effortRu, FIELD_RU, optionRu, secondsRu } from "../ru";
import { depthReasonRu } from "../store";

const props = defineProps<{ c: Collection; f: Frame }>();
const scenes = computed(() => scenesOf(props.c));
const codex = computed(() => {
  const m = props.c.codex;
  if (!m || (m.model === undefined && m.reasoningEffort === undefined)) return "Нет данных (коллекция создана до учёта этих настроек)";
  return `${m.model ?? "Модель по умолчанию"} · ${m.reasoningEffort ? `глубина: ${effortRu(m.reasoningEffort).toLowerCase()}` : "глубина по умолчанию"}`;
});
const modeText = computed(() => {
  const m = props.c.generation?.imageModels;
  if (!m) return "";
  return m.mode === "auto" ? "автоподбор" : m.mode === "only" ? "одна модель на все кадры" : "своя модель для каждого кадра";
});
const compLine = (i: number) => {
  const s = props.c.generation?.composition?.[i] ?? {};
  const parts = COMPOSITION_FIELDS.filter((f) => s[f]).map((f) => `${FIELD_RU[f]}: ${optionRu(f, s[f]!).toLowerCase()}`);
  return parts.length ? parts.join(" · ") : AUTO_RU;
};
const date = computed(() => dateFullRu(props.c.createdAt));

</script>
<template>
  <div class="info">
    <p class="muted small">Сохранённые данные коллекции. Для сверки с графом откройте «Что применилось».</p>
    <strong>Кадр {{ f.frame }} · Вариант {{ f.variant }} · {{ modelById(f.model)?.name ?? f.model }}</strong>
    <p>Seed {{ f.seed }}</p>
    <small v-if="f.repair" class="edited" :title="`«${f.repair.text}» · denoise ${f.repair.denoise} · область ${f.repair.region} px`">Исправление области · из варианта {{ f.sourceVariant }}</small>
    <small v-else-if="f.promptEdited" class="edited">Промпт изменён · из варианта {{ f.sourceVariant }}</small>
    <small v-else-if="f.sourceVariant" class="edited">Перегенерация варианта {{ f.sourceVariant }}</small>
    <p v-if="summaryOf(f)" class="sum">{{ summaryOf(f) }}</p>
    <p v-if="f.pose" class="pose" :title="f.pose.description ? `${f.pose.description} — поза, заложенная в промпт; изображение автоматически не проверяется` : 'Поза, заложенная в промпт; изображение автоматически не проверяется'">
      Поза по плану: {{ f.pose.label ?? (f.pose.id === "free" ? "своя (Codex)" : "из библиотеки") }}<template v-if="!f.pose.promptAsPlanned"> · промпт изменён после планирования</template>
    </p>
    <p v-if="f.conditioning?.mode === 'depth'" class="pose depth" :title="`Карта ${f.conditioning.mapId} · SHA-256 ${f.conditioning.mapSha256.slice(0, 12)}… · адаптер ${f.conditioning.adapter.file} (проверено только наличие в ComfyUI) · strength ${f.conditioning.strength}, ${f.conditioning.startPercent}–${f.conditioning.endPercent}. Карта задаёт силуэт; соответствие позы на изображении автоматически не проверяется.`">
      Depth-карта применена: {{ f.conditioning.mapId }}<template v-if="f.conditioning.userDecision === 'keep'"> · сохранена при перегенерации</template><template v-if="f.conditioning.conflict"> · промпт расходится с картой</template>
    </p>
    <p v-else-if="f.conditioning?.mode === 'text' && 'depthRequested' in f.conditioning" class="pose" :title="f.conditioning.detail ?? ''">
      Depth не применён: {{ depthReasonRu(f.conditioning.reason) }}
    </p>
    <p v-else-if="f.conditioning?.mode === 'text' && 'droppedFrom' in f.conditioning" class="pose">Depth-карта {{ f.conditioning.droppedFrom.mapId }} отключена при перегенерации</p>

    <dl>
      <div><dt>Создана</dt><dd>{{ date }}</dd></div>
      <div v-if="c.collectionFormat"><dt>Формат</dt><dd>{{ formats[c.collectionFormat]?.name }}</dd></div>
      <div v-if="!c.privateSource"><dt>Тема</dt><dd :class="{ muted: !c.generation?.theme }">{{ c.generation ? (c.generation.theme ?? "Не задана — концепцию придумал Codex") : "Нет данных (коллекция создана до учёта настроек)" }}</dd></div>
      <div><dt>Генерация промптов</dt><dd>{{ codex }}</dd></div>
      <div><dt>Модели изображений</dt><dd>{{ modeText || "Нет данных" }}</dd></div>
      <div><dt>Затраченное время</dt><dd>Codex {{ secondsRu(c.codex?.seconds) }} · ComfyUI {{ secondsRu(c.comfySeconds) }}</dd></div>
      <div>
        <dt>Кадры</dt>
        <dd>
          <ol class="sl">
            <li v-for="(s, i) in scenes" :key="s.frame">
              <span class="dot" :style="{ background: modelById(s.model)?.color }" /> <b>{{ pad2(s.frame) }}</b> {{ modelById(s.model)?.name }}
              <span v-if="c.generation?.composition" class="muted">· {{ compLine(i) }}</span>
            </li>
          </ol>
        </dd>
      </div>
    </dl>
    <details v-if="c.shared || c.frames.some(f => f.heroine)">
      <summary>Замысел и героини по плану</summary>
      <p v-if="c.shared">{{ c.shared }}</p>
      <template v-for="s in scenes" :key="s.frame">
        <p v-if="s.variants[0]?.heroine"><b>Кадр {{ s.frame }}</b> · {{ s.variants[0].heroine }}</p>
      </template>
    </details>
    <details>
      <summary>Seed, prompt_id и Negative Prompt</summary>
      <table>
        <tbody>
          <tr v-for="f in c.frames" :key="`${f.frame}-${f.variant}`">
            <td>Кадр {{ pad2(f.frame) }} · вар. {{ f.variant }}</td>
            <td>{{ f.seed }}</td>
            <td class="pid">{{ f.promptId ?? "—" }}</td>
            <td>Negative Prompt · {{ !f.negativePrompt?.samplers ? "нет данных" : f.negativePrompt.textEnabled ? "с текстом" : "без текста" }}</td>
          </tr>
        </tbody>
      </table>
    </details>

  </div>
</template>
<style scoped>
.info { display: grid; gap: 10px; font-size: 14px; }
dl { margin: 0; display: flex; flex-direction: column; gap: 9px; }
dt { font-size: 12px; color: var(--muted); }
dd { margin: 0; font-size: 14px; }
.sl { margin: 2px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.sl li { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
details { font-size: 12px; }
summary { cursor: pointer; color: var(--accent-2); }
.pose { font-size: 12px; color: var(--muted); }
.pose.depth { color: var(--accent-2); }
table { width: 100%; border-collapse: collapse; margin-top: 6px; font-variant-numeric: tabular-nums; }
td { padding: 3px 4px; border-top: 1px solid var(--line); color: var(--text-2); }
.pid { word-break: break-all; color: var(--muted); }
</style>
