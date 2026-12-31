<script setup lang="ts">
import DesktopEdition from "./DesktopEdition.vue";
import { isLandscape, desktopSourceCandidate } from "../../../src/resolution";
import { computed } from "vue";
import { exportUrl, type Collection } from "../api";
import { exportInfo, selectableSingles } from "../lib";
import { pendingExportCount, selectAll } from "../store";
import ReviewIcon from "./ReviewIcon.vue";
import ReleaseDrafts from "./ReleaseDrafts.vue";
import DesktopExport from "./DesktopExport.vue";

const props = defineProps<{ c: Collection }>();
const info = computed(() => exportInfo(props.c));
const pending = computed(() => pendingExportCount[props.c.id]);
const count = computed(() => pending.value ?? info.value.resolved);
</script>

<template>
  <div class="exports">
    <DesktopExport v-if="desktopSourceCandidate(c.generation) && c.frames.some(f=>f.image)" :key="c.id" :c="c" :pending="pending != null" />
    <DesktopEdition v-if="desktopSourceCandidate(c.generation) && c.status==='done' && !c.privateSource" :key="'edition-'+c.id" :collection-id="c.id" :pending="pending != null" />
    <span v-else-if="isLandscape(c.generation) && !desktopSourceCandidate(c.generation)" class="small muted">Для выпуска Desktop нужен нативный оригинал 2560 × 1440.</span>
    <span v-else-if="isLandscape(c.generation)" class="small muted">Выпуск доступен для завершённых публичных коллекций.</span>
    <span v-else-if="c.generation?.contentMode==='scenery'" class="small muted">Публикация локаций пока не поддерживается. Оригиналы можно скачать.</span>
    <ReleaseDrafts v-else-if="c.status === 'done'" :collection-id="c.id" />
    <span v-if="!count || (!info.ready && pending == null)" class="small muted">
      {{ pending === 0 ? "Выберите изображения для скачивания" : info.message }}
    </span>
    <button v-if="selectableSingles(c).length" class="link" :disabled="pending != null" @click="selectAll(c)">Выбрать все</button>
    <a v-if="info.ready && pending == null" class="download" :href="exportUrl(c.id)" download :title="info.message">
      <ReviewIcon name="download" /> ZIP · {{ count }}
    </a>
    <button v-else class="download" disabled><ReviewIcon name="download" /> ZIP{{ count ? " · " + count : "" }}</button>
  </div>
</template>

<style scoped>
.exports { display:flex; flex-wrap:wrap; align-items:center; gap:12px; }
.download { display:inline-flex; align-items:center; gap:7px; padding:8px 12px; font-size:14px; border:0; border-radius:8px; background:var(--accent-soft); color:var(--accent-2); text-decoration:none; white-space:nowrap; }
a.download:hover { background:#cbbfff; color:#181229; }
.download:disabled { background:var(--panel-2); color:var(--muted); }
</style>
