<script setup lang="ts">
import { computed, reactive } from "vue";
import type { Collection, Frame, RunState } from "../api";
import { pad2 } from "../lib";
import ImageActions from "./ImageActions.vue";
import Thumb from "./Thumb.vue";

const loaded = reactive(new Set<string>());
const props = defineProps<{ c?: Collection; run: RunState }>();
defineEmits<{ move: [frame: number, variant: number]; panel: [section: "more" | "feedback" | "prompt", f: Frame] }>();

// Model order in the queue is not frame order. Keep the same slot for each
// (frame, variant) from planning through the last manifest refresh.
const slots = computed(() => {
  const r = props.run;
  const offset = Number(!!r.includesOriginal);
  return Array.from({ length: r.frames * r.variations + offset }, (_, i) => {
    const original = offset === 1 && i === 0;
    const frame = r.regeneration?.frame ?? (original ? 1 : Math.floor((i - offset) / r.variations) + 1 + offset);
    const variant = r.regeneration?.variant ?? (original ? 1 : (i - offset) % r.variations + 1);
    const f = props.c?.frames.find(x => x.frame === frame && x.variant === variant);
    const failed = f?.status === "failed" || f?.status === "timeout";
    const active = r.status === "generating" && r.collectionId === props.c?.id && f?.status === "submitted";
    const text = failed ? f.status === "timeout" ? "Нет ответа" : "Ошибка"
      : r.errorCode === "RUN_CANCELLED" ? "Отменено"
      : r.status === "failed" ? "Не создано"
      : active ? "Генерируется…" : r.status === "completed" ? "Загрузка…" : "В очереди";
    return { frame, variant, f, failed, active, text, original };
  });
});
</script>

<template>
  <div class="slots" :class="'n' + slots.length">
    <article v-for="{ frame, variant, f, failed, active, text, original } in slots" :key="frame + '-' + variant">
      <button v-if="c && f?.image && f.status === 'done'" class="picture" :aria-disabled="!loaded.has(f.image)" :aria-label="'Открыть кадр ' + frame + ', вариант ' + variant" @click="loaded.has(f.image) && $emit('move', frame, variant)">
        <Thumb :id="c.id" :file="f.image" @ready="loaded.add(f.image)" :alt="'Кадр ' + frame" />
      </button>
      <div v-else class="picture waiting" :class="{ active, failed }">
        <span v-if="active" class="spinner" />
        <span v-else class="number">{{ pad2(frame) }}</span>
        {{ text }}
      </div>
      <div class="caption">
        <b>{{ pad2(frame) }}<template v-if="original"> · Оригинал</template><template v-else-if="run.variations > 1 || run.regeneration"> · {{ variant }}</template></b>
        <ImageActions v-if="c && f?.image && f.status === 'done' && loaded.has(f.image)" :c="c" :f="f" :multiple="c.frames.some(x => x.frame === frame && x.variant !== variant)"
          @panel="(section, target) => $emit('panel', section, target)" />
      </div>
    </article>
  </div>
</template>

<style scoped>
.slots { display:grid; gap:20px clamp(12px,1.1vw,22px); grid-template-columns:repeat(4,minmax(0,1fr)); justify-content:center; }
.n1 { grid-template-columns:minmax(0, 440px); }
.n2 { grid-template-columns:repeat(2,minmax(0, 440px)); }
.n3 { grid-template-columns:repeat(3,minmax(0, 440px)); }
article { width:100%; min-width:0; max-width:max(360px,calc((100dvh - 292px) * .662)); justify-self:center; }
.picture { display:block; position:relative; width:100%; padding:0; border:0; border-radius:12px; overflow:hidden; background:#101115; aspect-ratio:45/68; }
.picture :deep(img) { position:absolute; inset:0; }
button.picture[aria-disabled=false] { cursor:zoom-in; }
button.picture:hover { outline:2px solid var(--accent-2); }
.waiting { display:grid; place-content:center; justify-items:center; gap:9px; color:var(--muted); font-size:14px; background:#121319; border:1px solid #22242d; }
.number { font-size:26px; font-weight:500; color:#515462; letter-spacing:-1px; }
.active { color:#c6baff; background:linear-gradient(155deg,#1d1b2b,#16161f); border-color:#4f4769; }
.active .spinner { width:24px; height:24px; }
.failed { color:var(--bad); }
.caption { display:flex; align-items:center; justify-content:space-between; height:38px; margin-top:7px; color:var(--muted); font-size:13px; font-variant-numeric:tabular-nums; }
.caption b { white-space:nowrap; padding-left:3px; }
@media (max-width:1280px) {
  .caption :deep(.actions button) { width:32px; }
}
@media (max-width:1100px) {
  .slots:not(.n1) { grid-template-columns:repeat(2,minmax(0,1fr)); }
  article { max-width:100%; }
}
@media (max-width:580px) {
  .slots:not(.n1) { grid-template-columns:minmax(0,1fr); }
  .caption :deep(.actions button) { width:min(38px,12vw); }
}
</style>
