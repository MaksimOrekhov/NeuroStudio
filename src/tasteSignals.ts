export const tasteReasons = {
  concept: ["Концепция", "concept", "appealing concept", 1],
  idea: ["Не нравится идея", "concept", "unappealing concept", -1],
  face: ["Лицо", "appearance", "expressive face", 1],
  figure: ["Фигура", "appearance", "appealing figure", 1],
  unappealingFace: ["Не нравится лицо", "appearance", "unappealing facial design", -1],
  pose: ["Поза", "pose", "expressive pose", 1],
  dullPose: ["Скучная поза", "pose", "dull pose", -1],
  view: ["Ракурс", "view", "appealing viewpoint", 1],
  badView: ["Неудачный ракурс", "view", "unappealing viewpoint", -1],
  outfit: ["Наряд", "outfit", "appealing outfit", 1],
  badOutfit: ["Не нравится наряд", "outfit", "unappealing outfit", -1],
  atmosphere: ["Атмосфера", "composition", "appealing atmosphere and background", 1],
  details: ["Лишние детали", "composition", "distracting detail", -1],
  anatomy: ["Анатомическая ошибка", "defect", "anatomy", -1],
  skin: ["Неестественный цвет кожи", "defect", "skin rendering", -1],
  objects: ["Проблемы с предметами", "defect", "object rendering", -1],
  markings: ["Отметки на лице", "defect", "incidental facial markings", -1],
  faceDefect: ["Дефект лица", "defect", "facial rendering", -1],
} as const;

export type TasteReason = keyof typeof tasteReasons;
export const isTasteReason = (key: unknown): key is TasteReason =>
  typeof key === "string" && Object.hasOwn(tasteReasons, key);

export interface ImageTasteSignals {
  rating?: number;
  publish?: boolean;
  reasons?: TasteReason[];
}
