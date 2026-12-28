import type { GenerationPreview, NegativeSource, PreviewField, SceneNote } from "../../src/generationPreview";
import { FIELD_RU, optionRu } from "./ru";

export const negativeLabels: Record<NegativeSource,string> = {
  scenery:"Локации · NS-067B", standard:"Стандарт NS-034E", manual:"Ручной текст", unknown:"Источник не сохранён",
  empty:"Явно оставлен пустым", legacy:"Без текста по правилам исходной работы",
};
export const memoryLabels = {
  classic:"В Classic используется история образов", off:"Выключена",
  theme:"Пропущена из-за заданной темы. Работает без темы, в тематическом формате или Enhanced",
  empty:"Включена, подходящей истории нет", shots:"Только недавние ракурсы и позы, без описаний героинь",
  recent:"Недавние идеи и композиции помогут избежать повторов",
};
export const tasteLabels = {
  off:"Выключен", empty:"Включён, подходящих подсказок нет",
  used:"Есть подходящие предпочтения", error:"Данные недоступны",
};
export const evolutionLabels = {
  off:"Выключен", profile:"Заменён профилем вкуса, даже если в нём нет подсказок",
  empty:"Включён, недостаточно подходящих оценок", used:"Рекомендации по оценкам", custom:"Не используется для заказов", error:"Оценки недоступны",
};
export const directions = { character:"Character Focus", cinematic:"Cinematic", auto:"Авто" };
export const modes = { freedom:"Creative Freedom", enhanced:"Enhanced", classic:"Classic" };
const origin = { "global.brief":"общая тема","scene.brief":"текст кадра","scene.field":"поле кадра","global.field":"общее поле",default:"по умолчанию" };
export function fieldText(f: PreviewField) {
  const name = (id: string) => id === "lower" ? "До низа живота или ниже" : optionRu(f.field,id);
  const parts = [];
  if (f.value) parts.push(name(f.value));
  if (f.excluded) parts.push("исключено «"+f.excluded.map(name).join("», «")+"», остальное решает Codex");
  if (!parts.length) parts.push("решает Codex");
  const why = [origin[f.source]];
  if (f.auto) why.push("Авто отменяет общее поле");
  else if (f.inherited && f.source === "global.field") why.push("наследуется");
  if (f.overridden) why.push("вместо «"+name(f.overridden)+"»");
  return FIELD_RU[f.field]+" — "+parts.join(", ")+" ("+why.join(", ")+")";
}
const notes: Record<SceneNote["kind"],string> = {
  pair:"две героини", single:"одна героиня", smiles:"с улыбкой", unsmiling:"без улыбки",
  continuous:"одна героиня во всей серии", separate:"героини по отдельности", alternating:"чередование героинь",
  away:"взгляд в сторону",closed:"закрытые глаза",direct:"взгляд на зрителя",mutual:"взаимный взгляд","no-contact":"без зрительного контакта",free:"свободный взгляд"};
export function sceneText(f: GenerationPreview["frames"][number]) {
  const lines = f.fields.map(fieldText);
  for (const n of f.notes) lines.push(notes[n.kind]+" ("+origin[n.source]+")");
  return lines.join(" · ") || "Композицию решает Codex";
}
