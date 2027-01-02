<script setup lang="ts">
import { ref, computed } from "vue";
import type { DraftView } from "../../../src/releaseDraft";
import Thumb from "./Thumb.vue";
const props = defineProps<{ view: DraftView }>();
const emit = defineEmits<{ edit: [string, object] }>();
const report = computed(() => props.view.review!);
const release = computed(() => report.value.entry.release);
const file = (i: number) => {
  const p = props.view.draft.picks[i];
  return props.view.options.find((o) => o.frame === p.frame && o.variant === p.variant)!;
};
const mode=ref("manual");
const rights = ref(false),
  publicOnly = ref(false);
const bytes = (n: number) => n.toLocaleString("ru-RU") + " Б";
function confirm() {
  if (!rights.value || !publicOnly.value) return;
  emit("edit", "publish", { mode:mode.value, reviewId: report.value.reviewId, rights: true, publicOnly: true });
}
</script>
<template>
  <div class="final">
    <article>
      <div v-if="view.changes" class="changes">
        <b>Что изменилось после подтверждения</b>
        <ul><li v-for="line in view.changes" :key="line">{{ line }}</li></ul>
      </div>
      <small>Финальная проверка · {{ release.publishedAt }}</small>
      <p>Основная тема · <b>{{ release.theme }}</b></p>
      <p v-if="release.themes?.length">Дополнительные · {{ release.themes.slice(1).join(" · ") }}</p>
      <h2>{{ release.title }}</h2>
      <p>{{ release.description }}</p>
      <p>{{ release.swatches.join(" · ") }}</p>
      <section v-for="(w, i) in report.entry.works" :key="w.id">
        <div class="cover">
          <Thumb :id="view.draft.collectionId" :file="file(i).image" :stamp="file(i).stamp"
            :profile="view.draft.picks[i].premium?.profile" :sha256="view.draft.picks[i].sha256" />
        </div>
        <div>
          <h3>{{ i + 1 }}. {{ w.title }} {{ release.cover === w.id ? "· Обложка" : "" }}</h3>
          <small v-if="view.draft.picks[i].premium">Premium · {{ view.draft.picks[i].premium?.profile }}</small>
          <p>{{ w.alt }}</p>
          <p>{{ w.tags.join(", ") }}</p>
          <p>{{ w.palette.join(" · ") }} · {{ w.content === "scenery" ? "Локация" : w.hair }} · {{ w.light }}</p>
          <p>Портрет {{ w.portrait }} · Альбом {{ w.landscape }}</p>
          <small v-for="v in report.frames[i].crops" :key="v.ratio"
            >JPG {{ v.ratio }} · {{ v.width }} × {{ v.height }}{{ v.clockRisk ? " · часы" : ""
            }}{{ v.undersized ? " · узкий кадр" : "" }}</small
          >
          <p>WebP · {{ bytes(report.assets.slice(3 * i, 3 * i + 3).reduce((s, a) => s + a.bytes, 0)) }}</p>
          <p class="warn">{{ view.draft.metadata?.works[view.draft.picks[i].frame].warnings.join(" · ") }}</p>
        </div>
      </section>
      <details>
        <summary>Состав изменений · {{ report.assets.length + 1 }} файлов</summary>
        <p>Изменён · app/src/content/published.json</p>
        <p v-for="a in report.assets" :key="a.url">
          Новый · app/public/{{ a.url.slice(2) }} · {{ bytes(a.bytes) }}
        </p>
      </details>
    </article>
    <aside>
      <h3>✓ Проверено NeuroDreamsVerse</h3>
      <p>MaksimOrekhov/neuro-dreams-verse · Pull Request → main</p>
      <p>{{ report.entry.works.length }} работ · WebP всего {{ bytes(report.bytes) }}</p>
      <a :href="report.preview.release" target="_blank" rel="noreferrer">Страница выпуска ↗</a>
      <a :href="report.preview.url" target="_blank" rel="noreferrer">Главная и каталог ↗</a>
      <p>
        Локальный просмотр доступен до {{ new Date(report.preview.expiresAt).toLocaleTimeString("ru-RU") }} или до
        изменения выпуска.
      </p>
      <p>При отправке ветка и содержимое Pull Request могут стать публичными ещё до слияния.</p>
      <select class="input" aria-label="Режим публикации" v-model="mode" @change="rights=publicOnly=false">
        <option value="manual">Создать PR · ручное слияние</option>
        <option value="auto">Автослияние · недоступно</option>
      </select>
      <p v-if="mode==='auto'" class="warn">Разрешаю слияние только этой версии после проверок. Сейчас автослияние недоступно. PR нужно будет объединить вручную.</p>
      <p v-else>После проверок вы сами решаете, когда слить PR.</p>
      <label><input type="checkbox" v-model="rights" /> У меня есть право публиковать выбранные работы</label>
      <label><input type="checkbox" v-model="publicOnly" /> Выпуск не содержит приватных материалов</label>
      <button
        class="btn primary"
        type="button"
        :disabled="!rights || !publicOnly || !!view.draft.approval"
        @click="confirm"
      >
        {{ mode==="auto"?"Создать PR без автослияния":"Создать Pull Request" }}
      </button>
      <small>Ход отправки останется в Библиотеке.</small>
      <button class="link" @click="emit('edit', 'dismiss', {})">Вернуться к редактированию</button>
    </aside>
  </div>
</template>
<style scoped>
.changes {
  overflow-wrap: anywhere;
  padding: 14px;
  margin-bottom: 16px;
  background: var(--bg);
  border-radius: 12px;
}
.changes ul { padding-left: 20px; margin-bottom: 0; }
.final {
  display: grid;
  grid-template-columns: 1fr minmax(320px, 29%);
  min-height: 0;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
article,
aside {
  overflow: auto;
  padding: clamp(18px, 2.4vw, 48px);
}
article {
  background: var(--bg);
}
aside select {width:100%;font-size:14px}
aside > * {
  display: block;
  margin-bottom: 12px;
}
section {
  display: grid;
  grid-template-columns: 22% 1fr;
  gap: 24px;
  padding: 24px 0;
  border-bottom: 1px solid var(--line);
}
.cover :deep(img) {
  width: 100%;
  border-radius: 12px;
}
a,
h3 {
  color: var(--accent-2);
}
h2 {
  font-size: 30px;
}
small,
p {
  color: var(--text-2);
  margin: 7px 0;
}
small {
  display: block;
}
summary {
  cursor: pointer;
  padding: 14px 0;
}
@media(max-height:850px){
aside{padding:14px 18px;font-size:13px;line-height:1.35}
aside > *{margin:0 0 9px}
}
</style>
