<script setup lang="ts">
import { onMounted, onBeforeUnmount, watch, nextTick } from "vue";
import { studio as s, pack, dirty, loading, failure, fetchPack, back } from "./state";
import Gallery from "./Gallery.vue";
import Series from "./Series.vue";
import Composition from "./Composition.vue";
import "./poses.css";
const history: HTMLElement[] = [];
watch(
  () => (s.edit ? 2 : s.gallery ? 1 : 0),
  (now, old) => {
    if (now > old) {
      history.push(document.activeElement as HTMLElement);
      nextTick(() =>
        document
          .querySelector<HTMLElement>('.ps-page section:not([style*="display: none"]) input')
          ?.focus({ preventScroll: true }),
      );
    } else {
      const el = history.pop();
      nextTick(() => el?.focus({ preventScroll: true }));
    }
  },
  { flush: "pre" },
);
function key(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    if (s.edit || s.gallery || !dirty.value || window.confirm("Отменить изменения серии?")) back();
  }
}
onMounted(() => document.addEventListener("keydown", key));
onBeforeUnmount(() => document.removeEventListener("keydown", key));
</script>
<template>
  <div class="ps-page">
    <div class="ps-empty" v-if="s.conflict">
      Изменения в другом окне. Обновите страницу для восстановления черновика.
    </div>
    <div class="ps-empty" v-else-if="loading">Загрузка поз…</div>
    <div class="ps-empty" v-else-if="failure || !pack.poses.length">
      {{ failure || "Библиотека пуста" }} <button class="btn" @click="fetchPack">Обновить</button
      ><button class="btn" @click="back">Вернуться</button>
    </div>
    <template v-else>
      <Series v-if="s.work" v-show="!s.gallery && !s.edit" />
      <Gallery v-if="s.gallery" v-show="!s.edit" />
      <Composition v-if="s.edit" />
    </template>
  </div>
</template>
