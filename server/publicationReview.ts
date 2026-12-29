import { isDeepStrictEqual as same } from "node:util";
import type { Review } from "../src/releaseReview.ts";
import type { Job } from "./publication.ts";

// Never persist a preview URL (a short-lived local capability) in queue history.
export function snapshot({ entry, assets, frames, bytes }: Review) {
  return { entry, assets, frames, bytes };
}

const labels: Record<string,string> = {
  title:"название", description:"описание", number:"номер выпуска", slug:"адрес", cover:"ID обложки",
  publishedAt:"дата", theme:"основная тема", themes:"темы по порядку", swatches:"цвета", alt:"описание изображения", tags:"теги",
  hair:"волосы", light:"свет", portrait:"портрет", landscape:"альбом", palette:"палитра",
};
export function differences(previous: Job, current: Review): string[] {
  const before = previous.snapshot;
  const lines = [
    "Версия main " + previous.approval.base.slice(0, 8) + " → " + current.base.slice(0, 8),
  ];
  if (!before) return [...lines, "Прежний просмотр не сохранён. Проверьте все поля и изображения."];
  const changed = (name: string, a: unknown, b: unknown) => {
    if (!same(a, b)) lines.push(name + " · " + (JSON.stringify(a) ?? "—") + " → " + (JSON.stringify(b) ?? "—"));
  };
  const fields = (prefix: string, a: object, b: object, skip: string[] = []) => {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (!skip.includes(k)) changed(prefix + (labels[k] ?? k), Reflect.get(a,k), Reflect.get(b,k));
  };
  fields("Выпуск · ", before.entry.release, current.entry.release);
  changed("Порядок и ID работ", before.entry.works.map(w=>w.id), current.entry.works.map(w=>w.id));
  current.entry.works.forEach((work, i) => {
    const old = before.entry.works[i], label = "Работа " + (i+1) + " · ";
    if (!old) return;
    fields(label, old, work, ["variants"]);
    if (!same(old.variants, work.variants)) lines.push(label+"изменились параметры файлов");
    if (!same(before.frames[i]?.crops, current.frames[i]?.crops)) lines.push(label+"изменилось кадрирование");
  });
  if (!same(before.assets, current.assets) || before.bytes !== current.bytes)
    lines.push("Изменились адреса, размеры или содержимое WebP.");
  if (lines.length === 1)
    lines.push("Данные выпуска, порядок, кадрирование и WebP совпадают. Для новой версии требуется согласие.");
  return lines;
}
