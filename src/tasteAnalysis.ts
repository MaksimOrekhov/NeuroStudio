export const tasteCategories = {
  concept: "Концепции и тематика", appearance: "Внешность", expression: "Лица и выражения",
  figure: "Фигура и пропорции", hair: "Причёски", outfit: "Одежда", pose: "Позы",
  angle: "Ракурсы", scale: "Крупность плана", composition: "Композиция", background: "Фон",
  lighting: "Освещение", palette: "Цветовая палитра", mood: "Настроение",
  objects: "Взаимодействие с предметами", details: "Нежелательные визуальные детали", risk: "Технические риски",
} as const;

export type TasteCategory = keyof typeof tasteCategories;
export type Confidence = "confirmed" | "probable" | "limited" | "mixed";
export const tasteConfidence: Record<Confidence, string> = {
  confirmed: "Подтверждено", probable: "Вероятно", limited: "Недостаточно данных", mixed: "Противоречивые данные",
};

export interface TasteCitation {
  id: string;
  source: string;
  scene: string;
  concept?: string;
  note?: string;
  rating?: number;
  publish?: boolean;
  location?: { collection: string; image?: string; frame?: number; variant?: number };
}
export interface TasteFinding {
  id: string;
  category: TasteCategory;
  ru: string;
  en: string;
  direction: "favor" | "caution";
  explanation: string;
  confidence: Confidence;
  scenes: number;
  support: TasteCitation[];
  counter: TasteCitation[];
  updatedAt: string;
  manual: boolean;
  pinned: boolean;
  excluded: boolean;
  status: "proposed" | "accepted";
}

export interface TasteProposal {
  id: string;
  kind: "new" | "changed" | "weakened" | "conflict" | "removed" | "unchanged";
  previous?: TasteFinding;
  finding?: TasteFinding;
}

export interface TasteVersion {
  id: number;
  at: string;
  findings: TasteFinding[];
}

export interface TasteAnalysisView {
  revision: number;
  status: "empty" | "current" | "new" | "running" | "review" | "stale" | "error";
  lastAttempt?: string;
  lastAnalysis?: string;
  accepted?: TasteVersion;
  history: TasteVersion[];
  proposals: TasteProposal[];
  stats?: { ms: number; tokens: { input: number; output: number; total: number } | null; chars: number };
  error?: string;
  workCount: number;
  newCount: number;
  removedCount: number;
  canAnalyze: boolean;
  canRetry: boolean;
  consent?: { ticket: string; retry: boolean; chars: number; records: number; omitted: number; fields: string[]; text: string };
}
