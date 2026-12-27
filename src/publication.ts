export const repository = "MaksimOrekhov/neuro-dreams-verse";
export const pullRequestUrl = (pr: number) => "https://github.com/" + repository + "/pull/" + pr;

export const stages = {
  queued: "В очереди",
  preparing: "Подготовка выпуска",
  creating: "Создание Pull Request",
  checking: "Проверки GitHub Actions (CI)",
  waiting: "Ожидает ручного слияния",
  deploying: "Проверка Pages и Live",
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
  position?: number;
  blocker?: Pick<Progress, "id" | "draftId" | "title" | "stage" | "pr" | "merged" | "exposed" | "resume" | "needsConsent">;
  resume?: Stage;
  needsConsent?: boolean;
  reconcile?: boolean;
  message?: string;
  ci?: string;
  deployment?: string;
  pr?: number;
  links?: string[];
  exposed?: boolean;
  merged?: string;
}
