export const repository = "MaksimOrekhov/neuro-dreams-verse";
export const pullRequestUrl = (pr: number) => "https://github.com/" + repository + "/pull/" + pr;

export const stages = {
  preparing: "Подготовка выпуска",
  creating: "Создание Pull Request",
  checking: "Проверки GitHub",
  waiting: "Ожидает ручного слияния",
  deploying: "Проверка публикации",
  live: "Опубликовано",
  failed: "Ошибка публикации",
  cancelled: "Отменено",
  review: "Нужна повторная проверка",
};
export type Stage = keyof typeof stages;
export interface Progress {
  id: string;
  draftId: string;
  title: string;
  mode: "manual" | "auto";
  stage: Stage;
  message?: string;
  ci?: string;
  deployment?: string;
  pr?: number;
  links?: string[];
  exposed?: boolean;
  merged?: string;
}
