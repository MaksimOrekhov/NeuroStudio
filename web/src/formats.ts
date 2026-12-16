import type { CollectionFormat } from "../../src/collectionFormat";

export const formats: Record<CollectionFormat, { name: string; hint: string }> = {
  free: { name: "Свободный", hint: "Codex решит, сколько героинь будет в серии и что свяжет кадры." },
  "same-heroine": { name: "Одна героиня", hint: "Один образ в разных позах, ракурсах и настроениях." },
  thematic: { name: "Тематическая коллекция", hint: "Своя героиня в каждом кадре. Общую тему можно задать выше или доверить Codex." },
  transformation: { name: "Преображение", hint: "Разные образы одной героини. Черты лица могут меняться между кадрами." },
};
