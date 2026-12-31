<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { thumbUrl } from "../api";
import { premiumImageUrl } from "../preferred";
import { app } from "../store";
import { thumbnailRetry } from "../thumbRetry";

const props = defineProps<{ id: string; file: string; alt?: string; eager?: boolean; stamp?: number; profile?: string; sha256?: string }>();
const emit = defineEmits<{ ready: [] }>();
// Strict preview endpoint never falls back to the full PNG.
const src = computed(() => props.profile
  ? premiumImageUrl(props.id,props.file,props.profile,true,props.sha256)
  : thumbUrl(props.id, props.file) + "?preview=1" + (props.stamp ? "&v=" + props.stamp : ""));
const state = ref<"loading" | "ready" | "waiting" | "failed">("loading");
const revision = ref(0);
function reload() {
  state.value = "loading";
  revision.value++;
}
const retry = thumbnailRetry(reload, () => state.value = "failed");
function failed(event: Event) {
  const img = event.target as HTMLImageElement;
  if (!img.isConnected) return;
  state.value = "waiting";
  // Resource Timing may omit the HTTP status. Never issue a separate probe.
  const entry = performance.getEntriesByName(img.src, "resource").at(-1) as PerformanceResourceTiming | undefined;
  retry.failed(entry?.responseStatus);
}
function resume() {
  if (state.value !== "failed" && state.value !== "waiting") return;
  retry.reset();
  reload();
}
watch(src, () => { retry.reset(); reload(); });
watch(() => app.connection === "ok", online => { if (online) resume(); });
// Only failed thumbnails need a browser connectivity listener.
watch(state, (value, _, cleanup) => {
  if (value !== "failed" && value !== "waiting") return;
  window.addEventListener("online", resume);
  cleanup(() => window.removeEventListener("online", resume));
});
onUnmounted(retry.reset);
</script>

<template>
  <img v-if="state === 'loading' || state === 'ready'" :key="revision" :src="src"
    @load="state = 'ready'; emit('ready')" :alt="alt ?? ''" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="failed" />
  <span v-else class="missing" @click.stop>
    <span v-if="state === 'failed'" role="button" tabindex="0" title="Повторить загрузку превью"
      @click.stop="resume" @keydown.enter.stop.prevent="resume" @keydown.space.stop.prevent="resume">Повторить</span>
    <template v-else>…</template>
  </span>
</template>

<style scoped>
[role=button] { cursor:pointer; color:var(--accent-2); overflow-wrap:anywhere; }
img { width: 100%; height: 100%; object-fit: contain; display: block; }
.missing { position: absolute; inset: 0; display: grid; container-type: inline-size; place-items: center; font-size: 12px; color: var(--bad); background: repeating-linear-gradient(135deg, var(--panel-2) 0 8px, #1c1f29 8px 16px); text-align: center; padding: 4px; }
@container (width < 76px) { [role=button] { font-size:0; } [role=button]::before { content:"↻"; font-size:16px; } }
</style>
