import { computed, ref, watch, onBeforeUnmount, type Ref } from "vue";
import { frameKey, type DesktopDraft, type DesktopChoice, type FieldOrigin } from "../../src/desktopEdition";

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
export const fieldNames: Record<string, string> = {
  title: "Название",
  description: "Описание",
  cover: "Обложка",
  alt: "Alt",
  focus: "Фокус",
  palette: "Палитра",
  protectedAreas: "Защищённые области",
  note: "Рекомендации",
};
type Target = DesktopDraft | DesktopChoice;
const get = (t: Target, n: string) => (n === "note" ? t.suggestions?.note : Reflect.get(t, n));
const empty = (v: unknown) => !v || (Array.isArray(v) && !v.length);
export const fieldsFor = (t: Target) =>
  "works" in t
    ? ["title", "description", "cover", "note"]
    : ["title", "alt", "focus", "palette", "protectedAreas", "note"];
function origin(t: Target, name: string): FieldOrigin | undefined {
  const s = t.suggestions,
    field = s?.fields?.[name];
  const value = get(t, name);
  if (
    !field &&
    !empty(value) &&
    (s?.accepted || s?.values[name] === JSON.stringify(value) || name === "note")
  )
    return { source: "unknown", locked: !!s?.accepted };
  if (!field && empty(value) && s?.values[name] === undefined) return;
  // A legacy aggregate flag cannot identify which fields were actually generated.
  if (!field || JSON.stringify(value) !== s?.values[name])
    return { source: "manual", locked: !!s?.accepted, stale: field?.stale };
  return field;
}
export function record(t: Target, name: string, field: FieldOrigin) {
  const s = (t.suggestions ??= { key: "", values: {} });
  (s.fields ??= {})[name] = field;
  const encoded = JSON.stringify(get(t, name));
  if (encoded === undefined) delete s.values[name];
  else s.values[name] = encoded;
}
export function markManual(t: Target, name: string) {
  record(t, name, { source: "manual" });
}
export function setLock(t: Target, lock: boolean, name?: string) {
  const keys = name ? [name] : fieldsFor(t);
  if (!name && t.suggestions?.accepted) t.suggestions.accepted = false;
  for (const key of keys) {
    const current = origin(t, key);
    if (!lock && empty(get(t, key)) && t.suggestions?.fields?.[key]?.locked) {
      delete t.suggestions.fields[key];
      delete t.suggestions.values[key];
    } else if (current || lock)
      record(t, key, {
        ...(current ?? { source: "manual" }),
        locked: lock,
        stale: lock ? false : current?.stale,
      });
  }
}
export function locked(t: Target, name: string) {
  return !!origin(t, name)?.locked;
}
export function label(t: Target, name: string) {
  if (empty(get(t, name))) return locked(t, name) ? "Пусто · закреплено" : "Не заполнено";
  const f = origin(t, name);
  const source =
    f?.source === "vision"
      ? "Vision"
      : f?.source === "local"
        ? "Локально"
        : f?.source === "unknown"
          ? "Источник неизвестен"
          : "Вручную";
  return source + (f?.locked ? " · закреплено" : "") + (f?.stale ? " · проверить" : "");
}
export function replaceable(t: Target, name: string) {
  const f = origin(t, name);
  return !f || (!f.locked && f.source !== "manual" && f.source !== "unknown");
}
export function applyVision(t: Target, name: string, value: string) {
  Reflect.set(t, name, value);
  record(t, name, { source: "vision", locked: true });
}
export function suggest(
  t: Target,
  values: Record<string, unknown>,
  key: string,
  vision: boolean,
  note = "",
  emptyOnly = false,
) {
  const old = t.suggestions;
  if (!vision && old?.key === key && !emptyOnly) return;
  const changed = !!old?.key && old.key !== key;
  const s = (t.suggestions ??= { key: "", values: {} });
  for (const name of fieldsFor(t)) {
    const value = name === "note" ? note : values[name];
    const current = get(t, name);
    const field = origin(t, name);
    const editable =
      !field || (!field.locked && field.source !== "manual" && field.source !== "unknown" && !old?.accepted);
    const canFill = emptyOnly ? empty(current) && !field?.locked : editable;
    const source = vision && name !== "palette" ? "vision" : "local";
    if (
      canFill &&
      !empty(value) &&
      !(source === "local" && field?.source === "vision" && !changed && !empty(current))
    ) {
      if (name === "note") s.note = String(value);
      else Reflect.set(t, name, value);
      record(t, name, { source });
    } else if (field && changed) {
      record(t, name, { ...field, stale: true, locked: !!(field.locked || old?.accepted) });
    }
  }
  s.key = key;
  if (changed) s.accepted = false;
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
    available.value = false;
    if (!draft.value.works.length) return;
    status.value = "Локальный анализ…";
    timer = setTimeout(() => void analyze(), 180);
  }
  watch(sources, reload);
  async function analyze(vision = false, single?: DesktopChoice, field = "", emptyOnly = false) {
    if (loading.value) return;
    const d = draft.value,
      works = single ? [single] : [...d.works];
    if (vision && works.length > 8) {
      status.value = "Выберите отдельную работу. Vision обрабатывает до 8 работ за один запрос.";
      return;
    }
    const targets = single ? [single] : [d, ...works];
    if (
      vision &&
      !field &&
      !targets.some((t) => fieldsFor(t).some((n) => replaceable(t, n) && n !== "palette" && n !== "note"))
    ) {
      status.value = "Все поля защищены. Снимите закрепление или выберите обновление отдельного поля.";
      return;
    }
    if (vision && works.some((w) => !info.value[frameKey(w)])) {
      status.value = "Сначала проверьте источник QHD.";
      return;
    }
    if (
      vision &&
      !window.confirm(
        "Передать Codex Vision уменьшенные копии без метаданных (" +
          works.length +
          ")? Подтверждаю, что все работы публичные." +
          (field
            ? " Вы сможете сравнить варианты перед заменой."
            : " Ручные и закреплённые поля сохранятся."),
      )
    )
      return;
    const snapshot = JSON.stringify(d);
    const sourceKey = sources();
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
          single: !!single,
        }),
      });
      const data = await response.json();
      if (ctrl.signal.aborted || draft.value !== d || sourceKey !== sources()) return;
      if (data.options) options.value = data.options;
      if (snapshot !== JSON.stringify(d) && (vision || works.some((w, i) => w !== d.works[i]))) {
        if (!vision) {
          reload();
          return;
        }
        status.value = "Черновик изменён. Ответ Vision не применён.";
        return;
      }
      if (!response.ok) throw Error(data.error);
      const result: Response = data;
      if (field) {
        const target = single ?? d;
        if (
          window.confirm(
            "Сейчас: " +
              (get(target, field) || "—") +
              "\n\nVision: " +
              result.value +
              "\n\nЗаменить и закрепить?",
          )
        )
          applyVision(target, field, result.value);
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
          : d.suggestions?.fields?.title?.source === "vision"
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
