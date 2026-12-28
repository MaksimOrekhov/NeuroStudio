import type { CollectionFormat } from "./collectionFormat.ts";

export type ContentMode = "character" | "scenery";

export function parseContentMode(value: unknown): ContentMode {
  if (value === undefined) return "character";
  if (value === "character" || value === "scenery") return value;
  throw new Error("contentMode must be character or scenery");
}

export function sceneryFormat(format?: CollectionFormat) {
  if (format === undefined) return "free";
  if (format === "free" || format === "thematic") return format;
  throw new Error("Для локаций выберите свободный или тематический формат.");
}

export const sceneryHint = "Локации создаются без людей. Заказы, референсы, позы, Depth, портретные настройки и персонализация доступны для персонажей. Ваш выбор сохранён.";
