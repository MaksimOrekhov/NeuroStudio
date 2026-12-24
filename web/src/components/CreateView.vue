<script setup lang="ts">
import { computed, ref } from "vue";
import { CUSTOM_FRAMES, REFERENCE_BYTES } from "../../../src/custom";
import { AUTO_MIX_MODELS } from "../../../src/imageModels";
import { modelName } from "../models";
import { order } from "../store";
import { compositionGuided } from "../request";
import { describeRunError } from "../errors";
import { formats } from "../formats";
import { COLLECTION_CHOICES } from "../models";
import { nPlural, W } from "../ru";
import {
  app, cancelGeneration, canStart, comfyOk, form, go, loadCodex, missingCodexModel,
  resetConstraints, run, running, startGeneration, total, unverifiedEffort,
} from "../store";
import ErrorNote from "./ErrorNote.vue";

const constraints = computed(() => [
  form.poseMode === "auto" && "Позы из библиотеки",
  form.poseMode === "auto" && form.depthMode === "auto" && "Depth",
  compositionGuided(form) && "Задана композиция",
].filter(Boolean).join(" · "));
const codexWarning = computed(() => {
  if (app.codex?.available === false) return "Не удалось проверить Codex CLI. Проверьте установку и путь к программе.";
  if (missingCodexModel.value) return `Модель ${form.codexModel} недоступна. Проверьте выбор в настройках Codex.`;
  if (unverifiedEffort.value) return "Каталог Codex недоступен. Не удалось проверить глубину рассуждений.";
  return "";
});
const classic = computed(() => app.status?.director === "classic");
const picker = ref<HTMLInputElement>();
async function attach() {
  const input = picker.value!;
  const file = input.files?.[0];
  if (!file) return;
  input.value = "";
  order.loading = true;
  order.error = order.reference = "";
  try {
    if (file.size > REFERENCE_BYTES || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error();
    const reader = new FileReader();
    const preview = new Image();
    preview.src = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    await preview.decode();
    if (preview.naturalWidth * preview.naturalHeight > 32_000_000) throw new Error();
    order.reference = preview.src;
  } catch {
    order.error = "Выберите читаемый PNG, JPEG или WebP до 8 МБ и 32 Мп.";
  } finally {
    order.loading = false;
  }
}
const runError = computed(() => run.value?.status === "failed" && !run.value.regeneration
  ? describeRunError(run.value.error, run.value.errorCode) : null);
</script>

<template>
  <div class="create">
    <h1>Создание</h1>
    <form @submit.prevent="canStart && startGeneration()">
      <div class="modes">
        <button type="button" class="link" :aria-pressed="!order.active" @click="order.active = false">Autopilot</button>
        <button type="button" class="link" :aria-pressed="order.active" @click="order.active = true">Custom Collection</button>
      </div>
      <template v-if="order.active">
        <label for="brief">Сообщение заказчика</label>
        <textarea id="brief" v-model="order.text" rows="4" placeholder="Вставьте описание на русском или английском или прикрепите референс." />
        <div class="row attachment">
          <input ref="picker" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="attach" />
          <img v-if="order.reference" :src="order.reference" alt="Референс" />
          <button type="button" class="btn sm" :disabled="order.loading" @click="picker?.click()">{{ order.reference ? 'Заменить' : 'Прикрепить референс' }}</button>
          <button v-if="order.reference || order.error" type="button" class="link" @click="order.reference = order.error = ''">Удалить</button>
          <small v-if="!order.reference">PNG, JPEG, WebP · до 8 МБ</small>
        </div>
        <p v-if="order.error" role="alert" class="note bad">{{ order.error }}</p>
        <div class="grid">
          <label>Модели
            <select v-model="order.mode">
              <option value="auto">Обе модели</option>
              <option v-for="id in AUTO_MIX_MODELS" :key="id" :value="'only:' + id">{{ modelName(id) }}</option>
            </select>
          </label>
          <label>Кадров
            <select v-model="order.frames">
              <option v-for="n in CUSTOM_FRAMES" :key="n" :value="n">{{ n }}</option>
            </select>
          </label>
        </div>
        <p v-if="form.variations > 1" class="small muted">{{ nPlural(order.frames, W.frame) }} × {{ nPlural(form.variations, W.variant) }} = {{ nPlural(total, W.image) }}</p>
        <p class="small muted">Текст и референс получит Codex. Точное сходство лица не гарантируется.</p>
      </template>
      <template v-else>
      <div class="row">
        <label for="theme">Тема коллекции</label>
        <small id="optional">Необязательно</small>
      </div>
      <textarea id="theme" v-model="form.theme" rows="2" aria-describedby="optional"
        placeholder="Например, древние богини. Оставьте пустым, и Codex предложит идею." />

      <div class="grid">
        <label>Формат
          <select id="format" v-model="form.collectionFormat" :disabled="classic">
            <option v-for="(format, id) in formats" :key="id" :value="id">{{ format.name }}</option>
          </select>
        </label>
        <fieldset>
          <legend>Коллекции</legend>
          <div class="numbers">
            <label v-for="n in COLLECTION_CHOICES" :key="n">
              <input v-model="form.collections" type="radio" name="collections" :value="n" />
              <span>{{ n }}</span>
            </label>
          </div>
        </fieldset>
      </div>

      <div v-if="constraints" class="row restriction">
        <span>{{ constraints }}</span>
        <button type="button" class="link" @click="resetConstraints">Сбросить ограничения</button>
      </div>
      </template>
      <hr />
      <button class="create-button" type="submit" :disabled="!canStart">
        <span v-if="app.starting || running" class="spinner" />
        <svg v-else width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
          <path d="M10 4c1.2 6.2 2.8 7.8 9 9-6.2 1.2-7.8 2.8-9 9-1.2-6.2-2.8-7.8-9-9 6.2-1.2 7.8-2.8 9-9Z M19 2v6m-3-3h6"/>
        </svg>
        <span aria-live="polite">{{ app.starting ? "Запуск…" : running ? "Идёт генерация" : "Создать " + nPlural(total, W.image) }}</span>
      </button>

      <div v-if="running && run" class="row progress" role="status">
        <button class="link" type="button" @click="go('activity')">{{ run.status === 'planning' ? 'Составление плана' : 'Готово ' + run.done + ' из ' + run.total }} · К запуску →</button>
        <span v-if="run.cancelRequested">Останавливаем генерацию после текущего задания…</span>
        <span v-else-if="run.currentFrame && run.done + 1 === run.total && !run.regeneration">Последний кадр уже отправлен</span>
        <button v-else-if="run.runId && !run.regeneration" class="btn sm" type="button" :disabled="app.cancelling" @click="cancelGeneration">Отменить запуск</button>
      </div>
      <template v-else-if="app.connection !== 'lost'">
        <p v-if="app.connection === 'connecting' || !app.codex" class="small muted" role="status">Проверяем подключение…</p>
        <p v-else-if="!comfyOk" class="note bad" role="alert">ComfyUI недоступен. Запустите ComfyUI, подключение проверится автоматически.</p>
        <p v-else-if="codexWarning" class="note warn" role="alert">
          {{ codexWarning }}
          <button type="button" class="link" @click="loadCodex">Проверить снова</button>
        </p>
        <p v-else-if="runError?.code === 'RUN_CANCELLED' && !app.startError" class="muted small" role="status">{{ runError.message }}</p>
        <ErrorNote v-else-if="!app.startError" :error="runError" />
      </template>
      <ErrorNote :error="app.startError" />
    </form>
  </div>
</template>

<style scoped>
.create { max-width: 720px; margin: auto; color: #f4f3fc; }
.modes, .attachment { display: flex; justify-content: flex-start; gap: 16px; margin-bottom: 20px; }
.modes [aria-pressed="true"] { color: #f4f3fc; border-bottom: 2px solid #b4a2ff; }
.attachment img { width: 90px; height: 100px; object-fit: contain; border-radius: 8px; }
form { background: #161720; border: 1px solid #323440; border-radius: 20px; padding: clamp(16px, 4vw, 30px); box-shadow: 0 20px 70px #0003; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
small { color: #acaec1; font-size: 13px; }
label, legend { font-weight: 550; }
textarea, select, .numbers span { font-weight: 400; border: 1px solid #393a49; background: #21222e; border-radius: 10px; padding: 10px 14px; cursor: pointer; }
textarea { display: block; background: #101117; margin: 9px 0 22px; min-height: 88px; cursor: text; }
textarea::placeholder { color: #999bae; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 20px; }
select, .numbers { display: flex; height: 45px; gap: 6px; margin-top: 8px; }
fieldset, legend { border: 0; margin: 0; padding: 0; }
.numbers label { position: relative; }
.numbers input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
.numbers span { display: grid; place-items: center; width: 46px; height: 100%; }
.numbers input:checked + span { color: #e2d9ff; border-color: #9780f6; background: #393052; }
.numbers input:focus-visible + span { box-shadow: var(--focus); }
.numbers label:hover span, select:hover:not(:disabled), textarea:hover { border-color: #a998ff; }
hr { border: 0; border-top: 1px solid #31323e; margin: 24px 0; }
.create-button { display: flex; align-items: center; justify-content: center; gap: 9px; width: 100%; background: #b4a2ff; color: #181229; border: 0; font-size: 16px; font-weight: 650; padding: 14px; border-radius: 11px; }
.create-button:hover:not(:disabled) { background: #cbbfff; }
.create-button:disabled { opacity: .6; }
.restriction, .progress, .create-button ~ * { margin-top: 16px; font-size: 14px; }
.restriction { color: #ffcd95; }
@media (max-width: 550px) {
  .grid { grid-template-columns: 1fr; gap: 16px; }
  .numbers label { flex: 1; }
  .numbers span { width: 100%; }
  .create-button { padding-inline: 5px; font-size: 15px; }
}
</style>
