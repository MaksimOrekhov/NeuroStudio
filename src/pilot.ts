// Elapsed intervals are exclusive. Review time includes reading without pointer activity.
export const phases = {
  selection: "Отбор",
  suggestions: "Предложения",
  metadata: "Поля",
  crop: "Кадрирование",
  preview: "Просмотр",
  confirm: "Подтверждение",
  github: "GitHub · внешний",
  setup: "Настройка",
  vision: "Ожидание Vision",
  files: "Подготовка",
  ci: "Проверки",
  delivery: "Доставка",
  pause: "Пауза",
};
export type Phase = keyof typeof phases;
export const active: Phase[] = ["selection", "suggestions", "metadata", "crop", "preview", "confirm"];
export function measure(now: number, automated = false) {
  return {
    automated,
    phase: "selection" as Phase,
    last: now,
    ms: Object.fromEntries(Object.keys(phases).map((k) => [k, 0])) as Record<Phase, number>,
    clicks: 0,
    fields: [] as string[],
    crops: 0,
    bytes: 0,
    commands: 0,
  };
}
export type Measurement = ReturnType<typeof measure>;
export function switchPhase(m: Measurement, next: Phase, now: number) {
  const at = Math.max(m.last, now);
  m.ms[m.phase] += at - m.last;
  m.last = at;
  m.phase = next;
}
export function recordEdit(m: Measurement, action: string, fields: object) {
  m.commands++;
  const { target, field, operation } = fields as { target?: number; field?: string; operation?: string };
  if (
    action === "date" ||
    (action === "metadata" &&
      operation === "set" &&
      field &&
      /^[a-z]+$/.test(field) &&
      Number.isSafeInteger(target))
  ) {
    if (field === "portrait" || field === "landscape") m.crops++;
    else {
      const key = action === "date" ? "date" : target + "." + field;
      if (!m.fields.includes(key)) m.fields.push(key);
    }
  }
}
export function totals(m: Measurement) {
  const sum = (keys: Phase[]) => Math.round(keys.reduce((n, k) => n + m.ms[k], 0));
  return {
    activeMs: sum(active),
    waitMs: sum(["files", "vision", "ci", "delivery"]),
    totalMs: sum(Object.keys(phases) as Phase[]),
  };
}
