<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { getExpansionSource, imageUrl, type Collection, type Frame } from "../api";
import { badgeOf, descriptionOf, isRegenerating, pad2, scenesOf, titleOf, unknownFrames, type Scene } from "../lib";
import { REPAIR_MODELS } from "../models";
import { BAD_TAGS, GOOD_TAGS, nPlural, W } from "../ru";
import { describeError } from "../errors";
import { openExpansion, bestError, closeRegen, closeRepair, draftOf, go, imageFbError, openRepair, rate, regen, repair, run, running, saveNote, toggleTag } from "../store";
import ImageArena from "./ImageArena.vue";
import ImageRating from "./ImageRating.vue";
import ImageActions from "./ImageActions.vue";
import ReviewIcon from "./ReviewIcon.vue";
import ReviewPanel from "./ReviewPanel.vue";
import GenerationInfo from "./GenerationInfo.vue";
import PromptPanel from "./PromptPanel.vue";
import RegenerateDialog from "./RegenerateDialog.vue";
import RepairDialog from "./RepairDialog.vue";
import Thumb from "./Thumb.vue";
import Viewer from "./Viewer.vue";
import ExportActions from "./ExportActions.vue";
import LiveGrid from "./LiveGrid.vue";

const props = defineProps<{ c: Collection; live?: boolean }>();

const scenes = computed(() => scenesOf(props.c));
const badge = computed(() => badgeOf(props.c));
const unknown = computed(() => unknownFrames(props.c));

/** Variant shown per scene: what the user clicked, else Best, else first finished. */
const viewing = reactive<Record<number, number>>({});
function current(s: Scene) {
  const want = viewing[s.frame] ?? props.c.selections[String(s.frame)];
  return s.variants.find((v) => v.variant === want && (v.image || viewing[s.frame] !== undefined)) ?? s.variants.find((v) => v.image) ?? s.variants[0];
}
const stateText = (status: string, f?: Frame) =>
  f && isRegenerating(run.value, props.c, f) ? (run.value?.regeneration?.repair ? "Исправляется…" : "Перегенерируется…") : status === "pending" ? (props.c.status === "running" ? "В очереди" : "Не создано") : status === "submitted" ? (props.c.status === "running" ? "Генерируется…" : "Состояние неизвестно") : status === "timeout" ? "Состояние неизвестно" : "Ошибка";

const viewer = ref<{ frame: number; variant: number } | null>(null);
/** Frame whose variants are being compared in the Arena (NS-019). */
const arenaFrame = ref<number | null>(null);

// A regenerated image that has just been saved becomes the one shown for its frame (Best is not changed).
const regenImage = computed(() => {
  const r = run.value?.regeneration;
  return r && r.collectionId === props.c.id ? (props.c.frames.find((f) => f.frame === r.frame && f.variant === r.variant)?.image ?? null) : null;
});
watch(regenImage, (now, was) => {
  const r = run.value?.regeneration;
  if (now && !was && r) viewing[r.frame] = r.variant;
});
const busyRegen = computed(() => running.value || regen.submitting || repair.submitting);
/** NS-031: local repair is verified only for these models; the server enforces the same list. */
const repairable = (f: Frame) => f.copiedRepair !== "unavailable" && (REPAIR_MODELS as readonly string[]).includes(f.model);

// ---- Оценка (NS-010: same tag ids, same API, saved at once; requests are serialised per collection) ----
const hover = ref(0);
const draft = computed(() => draftOf(props.c));

const titles = { more: "Действия", feedback: "Оценка изображения", prompt: "Промпт", info: "Параметры генерации" };
const panel = ref<keyof typeof titles | "collection" | "concept" | null>(null);
const target = ref<Frame>();
const expansionLoading = ref(false);
const expansionError = ref("");
let expansionRequest = 0;
const item = computed(() => props.c.frames.find(f => f.frame === target.value?.frame && f.variant === target.value.variant));
function show(section: keyof typeof titles, f: Frame) {
  resetExpansionRequest();
  target.value = f;
  panel.value = section;
}
function resetExpansionRequest() {
  expansionRequest++;
  expansionLoading.value = false;
  expansionError.value = "";
}

async function expand(f: Frame) {
  const request = ++expansionRequest;
  const collectionId = props.c.id;
  const stillOpen = () => request === expansionRequest && props.c.id === collectionId && panel.value === "more";
  expansionLoading.value = true;
  expansionError.value = "";
  try {
    const source = await getExpansionSource(collectionId, f.frame, f.variant);
    if (stillOpen()) {
      closePanel();
      viewer.value = null;
      openExpansion(source);
    }
  } catch (e) {
    if (stillOpen()) {
      const error = describeError(e);
      expansionError.value = error.code === "EXPANSION_SOURCE_UNAVAILABLE" ? error.details || error.message : error.message;
    }
  } finally {
    if (request === expansionRequest) expansionLoading.value = false;
  }
}

function move(frame: number, variant: number) {
  viewing[frame] = variant;
  viewer.value = { frame, variant };
}
function startRepair(f: Frame) {
  panel.value = null;
  void openRepair(props.c, f.frame, f.variant);
}
function closePanel() {
  resetExpansionRequest();
  if (panel.value === "collection") saveNote(props.c);
  panel.value = null;
}
onBeforeUnmount(() => {
  closePanel();
  // Back/forward can unmount the detail without dismissing an overlay first.
  if (regen.target?.id === props.c.id) closeRegen();
  if (repair.target?.id === props.c.id) closeRepair();
});
</script>
<template>
  <div class="detail">
    <div :inert="!!viewer || arenaFrame !== null || !!regen.target || !!repair.target">
      <template v-if="!live">
      <button class="backlink" @click="go('library')"><ReviewIcon name="left" /> Библиотека</button>
      <div class="head">
        <h1>{{ titleOf(c) }}</h1>
        <button v-if="descriptionOf(c) || c.shared" class="icon" title="О коллекции" aria-label="О коллекции" @click="panel = 'concept'"><ReviewIcon name="info" /></button>
        <span v-if="c.status !== 'done'" class="badge" :class="badge.cls">{{ badge.text }}</span>
        <div class="tools">
          <div class="stars" role="radiogroup" aria-label="Оценка коллекции" @mouseleave="hover = 0">
          <button v-for="n in 5" :key="n" class="star" :class="{ on: n <= (hover || draft.rating || 0) }" role="radio" :aria-checked="draft.rating === n" :title="draft.rating === n ? 'Снять оценку' : n + ' из 5'" :aria-label="`${n} из 5`" @mouseenter="hover = n" @click="rate(c, n)">★</button>
          </div>
          <button class="icon" aria-label="Отзыв о коллекции" title="Теги и комментарий к коллекции" @click="panel = 'collection'"><ReviewIcon name="note" /></button>
          <ExportActions :c="c" />
        </div>
      </div>
      <details v-if="c.status === 'failed' || c.status === 'interrupted'" class="note warn">
        <summary>Сохранено {{ c.doneFrames }} из {{ c.frames.length }} · Подробности</summary>
        {{ c.frames.find(f => f.error)?.error }} Недостающие изображения не создаются автоматически.
        <span v-if="unknown.length">Проверьте историю ComfyUI по prompt_id {{ unknown.map(f => f.promptId).join(", ") }}.</span>
      </details>
      </template>
      <p v-if="c.imageFeedbackError" class="note warn">Файл оценок изображений недоступен. Сохранение отключено.</p>
      <p v-if="draft.error || imageFbError[c.id] || bestError[c.id]" role="alert" class="note bad">
        Не удалось сохранить изменения. {{ draft.error || imageFbError[c.id] || bestError[c.id] }}
      </p>

      <LiveGrid v-if="live && run" :c="c" :run="run" @move="move" @panel="show" />
      <div v-else class="scenes" :class="'n' + c.frameCount">
        <section v-for="s in scenes" :key="s.frame" class="scene">
          <template v-for="f in [current(s)]" :key="f?.variant">
            <button v-if="f?.image" class="img" :aria-label="'Открыть кадр ' + s.frame + ', вариант ' + f.variant" @click="move(s.frame, f.variant)">
              <Thumb :id="c.id" :file="f.image" :alt="'Кадр ' + s.frame" eager />
            </button>
            <div v-else class="img ph">
              <span v-if="f && isRegenerating(run, c, f)" class="spinner" />
              {{ f ? stateText(f.status, f) : "Нет изображения" }}
            </div>
            <div class="cap">
              <b>{{ pad2(s.frame) }}<template v-if="f?.includedOriginal"> · Оригинал</template></b>
              <ImageActions v-if="f?.image" :c="c" :f="f" :multiple="s.variants.length > 1" @panel="show" />
              <button v-else-if="f" class="link" @click="show('info', f)">Параметры</button>
            </div>
            <div v-if="s.variants.length > 1" class="switcher">
              <div class="vars" role="group" :aria-label="'Варианты кадра ' + s.frame">
                <button v-for="v in s.variants" :key="v.variant" :aria-pressed="v.variant === f.variant"
                  :aria-label="'Вариант ' + v.variant" :title="v.image ? 'Вариант ' + v.variant : stateText(v.status, v)" @click="viewing[s.frame] = v.variant">
                  <Thumb v-if="v.image" :id="c.id" :file="v.image" />
                  <span v-else>{{ v.variant }}</span>
                  <span v-if="c.selections[s.frame] === v.variant" class="selected" title="Лучший вариант">★</span>
                </button>
              </div>
              <button v-if="s.variants.filter(v => v.image).length > 1" class="arena" title="Сравнить варианты в Arena" @click="arenaFrame = s.frame">
                <ReviewIcon name="arena" /> Arena · {{ s.variants.length }}
              </button>
              <span v-else class="muted small">{{ nPlural(s.variants.length, W.variant) }}</span>
            </div>
          </template>
        </section>
      </div>
    </div>
    <ReviewPanel v-if="panel === 'collection'" title="Отзыв о коллекции" @close="closePanel">
      <div class="tags">
        <button v-for="[k, l] in GOOD_TAGS" :key="k" class="tag good" :class="{ on: draft.tags.includes(k) }" :aria-pressed="draft.tags.includes(k)" @click="toggleTag(c, k)">{{ l }}</button>
      </div>
      <div class="tags">
        <button v-for="[k, l] in BAD_TAGS" :key="k" class="tag bad" :class="{ on: draft.tags.includes(k) }" :aria-pressed="draft.tags.includes(k)" @click="toggleTag(c, k)">{{ l }}</button>
      </div>
      <textarea aria-label="Комментарий к коллекции" v-model="draft.note" rows="3" maxlength="500" placeholder="Заметка (что получилось, что нет) — необязательно" @blur="saveNote(c)" />
      <small class="muted">{{ draft.note.length }}/500 · сохраняется, когда вы покидаете поле<template v-if="draft.saving"> · сохранение…</template></small>

      <p v-if="draft.error" class="note bad">{{ draft.error }}</p>
    </ReviewPanel>
    <ReviewPanel v-else-if="panel === 'concept'" :title="titleOf(c)" @close="closePanel">
      <p>{{ descriptionOf(c) || c.shared }}</p>
      <p v-if="c.generation?.expansion?.source.kind === 'gallery'" class="muted small">
        Из коллекции «{{ c.generation.expansion.source.title }}», кадр {{ c.generation.expansion.source.frame }},
        вариант {{ c.generation.expansion.source.variant }}.
      </p>
    </ReviewPanel>
    <ReviewPanel v-else-if="panel && item" :title="titles[panel] + ' · ' + item.frame + ' / ' + item.variant" @close="closePanel">
      <div v-if="panel === 'more'" class="menu">
        <a v-if="item.image" :href="imageUrl(c.id, item.image, true)" download><ReviewIcon name="download" /> Скачать оригинал PNG</a>
        <button @click="panel = 'prompt'"><ReviewIcon name="text" /> Промпт</button>
        <button @click="panel = 'info'"><ReviewIcon name="info" /> Параметры генерации</button>
        <button v-if="item.image" :disabled="expansionLoading" @click="expand(item)"><ReviewIcon name="text" />
          {{ expansionLoading ? "Загрузка…" : "Развить в коллекцию" }}
        </button>
        <small v-if="expansionError" class="note warn" role="alert">{{ expansionError }}</small>
        <button :disabled="busyRegen || !repairable(item)" @click="startRepair(item)"><ReviewIcon name="repair" /> Исправить область</button>
        <small v-if="item.copiedRepair === 'unavailable'" class="muted">У копии нет сохранённых настроек для повторного ремонта.</small>
        <small v-else-if="!repairable(item)" class="muted">Ремонт доступен только для Crimson Oath v0.3.</small>
      </div>
      <PromptPanel v-else-if="panel === 'prompt'" :id="c.id" :f="item" />
      <GenerationInfo v-else-if="panel === 'info'" :c="c" :f="item" />
      <ImageRating v-else :c="c" :frame="item.frame" :variant="item.variant" />
    </ReviewPanel>
    <Viewer v-if="viewer" :c="c" :frame="viewer.frame" :variant="viewer.variant" :blocked="!!panel || !!regen.target || !!repair.target" @close="viewer = null" @move="move" @panel="show" />
    <RegenerateDialog v-if="regen.target?.id === c.id" />
    <RepairDialog v-if="repair.target?.id === c.id" />
    <ImageArena v-if="arenaFrame !== null" :c="c" :frame="arenaFrame" @close="arenaFrame = null" />
  </div>
</template>

<style scoped>
:global(body:has(.detail [aria-modal=true], .detail dialog[open])) { overflow: hidden; }
.detail { margin: auto; }
.backlink, .icon, .arena, .menu > :is(a,button) {
  display: inline-flex; gap: 7px; align-items: center; padding: 8px; border-radius: 9px;
  background: none; border: 0; color: var(--text-2); text-decoration: none;
}
.backlink { font-size: 14px; padding: 0; margin-bottom: 12px; }
.backlink:hover, .arena:hover { color: #cabbff; }
.head, .tools, .cap, .switcher, .vars { display: flex; align-items: center; gap: 8px; }
.head, .tools { flex-wrap: wrap; }
h1 { font-size: clamp(24px, 2vw, 32px); line-height: 1.2; letter-spacing: -.8px; overflow-wrap: anywhere; }
.tools { margin-left: auto; }
.note { margin-top: 12px; overflow-wrap: anywhere; }
summary { cursor: pointer; }
.scenes { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: clamp(10px, 1.1vw, 24px); margin-top: 22px; justify-content: center; }
.scenes.n3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.scenes.n2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.scenes.n1 { grid-template-columns: minmax(0, 1fr); }
.scene { width: 100%; max-width: max(360px, calc((100dvh - 260px) * .662)); justify-self: center; min-width: 0; }
.img { display: block; position: relative; border: 0; padding: 0; width: 100%; aspect-ratio: 45/68; border-radius: 10px; overflow: hidden; background: #101115; }
.img :deep(img) { position: absolute; inset: 0; }
button.img { cursor: zoom-in; }
button.img:hover { box-shadow: 0 0 0 2px var(--accent-2); }
.ph { display: grid; place-content: center; color: var(--muted); justify-items: center; gap: 10px; }
.cap, .switcher { justify-content: space-between; margin-top: 7px; }
.cap b { font-size: 14px; font-variant-numeric: tabular-nums; color: #a6a8bb; margin-left: 5px; }
.vars { padding: 4px; overflow-x: auto; }
.vars button { position: relative; border: 0; padding: 0; background: #1c1d25; width: 38px; height: 57px; flex: none; border-radius: 5px; overflow: hidden; opacity: .7; }
.vars button[aria-pressed=true] { outline: 2px solid #bcadff; outline-offset: 2px; opacity: 1; }
.vars button:hover, .vars button:focus-visible { opacity: 1; }
.selected { position: absolute; bottom: 0; right: 0; background: #13111ce6; color: #ffce75; border-radius: 5px 0 0; padding: 0 4px; font-size: 12px; }
.arena { font-size: 13px; white-space: nowrap; }
.menu { display: grid; gap: 3px; }
.menu > :is(a,button) { padding: 12px; gap: 14px; color: var(--text); text-align: left; }
.menu button:disabled { opacity: .5; }
.icon:hover, .menu > :is(a,button):hover:not(:disabled) { background: #2b2c39; }
.stars { display: flex; align-items: center; gap: 2px; }
.star { background: none; border: 0; padding: 0 2px; font-size: 26px; line-height: 1; color: #55576b; border-radius: 4px; }
.star.on { color: #f5b942; }
.tags { margin-bottom: 14px; display: flex; flex-wrap: wrap; gap: 6px; }
.tag { padding: 3px 10px; font-size: 13px; border-radius: 99px; background: var(--panel-2); color: var(--text-2); border: 1px solid var(--line); }
.tag:hover { border-color: var(--line-2); color: var(--text); }
.tag.good.on { background: var(--ok-soft); color: var(--ok); border-color: var(--ok); }
.tag.bad.on { background: var(--bad-soft); color: var(--bad); border-color: var(--bad); }

@media (max-width: 1190px) {
  .scenes:not(.n1) { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .scene { max-width: 100%; }
  .n1 .scene { max-width: 520px; }
}
@media (max-width: 800px) {
  .tools { width: 100%; margin-top: 6px; gap: 3px; }
  .star { font-size: 22px; padding: 0 1px; }
  .icon { padding: 6px; }
}
@media (max-width: 610px) {
  .scenes:not(.n1) { grid-template-columns: minmax(0,1fr); gap: 26px; }
}
</style>
