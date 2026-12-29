export const repository = "MaksimOrekhov/neuro-dreams-verse";
export const pullRequestUrl = (pr: number) => "https://github.com/" + repository + "/pull/" + pr;

export const stages = {
  queued: "В очереди",
  reconciling: "Сверка с GitHub",
  preparing: "Подготовка выпуска",
  creating: "Создание Pull Request",
  checking: "Проверки GitHub Actions (CI)",
  waiting: "Ожидает ручного слияния",
  deploying: "Проверка Pages и Live",
  live: "Опубликовано",
  archived: "Отслеживание завершено без подтверждения Live",
  failed: "Ошибка публикации",
  cancelled: "Отменено",
  review: "Нужна повторная проверка",
};
export type Stage = keyof typeof stages;
export interface Recovery {
  operation: "push" | "create" | "branch";
  cancelling: boolean;
  attempts: number;
  absent: number;
  paused: boolean;
  open?: boolean;
}
export function canResolve(r: Recovery, pr?: number) {
  return r.paused && r.cancelling && r.absent >= 2 && !pr;
}
export interface Progress {
  orientation?: "desktop" | "mobile";
  id: string;
  draftId: string;
  title: string;
  mode: "manual" | "auto";
  stage: Stage;
  paused?: boolean;
  position?: number;
  blocker?: Pick<Progress, "orientation" | "id" | "draftId" | "title" | "stage" | "pr" | "merged" | "exposed" | "resume" | "needsConsent">;
  resume?: Stage;
  needsConsent?: boolean;
  reconcile?: boolean;
  recovery?: Recovery;
  branch?: string;
  message?: string;
  ci?: string;
  deployment?: string;
  pr?: number;
  links?: string[];
  exposed?: boolean;
  merged?: string;
}
