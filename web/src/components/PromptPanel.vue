<script setup lang="ts">
import { sizeLabel } from "../../../src/resolution";
import { computed, ref, watch } from "vue";
import type { Evidence, VariantDetails } from "../../../src/variantDetails";
import { DEPTH_REASON_RU } from "../../../src/depth";
import { getVariantDetails, type Frame } from "../api";
import { directions, modes, negativeLabels } from "../preview";
import { modelName } from "../models";
import { formats } from "../formats";

const props = defineProps<{ id: string; f: Frame; scenery?: boolean }>();
const data = ref<VariantDetails>();
const error = ref(false);
const result = ref("");
const missing = "Нет данных";
const conflicts = {
  identity:"запись другого варианта", positive:"Positive Prompt", negative:"Negative Prompt", model:"модель",
  seed:"seed", size:"разрешение", depth:"Depth", pose:"поза", planning:"планирование", origin:"история повтора",
};
const origin = { graph:"граф", variant:"запись варианта", collection:"коллекция", run:"запуск" };
const usage = (used?: boolean) => used === undefined ? missing : used ? "Да" : "Нет";
function label<T>(info: Evidence<T> | undefined, show: (value: T) => string) {
  if (!info) return missing;
  return info.from === "graph" ? show(info.value) : show(info.value) + " (" + origin[info.from] + ")";
}

watch([() => props.id, () => props.f.frame, () => props.f.variant], async ([id,frame,variant], _, cleanup) => {
  const controller = new AbortController();
  cleanup(() => controller.abort());
  data.value = undefined;
  result.value = "";
  error.value = false;
  try {
    const current = await getVariantDetails(id,frame,variant,controller.signal);
    if (controller.signal.aborted) return;
    if (current.frame !== frame || current.variant !== variant) throw new Error();
    data.value = current;
  } catch {
    if (!controller.signal.aborted) error.value = true;
  }
}, { immediate:true });

const prompts = computed(() => [
  { title:"Positive Prompt", text:data.value?.positive?.value, source:data.value?.positive && origin[data.value.positive.from] },
  { title:"Negative Prompt", text:data.value?.negative?.text, source:data.value?.negative && negativeLabels[data.value.negative.source] },
]);
async function copy(i: number) {
  const current = data.value;
  const {title,text} = prompts.value[i];
  if (!current || text === undefined) return;
  try {
    await navigator.clipboard.writeText(text);
    if (current === data.value) result.value = title + " скопирован";
  } catch {
    if (current === data.value) result.value = "Нет доступа к буферу. Выделите текст и скопируйте вручную.";
  }
}
</script>

<template>
  <p v-if="error" class="note warn">Не удалось загрузить сведения о варианте.</p>
  <section v-else-if="data" class="applied">
    <strong v-if="scenery">Локации · </strong><strong>{{ label(data.model, id => modelName(id)) }}</strong>
    <small v-if="data.model?.from === 'graph' && data.size?.from === 'graph' && data.seed?.from === 'graph'" class="badge">Из графа</small>
    <p class="meta">Seed {{ label(data.seed, String) }} · {{ label(data.size, s => sizeLabel(s) + " пикс.") }}</p>
    <p v-if="data.repair">Исправление области · исходный вариант {{ data.sourceVariant ?? missing }}</p>
    <p v-else-if="data.sourceVariant">Повтор варианта {{ data.sourceVariant }} ·
      <template v-if="data.inheritedEdit">Positive унаследован после правки в варианте {{ data.inheritedEdit }}</template>
      <template v-else>{{ data.edited === true ? "Positive изменён вручную" : data.edited === false ? "Positive без новых правок" : "Нет данных о правке Positive" }}</template>
    </p>
    <p v-else-if="data.edited">Positive изменён вручную</p>
    <p v-if="data.conflicts.length" class="note warn">Расхождение данных — {{ data.conflicts.map(k=>conflicts[k]).join(", ") }}. Приоритет у сохранённого графа.</p>
    <div v-for="(p,i) in prompts" :key="p.title" class="prompt">
      <details :open="i===0">
        <summary>{{ p.title }}<small>{{ p.source || missing }}</small></summary>
        <pre v-if="p.text !== undefined" tabindex="0" lang="en">{{ p.text || "Пустая строка" }}</pre>
      </details>
      <button class="btn sm" :disabled="p.text === undefined" :aria-label="'Копировать '+p.title" @click="copy(i)">Копировать</button>
    </div>
    <small role="status">{{ result }}</small>
    <details v-if="data.repeat" class="next">
      <summary>При повторе Negative Prompt изменится · {{ negativeLabels[data.repeat.source] }}</summary>
      <pre>{{ data.repeat.text || "Пустая строка" }}</pre>
    </details>
    <dl v-if="!scenery">
      <dt>Поза по плану</dt>
      <dd>{{ data.pose ? (data.pose.id === "free" ? "Свободная" : data.pose.id + " · каталог v" + data.pose.version) : missing }}<template v-if="data.pose && !data.pose.asPlanned"> · промпт изменён</template></dd>
      <dt>Depth</dt>
      <dd>{{ label(data.depth,usage) }}<template v-if="data.skipped && !data.depth?.value"> · {{ data.skipped === "dropped" ? "отключён при повторе" : DEPTH_REASON_RU[data.skipped] }}</template></dd>
    </dl>
    <h3>Исходное планирование</h3>
    <small v-if="data.sourceVariant || data.repair">Для этого варианта планировщик повторно не вызывался.</small>
    <dl>
      <dt>Режим</dt><dd>{{ data.planning.mode ? modes[data.planning.mode] : missing }}</dd>
      <dt>Формат</dt><dd>{{ label(data.planning.format, f => formats[f].name) }}</dd>
      <dt>Art Direction</dt><dd>{{ data.planning.direction ? directions[data.planning.direction] : missing }}</dd>
      <dt>Creative Memory</dt><dd>{{ usage(data.planning.memory) }}</dd>
      <dt>Профиль вкуса</dt><dd>{{ usage(data.planning.taste) }}</dd>
      <dt>Prompt Evolution</dt><dd>{{ usage(data.planning.evolution) }}</dd>
    </dl>
  </section>
  <p v-else role="status">Загрузка…</p>
</template>

<style scoped>
.applied { font-size:14px; line-height:1.45; }
.meta, dt, small { color:#b5b6ca; }
.meta { margin:3px 0 8px; }
.applied .badge { display:inline-block; margin-left:9px; color:#b6dfcf; font-size:12px; }
.prompt { position:relative; border-top:1px solid #373844; margin-top:10px; }
.prompt button { position:absolute; right:0; top:10px; }
summary { color:#d5c9ff; cursor:pointer; padding:10px 0; font-weight:550; }
.prompt summary { padding-right:115px; }
small { display:block; font-size:12px; font-weight:400; }
summary small { padding-left:16px; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; user-select:text; max-height:16dvh; overflow:auto; background:#101117; border-radius:9px; font:inherit; padding:10px 12px; margin:0; }
dl { display:grid; grid-template-columns: minmax(120px,40%) 1fr; gap:5px 12px; margin:10px 0 0; }
dd { margin:0; }
h3 { border-top:1px solid #373844; padding-top:12px; margin:14px 0 3px; font-size:15px; }
</style>
