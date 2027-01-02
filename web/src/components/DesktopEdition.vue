<script setup lang="ts">
import { metadataIssues } from "../../../src/metadataIssues";
import {
  fieldsFor,
  fieldNames,
  locked,
  markManual,
  record,
  setLock,
  desktopSuggestions,
} from "../desktopSuggestions";

import { refreshPublishing } from "../publishingConnection";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  desktopBlock,
  frameKey,
  newChoice,
  type DesktopChoice,
  type DesktopDraft,
  type DesktopReview,
} from "../../../src/desktopEdition";
import { isLandscape } from "../../../src/resolution";
import { formats, type Format } from "../../../src/desktopExport";
import { app, go } from "../store";
import { titleOf } from "../lib";
import { imageUrl, thumbUrl } from "../api";
import { desktopRows } from "../desktopSelection";
import ReviewIcon from "./ReviewIcon.vue";

const props = defineProps<{ collectionId?: string; pending?: boolean }>();
const dialog = ref<HTMLDialogElement>();
const empty = (): DesktopDraft => ({ id: "", revision: 0, title: "", description: "", cover: "", works: [] });
const draft = ref(empty()),
  saved = ref<DesktopDraft[]>([]),
  index = ref(0),
  collection = ref("");
const review = ref<DesktopReview>(),
  rights = ref(false),
  message = ref(""),
  busy = ref("");
const protect = ref(false);
const desktop = ref(false),
  zoom = ref(false),
  format = ref<Format>("qhd");
const available = computed(() =>
  app.collections.filter((c) => c.status === "done" && isLandscape(c.generation) && !c.privateSource),
);
const work = computed(() => draft.value.works[index.value]);
const inDraft = (id: string, n: number) =>
  draft.value.works.some((w) => w.collection === id && w.frame === n);
const rows = (id: string) => {
  const c = available.value.find((c) => c.id === id);
  return c ? desktopRows(c) : [];
};
const sourceRows = computed(() => rows(collection.value));
const rowOf = (w: DesktopChoice) => rows(w.collection).find((r) => r.frame === w.frame);
const selected = (w: DesktopChoice) => w.manual || rowOf(w)?.file;
const {
  label,
  reload,
  options: versions,
  info,
  status,
  available: canAnalyze,
  loading,
  premium,
  analyze,
  cancel: stopAnalysis,
  mediaUrl,
} = desktopSuggestions(draft, selected);
const issues = computed(() => metadataIssues(draft.value.title, draft.value.description, draft.value.works));
const progress = computed(() => {
  const d = draft.value;
  const values = [d.title, d.description, d.cover, ...d.works.flatMap((w) => [w.title, w.alt])];
  return values.filter(Boolean).length + " / " + values.length;
});
function lockRelease(lock: boolean) {
  for (const target of [draft.value, ...draft.value.works]) setLock(target, lock);
}
const currentInfo = computed(() => work.value && info.value[frameKey(work.value)]);
const picture = computed(() => work.value && selected(work.value));
const activeRow = computed(() => work.value && rowOf(work.value));
const activeCollection = computed(() => available.value.find((c) => c.id === work.value?.collection));
const media = computed(() => review.value?.edition.works[index.value]?.downloads);
const source = computed(() => {
  if (!picture.value || !work.value) return "";
  if (work.value.version && work.value.version !== "original") return mediaUrl(work.value, format.value);
  const { collection: id } = work.value;
  if (format.value === "qhd") return imageUrl(id, picture.value);
  const sha = review.value?.sources[index.value]?.sha256;
  return sha
    ? "/api/collections/" +
        encodeURIComponent(id) +
        "/desktop?refs=" +
        encodeURIComponent([picture.value, format.value, sha].join(":"))
    : "";
});
let controller: AbortController | undefined;
const cancel = () => controller?.abort();
let expiry: ReturnType<typeof setTimeout>;
let requested = "";
onBeforeUnmount(close);
function close() {
  stopAnalysis();
  cancel();
  invalidate();
}
function invalidate() {
  clearTimeout(expiry);
  if (review.value?.site)
    void fetch("/api/desktop-drafts", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "dismiss",
        draft: { id: draft.value.id },
        reviewId: review.value.reviewId,
      }),
    }).catch(() => {});
  review.value = undefined;
  rights.value = false;
  format.value = "qhd";
  message.value = "";
}
watch(draft, invalidate, { deep: true, flush: "sync" });
watch(() => draft.value.works.map(selected).join("|"), invalidate);
watch(index, () => {
  format.value = "qhd";
  zoom.value = false;
});
const removed = new Map<string, DesktopChoice>();
function load(id: string) {
  removed.clear();
  const found = saved.value.find((d) => d.id === id);
  draft.value = found ? JSON.parse(JSON.stringify(found)) : empty();
  if (!found && props.collectionId) {
    collection.value = props.collectionId;
    for (const row of sourceRows.value) add(row.frame, row.collectionId);
  }
  index.value = 0;
  reload();
}
function add(frame: number, collectionId: string) {
  const row = sourceRows.value.find((r) => r.collectionId === collectionId && r.frame === frame);
  if (!row || inDraft(collectionId, frame)) return;
  const d = draft.value;
  const fresh = newChoice(row.collectionId, row.frame);
  const w = removed.get(frameKey(fresh)) ?? fresh;
  removed.delete(frameKey(fresh));
  d.works.push(w);
  if (!d.cover) {
    d.cover = frameKey(w);
    record(d, "cover", { source: "local" });
  }
  index.value = d.works.length - 1;
}
function move(step: number) {
  const list = draft.value.works;
  const [w] = list.splice(index.value, 1);
  index.value += step;
  list.splice(index.value, 0, w);
}
function remove() {
  const d = draft.value;
  const [w] = d.works.splice(index.value, 1);
  delete w.approval;
  removed.set(frameKey(w), w);
  if (frameKey(w) === d.cover) {
    d.cover = d.works.length ? frameKey(d.works[0]) : "";
    record(d, "cover", { source: "local" });
  }
  index.value = Math.max(0, index.value - 1);
}
function region(event: PointerEvent) {
  if (!protect.value || review.value || busy.value || !work.value) return;
  const el = event.currentTarget as HTMLImageElement;
  const r = el.getBoundingClientRect();
  const x = (event.clientX - r.left) / r.width,
    y = (event.clientY - r.top) / r.height;
  const target = work.value;
  el.setPointerCapture(event.pointerId);
  el.onpointercancel = () => {
    el.onpointerup = null;
  };
  el.onpointerup = (end) => {
    el.onpointerup = null;
    if (review.value || busy.value || target !== work.value) return;
    const u = Math.min(1, Math.max(0, (end.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (end.clientY - r.top) / r.height));
    const box = { x: Math.min(x, u), y: Math.min(y, v), width: Math.abs(u - x), height: Math.abs(v - y) };
    if (box.width > 0.001 && box.height > 0.001 && (target.protectedAreas?.length ?? 0) < 64) {
      (target.protectedAreas ??= []).push(box);
      markManual(target, "protectedAreas");
    }
  };
}
function focus(event: MouseEvent) {
  if (protect.value) return;
  if (review.value || busy.value) return;
  const r = (event.currentTarget as HTMLElement).getBoundingClientRect();
  work.value.focus = { x: (event.clientX - r.left) / r.width, y: (event.clientY - r.top) / r.height };
  markManual(work.value, "focus");
}
async function request(action: string) {
  const response = await fetch("/api/desktop-drafts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller?.signal,
    body: JSON.stringify({
      action,
      draft: draft.value,
      reviewId: review.value?.reviewId,
      base: review.value?.site?.base,
      catalogSha256: review.value?.site?.catalogSha256,
      rights: rights.value,
      publicOnly: rights.value,
    }),
  });
  if (!response.ok) throw Error((await response.json()).error || "Не удалось выполнить действие.");
  return action === "confirm" ? response.blob() : response.json();
}
async function run(action: string) {
  if (busy.value) return;
  controller = new AbortController();
  busy.value = action;
  message.value = "";
  try {
    if (action === "list") {
      saved.value = await request("list");
      collection.value = props.collectionId || available.value[0]?.id || "";
      load(requested || (props.collectionId ? "" : saved.value[0]?.id || ""));
      requested = "";
    } else if (action === "publish") {
      await request("publish");
      window.dispatchEvent(new Event("publication"));
      dialog.value?.close();
      go("library");
    } else if (action === "delete") {
      if (!window.confirm("Удалить этот черновик Desktop?")) return;
      await request("delete");
      saved.value = saved.value.filter((d) => d.id !== draft.value.id);
      load("");
    } else if (action === "confirm") {
      const url = URL.createObjectURL(await request("confirm"));
      const a = document.createElement("a");
      a.href = url;
      a.download = "desktop-edition.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      invalidate();
      message.value = "Пакет скачан для локального импорта. Публикаций нет.";
    } else {
      const updated: DesktopDraft = await request("save");
      draft.value = updated;
      saved.value = [JSON.parse(JSON.stringify(updated)), ...saved.value.filter((d) => d.id !== updated.id)];
      if (action === "refresh") {
        await refreshPublishing("desktop", controller.signal);
        await loadTopics();
      }
      if (["review", "preview", "refresh"].includes(action)) {
        const result: DesktopReview = await request(action === "review" ? "review" : "preview");
        review.value = result;
        if (result.sources.some((s, i) => s.file !== selected(updated.works[i])))
          throw Error("Best изменился. Обновите коллекцию и проверьте выпуск снова.");
        if (result.site) {
          topics.value = result.site.availableThemes;
          expiry = setTimeout(
            () => {
              invalidate();
              message.value = "Предпросмотр истёк. Подготовьте его заново.";
            },
            Math.max(0, Date.parse(result.site.preview.expiresAt) - Date.now()),
          );
        }
      } else message.value = "Черновик сохранён · ревизия " + updated.revision;
    }
  } catch (e) {
    invalidate();
    message.value = controller.signal.aborted ? "Проверка отменена." : (e as Error).message;
  } finally {
    busy.value = "";
  }
}
defineExpose({
  open: (key: string) => {
    requested = key.slice("desktop:".length);
    open();
  },
});
const topics = ref<string[]>();
async function loadTopics() {
  const settings = await fetch("/api/publishing").then(r => r.json()).catch(() => undefined);
  const metadata = settings?.last?.desktop?.data?.releaseMetadata;
  topics.value = metadata?.capability === "desktop.releaseMetadata.v1" ? metadata.themes : undefined;
}
function toggleTheme(theme: string) {
  const selected = draft.value.themes ?? [];
  draft.value.themes = selected.includes(theme) ? selected.filter(t => t !== theme) : [...selected, theme];
}
function open() {
  void loadTopics();
  dialog.value?.showModal();
  desktop.value = false;
  zoom.value = false;
  protect.value = false;
  invalidate();
  void run("list");
}
</script>

<template>
  <button class="btn sm" :disabled="pending" @click="open">
    {{ collectionId ? "Выпуск Desktop" : "Desktop · черновики" }}
  </button>
  <Teleport to="body">
    <dialog ref="dialog" class="edition" aria-label="Выпуск Desktop" @close="close">
      <header>
        <strong>Выпуск Desktop</strong>
        <select
          aria-label="Открыть черновик"
          :value="draft.id"
          :disabled="!!busy"
          @change="load(($event.target as HTMLSelectElement).value)"
        >
          <option value="">Новый выпуск</option>
          <option v-for="d in saved" :key="d.id" :value="d.id">
            {{ d.title || "Без названия" }} · {{ d.works.length }} · {{ d.id.slice(0, 6) }}
          </option>
        </select>
        <button v-if="draft.id && !review" :disabled="!!busy" @click="run('delete')">Удалить черновик</button>
        <button class="close" aria-label="Закрыть" @click="dialog?.close()">
          <ReviewIcon name="close" />
        </button>
      </header>
      <div class="columns">
        <main>
          <nav v-if="work">
            <button :aria-pressed="!desktop" @click="desktop = false">Clean</button>
            <button :aria-pressed="desktop" @click="desktop = true">Desktop</button>
            <button :aria-pressed="zoom" @click="zoom = !zoom">100%</button>
            <select v-model="format" aria-label="Разрешение" :disabled="!media">
              <option value="qhd">QHD · 2560×1440</option>
              <option v-if="media" value="fullHd">Full HD · 1920×1080</option>
              <option v-if="media?.uhd" :value="work.method">4K · 3840×2160</option>
            </select>
          </nav>
          <div class="stage">
            <div v-if="source" class="screen" :style="zoom ? { width: formats[format].width + 'px' } : {}">
              <img :src="source" :alt="work.alt" draggable="false" @pointerdown="region" @click="focus" />
              <template v-if="!review">
                <span
                  v-for="(box, n) in work.protectedAreas"
                  :key="n"
                  class="box"
                  :style="{
                    left: 100 * box.x + '%',
                    top: 100 * box.y + '%',
                    width: 100 * box.width + '%',
                    height: 100 * box.height + '%',
                  }"
                ></span>
              </template>
              <i
                v-if="work.focus && !review"
                :style="{ left: 100 * work.focus.x + '%', top: 100 * work.focus.y + '%' }"
              ></i>
              <div v-if="desktop" class="icons" aria-hidden="true"><b>PC</b><b>Files</b><b>Photos</b></div>
              <div v-if="desktop" class="bar" aria-hidden="true"><b></b><b></b><b></b><b></b><b></b></div>
            </div>
            <p v-else>Добавьте кадры из горизонтальных коллекций.</p>
          </div>
          <nav class="strip">
            <button
              v-for="(w, i) in draft.works"
              :key="frameKey(w)"
              :aria-pressed="index === i"
              @click="index = i"
            >
              <img
                v-if="selected(w)"
                :src="mediaUrl(w, 'thumb') || thumbUrl(w.collection, selected(w)!)"
                alt=""
              />
              {{ i + 1 }} {{ draft.cover === frameKey(w) ? "★" : "" }}
            </button>
          </nav>
          <template v-if="!review">
            <nav v-if="work">
              <button :disabled="!index || !!busy" @click="move(-1)">← Раньше</button>
              <button :disabled="index === draft.works.length - 1 || !!busy" @click="move(1)">Позже →</button>
              <button
                :disabled="!!busy || draft.cover === frameKey(work)"
                @click="
                  draft.cover = frameKey(work);
                  markManual(draft, 'cover');
                "
              >
                На обложку
              </button>
              <button :disabled="!!busy" @click="remove">Убрать</button>
            </nav>
            <nav>
              <select v-model="collection" aria-label="Добавить из коллекции">
                <option v-for="c in available" :key="c.id" :value="c.id">{{ titleOf(c) }}</option>
              </select>
              <button
                v-for="r in sourceRows"
                :key="r.collectionId + ':' + r.frame"
                :disabled="!!busy || inDraft(r.collectionId, r.frame)"
                @click="add(r.frame, r.collectionId)"
              >
                + Кадр {{ r.frame }}
              </button>
            </nav>
          </template>
        </main>
        <fieldset v-if="!review" :disabled="!!busy">
          <template v-if="work">
            <nav class="assist">
              <button v-if="!loading" class="btn primary" :disabled="!canAnalyze" @click="analyze(true)">
                Заполнить через Vision
              </button>
              <button
                v-else
                @click="
                  stopAnalysis();
                  status = 'Отменено';
                "
              >
                Отменить анализ
              </button>
              <small>Заполнено {{ progress }}</small>
            </nav>
            <small role="status">{{ status }}</small>
            <small v-if="!canAnalyze && !loading">Для Vision нужны доступный QHD и словарь сайта.</small>
            <small v-if="issues.length" class="hint">{{ issues.join(" · ") }}</small>
            <details>
              <summary>Автозаполнение и закрепление</summary>
              <small
                >Повторный анализ сохраняет ручные и закреплённые поля. Для замены одного текста сравните
                варианты.</small
              >
              <button :disabled="loading" @click="analyze(false, undefined, '', true)">
                Заполнить пустые поля
              </button>
              <nav v-if="canAnalyze && !loading">
                <button @click="analyze(true, undefined, 'title')">Обновить название выпуска</button>
                <button @click="analyze(true, undefined, 'description')">Обновить описание</button>
                <button @click="analyze(true, work)">Обновить эту работу</button>
                <button @click="analyze(true, work, 'title')">Другое название работы</button>
                <button @click="analyze(true, work, 'alt')">Предложить Alt</button>
              </nav>
              <nav>
                <button @click="lockRelease(true)">Принять и закрепить</button>
                <button @click="lockRelease(false)">Снять все закрепления</button>
                <button @click="setLock(work, false)">Снять у работы</button>
              </nav>
              <div v-for="(target, n) in [draft, work]" :key="n" class="locks">
                <strong>{{ n ? "Текущая работа" : "Выпуск" }}</strong>
                <button
                  v-for="name in fieldsFor(target)"
                  :key="name"
                  :aria-pressed="locked(target, name)"
                  :disabled="label(target, name) === 'Не заполнено'"
                  @click="setLock(target, !locked(target, name), name)"
                >
                  {{ fieldNames[name] }} · {{ label(target, name) }} ·
                  {{ locked(target, name) ? "Снять" : "Закрепить" }}
                </button>
              </div>
            </details>
            <small v-if="draft.suggestions?.note"
              >Темы · только в черновике · {{ draft.suggestions.note }}</small
            >
            <small v-if="draft.cover"
              >Обложка · {{ label(draft, "cover") }} · кадр
              {{ draft.works.findIndex((w) => frameKey(w) === draft.cover) + 1 }}</small
            >
            <small v-if="work.suggestions?.note">{{ work.suggestions.note }}</small>
            <small v-if="premium">Premium QHD · режим определит проверка сайта</small>
          </template>
          <label
            >Название выпуска · {{ label(draft, "title")
            }}<input
              v-model.trim="draft.title"
              @input="markManual(draft, 'title')"
              maxlength="300"
              placeholder="Desktop collection"
          /></label>
          <label
            >Описание · {{ label(draft, "description") }} · до 300 знаков для сайта<textarea
              v-model="draft.description"
              @input="markManual(draft, 'description')"
              maxlength="2000"
              rows="2"
            ></textarea>
          </label>
          <details v-if="topics || draft.themes?.length" class="topics">
            <summary>Темы выпуска · {{ draft.themes?.join(" → ") || "выбрать" }}</summary>
            <div>
            <button v-for="theme in new Set([...(draft.themes ?? []), ...(topics ?? [])])"
              :key="theme" type="button" class="btn sm" :aria-pressed="!!draft.themes?.includes(theme)"
              @click="toggleTheme(theme)">{{ draft.themes?.includes(theme) ? '✓ ' : '' }}{{ theme }}</button>
            </div>
          </details>
          <small v-if="!topics">Пока сайт не подтвердил поддержку, описание и темы остаются в черновике.</small>
          <template v-if="work">
            <strong
              >Работа {{ index + 1 }} ·
              {{ activeCollection?.generation?.contentMode === "scenery" ? "Scenery" : "Character" }}</strong
            >
            <label
              >Вариант<select
                v-model="work.manual"
                @change="
                  delete work.version;
                  delete work.approval;
                "
              >
                <option value="">
                  Авто ·
                  {{
                    activeCollection?.selections[work.frame] === activeRow?.automatic.variant
                      ? "Best"
                      : "Первый"
                  }}
                  №{{ activeRow?.automatic.variant }}
                </option>
                <option v-for="o in activeRow?.options" :key="o.file" :value="o.file">
                  Вариант {{ o.variant }}
                </option>
              </select></label
            >
            <label
              >Источник QHD
              <select
                v-model="work.version"
                @change="
                  delete work.approval;
                  work.method = 'off';
                "
              >
                <option :value="undefined">
                  Выбор из Library{{ currentInfo?.version === "original" ? " · Native QHD · 2560×1440" : "" }}
                </option>
                <option v-if="versions[frameKey(work)]?.includes('original')" value="original">
                  Native QHD · 2560×1440
                </option>
                <option
                  v-for="v in versions[frameKey(work)]?.filter((v) => v !== 'original')"
                  :key="v"
                  :value="v"
                >
                  Premium · {{ v }} · 2560×1440
                </option>
              </select>
            </label>
            <label v-if="currentInfo?.approval"
              ><input
                type="checkbox"
                :checked="work.approval === currentInfo.approval"
                @change="
                  work.approval = ($event.target as HTMLInputElement).checked
                    ? currentInfo.approval
                    : undefined
                "
              />Одобряю Premium QHD · {{ work.version }} · 1280×720 → 2560×1440</label
            >
            <label
              >Название работы · {{ label(work, "title")
              }}<input v-model.trim="work.title" @input="markManual(work, 'title')" maxlength="300"
            /></label>
            <label
              >Alt-текст · {{ label(work, "alt")
              }}<textarea
                v-model.trim="work.alt"
                @input="markManual(work, 'alt')"
                maxlength="300"
                rows="2"
              ></textarea>
            </label>
            <label
              >Full HD + QHD<select v-model="work.method" :disabled="!!currentInfo?.approval">
                <option value="off">Без 4K</option>
                <option value="ai">4K · AI Enhanced</option>
                <option value="classic">4K · Classic</option>
              </select></label
            >
            <button
              v-if="work.focus"
              @click="
                delete work.focus;
                markManual(work, 'focus');
              "
            >
              Сбросить фокус
            </button>
            <details @toggle="protect = false">
              <summary>Палитра и защищённые области</summary>
              <nav>
                <input
                  v-for="(_, i) in work.palette"
                  :key="i"
                  type="color"
                  v-model="work.palette![i]"
                  @input="markManual(work, 'palette')"
                  :aria-label="'Цвет ' + (i + 1)"
                />
                <button
                  :disabled="(work.palette?.length ?? 0) >= 8"
                  @click="
                    (work.palette ??= []).push('#7884cf');
                    markManual(work, 'palette');
                  "
                >
                  + Цвет
                </button>
                <button
                  @click="
                    delete work.palette;
                    markManual(work, 'palette');
                  "
                >
                  Автоцвет
                </button>
              </nav>
              <button :aria-pressed="protect" @click="protect = !protect">
                {{ protect ? "Выделите область мышью" : "Защитить область" }}
              </button>
              <button
                v-if="work.protectedAreas?.length"
                @click="
                  work.protectedAreas.pop();
                  markManual(work, 'protectedAreas');
                "
              >
                Убрать последнюю
              </button>
            </details>
            <small
              >Задайте фокус кликом по изображению. Названия и Alt — на английском. Все разрешения доступны
              после проверки.</small
            >
          </template>
        </fieldset>
        <aside v-else>
          <strong>{{ review.edition.release.title }} · {{ review.edition.works.length }} работ</strong>
          <small
            >Desktop v{{ review.edition.version }} · черновик {{ review.revision
            }}{{ review.site ? " · сайт " + review.site.revision : "" }} · main
            {{ review.base.slice(0, 8) }}</small
          >
          <p v-if="review.edition.release.description">{{ review.edition.release.description }}</p>
          <strong v-if="review.edition.release.themes">{{ review.edition.release.themes.join(" · ") }}</strong>
          <small v-if="!review.site?.availableThemes && (draft.description || draft.themes?.length)">
            Описание и темы остались в черновике и не вошли в пакет.
          </small>
          <template v-if="review.site">
            <strong v-if="premium">{{ review.site.dryRun ? "Пробная проверка" : "Публикация Premium QHD v2" }}</strong>
            <a
              class="btn primary"
              target="_blank"
              rel="noopener noreferrer"
              :href="review.site.preview.release"
              >Открыть Desktop Gallery ↗</a
            >
            <small
              >До {{ new Date(review.site.preview.expiresAt).toLocaleTimeString() }} ·
              {{ review.site.entry.release.slug }}</small
            >
            <strong v-for="change in review.site.changes" :key="change">{{ change }}</strong>
          </template>
          <p v-if="review.sources.some((s) => s.cleaned)">
            Из PNG удалены метаданные. Пиксели совпадают, SHA-256 изменён.
          </p>
          <div v-for="(w, i) in review.edition.works" :key="w.id">
            <button :aria-pressed="index === i" @click="index = i">
              {{ i + 1 }} · {{ w.title }} · №{{ review.sources[i].variant }}
            </button>
            <a
              v-if="review.site"
              target="_blank"
              rel="noopener noreferrer"
              :href="review.site.preview.release + '?view=' + review.site.entry.works[i].slug"
              >{{ review.site.entry.works[i].slug }} ↗</a
            >
            <small
              >{{ w.alt }} · Full HD + QHD · {{ w.proof ? "Premium " + draft.works[i].version : "Native" }}
              {{
                w.downloads.uhd ? " + 4K " + (draft.works[i].method === "ai" ? "AI Enhanced" : "Classic") : ""
              }}</small
            >
          </div>
          <details>
            <summary>Файлы и SHA-256</summary>
            <pre>{{ JSON.stringify(review, null, 2) }}</pre>
          </details>
          <label v-if="!review.site?.dryRun"
            ><input v-model="rights" type="checkbox" />
            {{
              review.site
                ? "Проверил сайт, подписи и файлы. Разрешаю публичный PR. Слияние вручную."
                : "Только локальный пакет."
            }}
            Права подтверждены. Все работы публичные.</label
          >
        </aside>
      </div>
      <footer>
        <small role="status">{{
          message ||
          (review?.site?.dryRun && "Пробная проверка Premium · публикация отключена") ||
          (busy ? "Обработка…" : review?.site ? "Проверьте работы и разрешения на сайте" : desktopBlock)
        }}</small>
        <button v-if="busy" @click="cancel">Отменить</button>
        <template v-else-if="review">
          <button @click="invalidate">К правкам</button>
          <button
            v-if="review.site && (!premium || review.site.mode === 'publish')"
            class="btn primary"
            :disabled="!rights"
            @click="run('publish')"
          >
            Подтвердить и добавить в очередь
          </button>
          <button v-else-if="!review.site" class="btn primary" :disabled="!rights" @click="run('confirm')">
            Подтвердить и скачать ZIP
          </button>
        </template>
        <template v-else>
          <button @click="run('save')">Сохранить</button>
          <button :disabled="!draft.works.length" @click="run('review')">Проверить для ZIP</button>
          <button
            v-if="message && !message.startsWith('Черновик сохранён')"
            :disabled="!draft.works.length"
            @click="run('refresh')"
          >
            Обновить подключение и повторить
          </button>
          <button class="btn primary" :disabled="!draft.works.length" @click="run('preview')">
            Предпросмотр сайта
          </button>
        </template>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.locks {
  display: grid;
  gap: 4px;
  margin: 8px 0;
}
.locks button {
  white-space: normal;
  text-align: left;
}
.hint {
  color: var(--muted);
  overflow-wrap: anywhere;
}
.assist {
  justify-content: space-between;
}
details nav {
  flex-wrap: wrap;
}

aside a:not(.btn) {
  color: #b8adff;
  font-size: 12px;
  display: block;
  overflow-wrap: anywhere;
}
footer small {
  flex: 1 1 190px;
}
.edition {
  width: min(1480px, 96vw);
  max-height: 96vh;
  box-sizing: border-box;
  padding: 18px 22px;
  background: var(--panel, #191a23);
  color: inherit;
  border: 1px solid #393a49;
  border-radius: 20px;
  overflow: auto;
}
.edition::backdrop {
  background: #070812df;
}
header,
footer,
nav {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
header strong {
  font-size: 20px;
  margin-right: 10px;
}
.close {
  margin-left: auto;
}
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(290px, 25vw, 365px);
  gap: 22px;
  margin: 15px 0;
}
fieldset,
aside,
main {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
aside,
fieldset {
  max-height: 72vh;
  overflow: auto;
  padding-right: 6px;
}
label,
small {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.42;
}
label:not(:has([type="checkbox"])) {
  display: grid;
  gap: 4px;
}
button,
input,
textarea,
select {
  font: inherit;
  font-size: 14px;
  color: inherit;
  min-width: 0;
  background: var(--panel-2, #232332);
  border: 1px solid #414253;
  border-radius: 9px;
  padding: 8px 11px;
}
input,
textarea,
select {
  color: #f3f1fa;
}
select {
  max-width: 320px;
}
.topics {
  flex: none;
  font-size: 13px;
}
.topics summary {
  cursor: pointer;
  line-height: 1.5;
}
.topics div {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.topics button {
  font-size: 12px;
  padding: 5px 8px;
}
fieldset select {
  max-width: 100%;
}
button:enabled:hover,
button[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-2);
}
button.primary {
  background: var(--accent);
  color: #16121f;
  font-weight: 650;
}
button:disabled {
  opacity: 0.5;
}
.stage {
  display: grid;
  align-items: center;
  overflow: auto;
  background: #0c0c14;
  border-radius: 12px;
  aspect-ratio: 16/9;
  grid-template-columns: minmax(0, 1fr);
  text-align: center;
  flex: none;
}
.screen {
  position: relative;
  container-type: inline-size;
}
.screen img {
  display: block;
  width: 100%;
  height: auto;
  cursor: crosshair;
  max-width: none;
}
i {
  border: 2px solid white;
  box-shadow: 0 0 0 2px #151324;
  border-radius: 50%;
  width: 17px;
  height: 17px;
  position: absolute;
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.box {
  position: absolute;
  background: #fff2;
  outline: 1px dashed white;
  pointer-events: none;
}
summary {
  cursor: pointer;
  font-size: 13px;
}
input[type="color"] {
  padding: 1px;
  width: 26px;
  height: 26px;
}
.icons,
.bar {
  position: absolute;
  display: flex;
  pointer-events: none;
}
.icons {
  top: 2%;
  left: 2%;
  flex-direction: column;
  gap: 2cqw;
  color: white;
  text-shadow: 0 1px 3px #000;
  font-size: 1.2cqw;
}
.icons b::before {
  content: "";
  display: block;
  width: 3cqw;
  height: 2.4cqw;
  background: linear-gradient(#ffce6d, #d88225);
  border-radius: 0.32cqw;
  margin: 0 auto 0.45cqw;
}
.icons b:first-child::before {
  background: #429ad9;
  border: 0.2cqw solid white;
}
.icons b:last-child::before {
  background: linear-gradient(45deg, #7774da, #72daed);
}
.bar {
  bottom: 0;
  background: #171728ce;
  backdrop-filter: blur(16px);
  width: 100%;
  height: 7%;
  align-items: center;
  justify-content: center;
  gap: 1.4cqw;
}
.bar b {
  width: 2cqw;
  height: 2cqw;
  border-radius: 0.45cqw;
  background: linear-gradient(40deg, #3b58cf, #46e1fd);
}
.bar b:nth-child(2) {
  width: 11cqw;
  background: #ffffff25;
  border-radius: 2cqw;
}
.bar b:nth-child(3) {
  background: #ffc454;
}
.bar b:nth-child(4) {
  border-radius: 50%;
  background: #32c79a;
}
.strip {
  flex-wrap: nowrap;
  overflow-x: auto;
}
.strip button {
  flex: none;
  padding: 4px;
  display: flex;
  align-items: center;
  gap: 7px;
}
.strip img {
  width: 72px;
  aspect-ratio: 16/9;
  border-radius: 5px;
}
aside small {
  display: block;
  overflow-wrap: anywhere;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
}
footer small {
  flex: 1;
}
@media (max-height: 820px) {
  .edition {
    padding: 10px 16px;
  }
  .columns {
    margin: 10px 0;
  }
  main,
  fieldset {
    gap: 6px;
  }
  .stage {
    max-height: 47vh;
    align-self: center;
    width: min(100%, 83.55vh);
  }
  .strip img {
    width: 55px;
  }
  button,
  input,
  textarea,
  select {
    padding: 6px 9px;
  }
  fieldset,
  aside {
    max-height: 75vh;
  }
}
@media (max-width: 850px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
