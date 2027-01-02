<script setup lang="ts">
import { resolutions } from "../../../src/resolution";
import { isCollectionFormat } from "../../../src/collectionFormat";
import { computed, ref } from "vue";
import { CUSTOM_FRAMES, REFERENCE_BYTES } from "../../../src/custom";
import { AUTO_MIX_MODELS } from "../../../src/imageModels";
import { modelName } from "../models";
import { order, quality } from "../store";
import { describeRunError } from "../errors";
import { formats } from "../formats";
import GenerationSummary from "./GenerationSummary.vue";
import { COLLECTION_CHOICES, FRAME_CHOICES, VARIATION_CHOICES } from "../models";
import { nPlural, W } from "../ru";
import {
  app, assigned, cancelGeneration, canStart, comfyOk, form, go, loadCodex, missingCodexModel,
  run, running, startGeneration, total, unverifiedEffort,
} from "../store";
import { profiles as poseProfiles } from "../poses/core";
import PoseBlock from "../poses/PoseBlock.vue";
import { launch } from "../poses/state";
import ErrorNote from "./ErrorNote.vue";

const codexWarning = computed(() => {
  if (app.codex?.available === false) return "Не удалось проверить Codex CLI. Проверьте установку и путь к программе.";
  if (missingCodexModel.value) return `Модель ${form.codexModel} недоступна. Проверьте выбор в настройках Codex.`;
  if (unverifiedEffort.value) return "Каталог Codex недоступен. Не удалось проверить глубину рассуждений.";
  return "";
});
const scenery = computed(()=>form.contentMode === "scenery");
const incompatible = computed(() => scenery.value && form.resolutionProfile === "desktop" &&
  app.status?.features?.premium && quality.scenery !== "native" && assigned.value.some(m => m !== "crimson-oath-v03"));
const posePreview = computed(() => !!launch.value.error);
const classic = computed(() => !scenery.value && app.status?.director === "classic");
const picker = ref<HTMLInputElement>();
const draftKey = "neurostudio.creation-draft.v1";
const draftMessage = ref("");
const hasDraft = ref(false);
try { hasDraft.value = localStorage.getItem(draftKey) !== null; } catch {}

function saveDraft() {
  try {
    localStorage.setItem(draftKey, JSON.stringify({
      theme: form.theme, format: form.collectionFormat, collections: form.collections,
    }));
    hasDraft.value = true;
    draftMessage.value = "Черновик темы сохранён в этом браузере.";
  } catch {
    draftMessage.value = "Не удалось сохранить черновик темы.";
  }
}

function restoreDraft() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(draftKey) ?? "null");
    if (!saved || typeof saved !== "object" || !("theme" in saved) || typeof saved.theme !== "string" ||
        !("format" in saved) || !isCollectionFormat(saved.format) || !("collections" in saved) ||
        typeof saved.collections !== "number" || !COLLECTION_CHOICES.includes(saved.collections as typeof COLLECTION_CHOICES[number]))
      throw new Error();
    form.theme = saved.theme;
    form.collectionFormat = classic.value ? "same-heroine" : saved.format;
    form.collections = saved.collections;
    draftMessage.value = "Тема и формат восстановлены.";
  } catch {
    draftMessage.value = "Не удалось восстановить черновик темы.";
  }
}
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
    <form @submit.prevent="canStart && !posePreview && !incompatible && startGeneration(launch.control)">
      <div class="row">
      <div class="modes">
        <button type="button" class="link" :aria-pressed="!order.active" @click="order.active = false">Autopilot</button>
        <button type="button" class="link" :aria-pressed="order.active" :disabled="scenery" @click="order.active = true">Custom Collection · заказ</button>
      </div>
      <div class="modes" role="group" aria-label="Содержание">
        <button type="button" class="link" :aria-pressed="!scenery" @click="form.contentMode = 'character'">Персонажи</button>
        <button type="button" class="link" :aria-pressed="scenery" @click="order.active = false; form.contentMode = 'scenery'">Локации</button>
      </div>
      </div>
      <template v-if="order.active">
        <label for="brief">Сообщение заказчика</label>
        <textarea id="brief" v-model="order.text" rows="3" placeholder="Вставьте описание на русском или английском или прикрепите референс." />
        <div class="row attachment">
          <input ref="picker" hidden type="file" accept="image/png,image/jpeg,image/webp" @change="attach" />
          <img v-if="order.reference" :src="order.reference" alt="Референс" />
          <button type="button" class="btn sm" :disabled="order.loading" @click="picker?.click()">{{ order.reference ? 'Заменить' : 'Прикрепить референс' }}</button>
          <button v-if="order.reference || order.error" type="button" class="link" @click="order.reference = order.error = ''">Удалить</button>
          <small v-if="!order.reference">PNG, JPEG, WebP · до 8 МБ</small>
        </div>
        <p v-if="order.error" role="alert" class="note bad">{{ order.error }}</p>
        <div class="grid">
          <label>Модели заказа
            <select v-model="order.mode">
              <option value="auto">Обе модели</option>
              <option v-for="id in AUTO_MIX_MODELS" :key="id" :value="'only:' + id">{{ modelName(id) }}</option>
            </select>
          </label>
          <label>Кадров в заказе
            <select v-model="order.frames">
              <option v-for="n in CUSTOM_FRAMES" :key="n" :value="n">{{ n }}</option>
            </select>
          </label>
        </div>
        <small>Одна серия по брифу. Текст и референс получит Codex при запуске. Точное сходство не гарантируется.</small>
      </template>
      <template v-else>
      <div class="row">
        <label for="theme">Тема коллекции</label>
        <small id="optional">Необязательно</small>
      </div>
      <textarea v-if="scenery" id="theme" v-model="form.sceneryTheme" rows="2" aria-describedby="optional"
        placeholder="Например, замок у ледяного озера под северным сиянием. Без темы Codex придумает локации." />
      <textarea v-else id="theme" v-model="form.theme" rows="2" aria-describedby="optional"
        placeholder="Например, древние богини. Оставьте пустым, и Codex предложит идею." />
      <details v-if="!scenery && app.status?.poseControl">
        <summary>Черновик темы</summary>
        <div class="row">
          <button type="button" class="link" @click="saveDraft">Сохранить тему</button>
          <button v-if="hasDraft" type="button" class="link" @click="restoreDraft">Восстановить тему</button>
          <small role="status">{{ draftMessage }}</small>
        </div>
      </details>

      <div class="grid">
        <label>Формат
          <select v-if="scenery" id="format" v-model="form.sceneryFormat">
            <option value="free">Свободный</option>
            <option value="thematic">Тематический</option>
          </select>
          <select v-else id="format" v-model="form.collectionFormat" :disabled="classic">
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

      <small v-if="scenery">{{ form.sceneryFormat === "thematic" ? "Сцены объединяет общая идея." : "Codex свободно выбирает связь между сценами." }} Без людей. Заказы и референсы доступны для персонажей.</small>
      <small v-else>{{ classic ? "В Classic доступна только одна героиня." : formats[form.collectionFormat].hint }}</small>
      </template>
      <div class="grid output">
        <label>Размер
          <select id="resolution" v-model="form.resolutionProfile">
            <option v-for="({ name, width, height }, id) in resolutions" :key="id" :value="id">{{ id==="standard" && launch.control ? "Pose Studio · "+poseProfiles[launch.control.profile].control.join(" × ") : name+" · "+width+" × "+height }}</option>
          </select>
        </label>
        <label v-if="!order.active">Кадров в серии
          <select id="frames" v-model="form.frames">
            <option v-for="n in FRAME_CHOICES" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
        <label>Вариантов на кадр
          <select id="variations" v-model="form.variations">
            <option v-for="n in VARIATION_CHOICES" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
      </div>
      <small>{{ order.active ? "Кадры и модель относятся к черновику заказа. Размер и варианты сохраняются и для Autopilot." : "Размер, кадры и варианты сохраняются. Тема, формат и число коллекций — до перезагрузки." }}</small>
      <label v-if="scenery && form.resolutionProfile === 'desktop' && app.status?.features?.premium">
        Desktop · качество
        <select v-model="quality.scenery" aria-label="Качество локаций">
          <option value="native">Native QHD · 2560×1440</option>
          <option value="gentle">Premium Gentle · 1280×720 → 2560×1440</option>
          <option value="balanced">Premium Balanced · 1280×720 → 2560×1440</option>
        </select>
        <small v-if="incompatible" role="alert">Выберите Crimson Oath v0.3 для всех сцен в настройках моделей или вернитесь к Native.</small>
      </label>
      <PoseBlock v-if="!order.active && !scenery" />
      <label v-if="app.status?.features?.premium && launch.control && !order.active && !scenery">
        <select v-model="quality.premium"><option :value="false">Standard</option><option :value="true">Premium ×2 · Lanczos + Anima</option></select>
        <details v-if="quality.premium"><summary>Профиль и проверка качества</summary>
          <select v-model="quality.profile" aria-label="Профиль"><option value="balanced">Balanced · 0,22</option><option value="gentle">Gentle · 0,14 для портретов</option></select>
          <select v-model="quality.policy" aria-label="Контроль качества"><option value="skip">Пропускать серьёзные дефекты</option><option value="defer">Отложить при предупреждении</option><option value="warn">Только предупреждать</option><option value="always">Все исправные PNG</option></select>
          Отложенные кадры можно улучшить вручную в Library.
        </details>
        {{ poseProfiles[launch.control.profile][quality.premium || form.resolutionProfile!=="standard"?'output':'control'].join(' × ') }} · {{ quality.premium ? "производная для локального использования" : "оригинал · перед выпуском нужна проверка" }}
      </label>
      <details v-if="launch.control && app.status?.features?.recovery && app.status.features.checks">
        <summary>Проверка и восстановление</summary>
        <select v-model="quality.recovery" aria-label="Восстановление">
          <option value="off">Без повторов</option><option value="review">Только проверка</option>
          <option value="failed">Повтор повреждённых PNG</option><option value="auto">Автоматическое восстановление</option>
        </select>
        <template v-if="['auto','failed'].includes(quality.recovery)">
          <label>На кадр <select v-model.number="quality.attempts"><option>1</option><option>2</option></select></label>
          <label>Лимит на запуск <input type="number" min="1" max="8" v-model.number="quality.budget"></label>
          <label v-if="quality.premium && quality.policy==='defer' && app.status?.features?.premium">
            <input type="checkbox" v-model="quality.afterPass"> Premium для повтора без замечаний вместо пропущенного оригинала
          </label>
          <small>До {{quality.budget}} дополнительных генераций. Повторы сохраняются отдельно. Для улучшения удачных повторов выберите «Отложить при предупреждении» и включите опцию выше.</small>
        </template>
      </details>
      <GenerationSummary />
      <button class="create-button" type="submit" :disabled="!canStart || posePreview || incompatible">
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
.create { max-width: 820px; margin: auto; color: #f4f3fc; }
.modes, .attachment { display: flex; justify-content: flex-start; gap: 16px; margin-bottom: 16px; }
.modes { gap:4px; background:#101117; border-radius:11px; padding:4px; width:fit-content; }
.modes button { text-decoration:none; padding:6px 12px; border-radius:8px; color:#b5b6c8; font-weight:550; }
.modes [aria-pressed="true"] { color:#e7e0ff; background:#35304c; }
.attachment img { width: 90px; height: 100px; object-fit: contain; border-radius: 8px; }
form { background: #161720; border: 1px solid #323440; border-radius: 20px; padding: clamp(16px, 4vw, 30px); box-shadow: 0 20px 70px #0003; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
small { color: #acaec1; font-size: 13px; }
label, legend { font-weight: 550; }
textarea, select, .numbers span { font-weight: 400; border: 1px solid #393a49; background: #21222e; border-radius: 10px; padding: 10px 14px; cursor: pointer; }
textarea { scroll-margin-top:96px; display: block; background: #101117; margin: 9px 0 22px; min-height: 70px; cursor: text; }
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
.grid + small { display:block; margin-top:7px; line-height:1.4; }
.output { margin-top:18px; grid-template-columns: 1.4fr 1fr 1fr; }
.output:has(label:nth-child(2):last-child) { grid-template-columns: 1fr 1fr; }
@media (max-height:840px) {
  .create { margin-top:-12px; }
  .create h1 { margin-bottom:10px; font-size:26px; }
  form { padding:14px 24px; }
  #brief { height:70px; }
  .modes, .attachment { margin-bottom:10px; }
  .output { margin-top:12px; }
  select, .numbers { height:40px; margin-top:5px; }
  textarea { margin:6px 0 12px; min-height:60px; }
  .attachment img { height:42px; width:50px; }
}
.create-button { display: flex; align-items: center; justify-content: center; gap: 9px; width: 100%; background: #b4a2ff; color: #181229; border: 0; font-size: 16px; font-weight: 650; padding: 14px; border-radius: 11px; }
.create-button:hover:not(:disabled) { background: #cbbfff; }
.create-button:disabled { opacity: .6; }
.progress, .create-button ~ * { margin-top: 16px; font-size: 14px; }
@media (max-width: 550px) {
  .grid, .grid.output:has(label) { grid-template-columns: 1fr; gap: 16px; }
  .numbers label { flex: 1; }
  .numbers span { width: 100%; }
  .create-button { padding-inline: 5px; font-size: 15px; }
}
</style>
