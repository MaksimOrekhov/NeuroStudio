import { computed, ref, watch, onBeforeUnmount, type Ref } from "vue";
import {
  frameKey,
  type DesktopDraft,
  type DesktopChoice,
  type SuggestionState,
} from "../../src/desktopEdition";

type Item = Pick<
  DesktopChoice,
  "title" | "alt" | "focus" | "palette" | "protectedAreas" | "version" | "approval"
> & {
  key: string;
  sha: string;
  file: string;
  warning?: string;
  tags?: string[];
};
type Response = {
  works: Item[];
  title: string;
  description: string;
  cover: number;
  available?: boolean;
  theme?: { vision: string | string[]; advice?: { reason: string } };
  value: string;
  elapsed: number;
};
type Target = DesktopDraft | DesktopChoice;
const get = (target: Target, key: string) => Reflect.get(target, key);
export function suggest(
  target: Target,
  values: Record<string, unknown>,
  key: string,
  vision: boolean,
  note = "",
  emptyOnly = false,
) {
  const old = target.suggestions;
  if (!vision && old?.key === key && !emptyOnly) return;
  const state: SuggestionState = {
    key,
    vision,
    values: { ...old?.values },
    note,
    accepted: old?.key === key && old.accepted,
  };
  for (const [name, value] of Object.entries(values)) {
    const current = get(target, name);
    if (value === undefined || state.accepted || old?.accepted) continue;
    if (
      (!current && (emptyOnly || !old?.values[name])) ||
      (!emptyOnly && JSON.stringify(current) === old?.values[name])
    ) {
      Reflect.set(target, name, value);
      state.values[name] = JSON.stringify(value);
    }
  }
  if (old?.accepted && old.key !== key) state.values = {};
  target.suggestions = state;
}
export function desktopSuggestions(
  draft: Ref<DesktopDraft>,
  selected: (w: DesktopChoice) => string | undefined,
) {
  const options = ref<Record<string, string[]>>({});
  const info = ref<Record<string, Item>>({}),
    status = ref(""),
    available = ref(false),
    loading = ref(false);
  const premium = computed(() => draft.value.works.some((w) => w.version && w.version !== "original"));
  let request: AbortController | undefined, timer: ReturnType<typeof setTimeout>;
  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
    loading.value = false;
  }
  onBeforeUnmount(cancel);
  function label(target: Target, field: string) {
    const s = target.suggestions;
    if (!get(target, field)) return "Не заполнено";
    if (JSON.stringify(get(target, field)) !== s?.values[field]) return "Вручную";
    return s.accepted ? "Принято" : s.vision ? "Vision" : "Локально";
  }
  function mediaUrl(w: DesktopChoice, size: string) {
    const i = info.value[frameKey(w)];
    if (!i?.approval || !w.version || i.version !== w.version) return "";
    return (
      "/api/desktop-image?" +
      new URLSearchParams({
        collection: w.collection,
        frame: String(w.frame),
        manual: i.file,
        version: w.version,
        hash: i.sha,
        size,
      })
    );
  }
  const sources = () =>
    draft.value.works
      .map((w) => [frameKey(w), selected(w), w.version].join("/"))
      .sort()
      .join("|");
  function reload() {
    cancel();
    info.value = {};
    options.value = {};
    if (!draft.value.works.length) return;
    status.value = "Локальный анализ…";
    timer = setTimeout(() => void analyze(), 180);
  }
  watch(sources, reload);
  async function analyze(vision = false, single?: DesktopChoice, field = "", emptyOnly = false) {
    if (loading.value) return;
    const d = draft.value,
      works = single ? [single] : [...d.works];
    if (
      vision &&
      !window.confirm(
        "Передать Codex Vision уменьшенные копии без метаданных (" +
          works.length +
          ")? Подтверждаю, что все работы публичные.",
      )
    )
      return;
    const snapshot = JSON.stringify(d);
    const ctrl = (request = new AbortController());
    loading.value = true;
    status.value = vision ? "Анализ изображений и подготовка текстов…" : "Локальный анализ…";
    try {
      const response = await fetch("/api/desktop-metadata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ctrl.signal,
        body: JSON.stringify({
          works,
          consent: vision,
          expected: works.map((w) => info.value[frameKey(w)]?.key),
          field,
        }),
      });
      const data = await response.json();
      if (ctrl.signal.aborted || draft.value !== d) return;
      if (data.options) options.value = data.options;
      if (vision && snapshot !== JSON.stringify(d)) {
        status.value = "Черновик изменён. Ответ Vision не применён.";
        return;
      }
      if (!response.ok) throw Error(data.error);
      const result: Response = data;
      if (field) {
        const target = single ?? d;
        if (window.confirm(result.value + "\n\nПрименить?")) Reflect.set(target, field, result.value);
        status.value = "Предложение готово";
        return;
      }
      if (!vision) available.value = !!result.available;
      let stale = false;
      works.forEach((w, i) => {
        const item = result.works[i];
        info.value[frameKey(w)] = item;
        if (item.approval && w.version !== item.version) w.version = item.version;
        if (w.approval && w.approval !== item.approval) delete w.approval;
        if (w.suggestions?.key && w.suggestions.key !== item.key) stale = true;
        const { title, alt, focus, palette, protectedAreas } = item;
        suggest(
          w,
          { title, alt, focus, palette, protectedAreas },
          item.key,
          vision,
          [item.warning, item.tags?.join(", ")].filter(Boolean).join(" · "),
          emptyOnly,
        );
      });
      if (!single) {
        const key = result.works
          .map((i) => i.key)
          .sort()
          .join("/");
        const theme = result.theme;
        suggest(
          d,
          { title: result.title, description: result.description, cover: frameKey(works[result.cover]) },
          key,
          vision,
          theme ? [String(theme.vision), theme.advice?.reason].filter(Boolean).join(" · ") : "",
          emptyOnly,
        );
      }
      status.value = vision
        ? "Vision · " + Math.round(result.elapsed / 1000) + " с · проверьте предложения"
        : stale
          ? "Изображение изменилось. Проверьте тексты и фокус."
          : d.suggestions?.vision
            ? "Сохранённый анализ Vision"
            : "По палитре · проверьте описание и фокус вручную";
    } catch (e) {
      if (!ctrl.signal.aborted) status.value = (e as Error).message;
    } finally {
      if (request === ctrl) loading.value = false;
    }
  }
  return { label, reload, options, info, status, available, loading, premium, analyze, cancel, mediaUrl };
}
