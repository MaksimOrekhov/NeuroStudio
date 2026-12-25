export const tasteCategories = {
  concept: "Концепции и тематика", appearance: "Внешность", expression: "Лица и выражения",
  figure: "Фигура и пропорции", hair: "Причёски", outfit: "Одежда", pose: "Позы",
  angle: "Ракурсы", scale: "Крупность плана", composition: "Композиция", background: "Фон",
  lighting: "Освещение", palette: "Цветовая палитра", mood: "Настроение",
  objects: "Взаимодействие с предметами", details: "Нежелательные визуальные детали", risk: "Технические риски",
} as const;

export type TasteTrack = "artistic" | "technical";
export const evidenceRelations = {
  opposition: "Явное возражение к признаку", alternative: "Совместимая альтернатива",
  absent: "Признак отсутствует", defect: "Дефект исполнения", unclear: "Причина не установлена",
} as const;
export type EvidenceRelation = keyof typeof evidenceRelations;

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
  assessment?: { relation: EvidenceRelation; explanation: string; quote?: string };
  publish?: boolean;
  location?: { collection: string; image?: string; frame?: number; variant?: number };
}
export interface TasteFinding {
  id: string;
  category: TasteCategory;
  track?: TasteTrack;
  ru: string;
  en: string;
  direction: "favor" | "caution";
  explanation: string;
  confidence: Confidence;
  scenes: number;
  support: TasteCitation[];
  counter: TasteCitation[];
  otherEvidence?: TasteCitation[];
  updatedAt: string;
  manual: boolean;
  pinned: boolean;
  experiment?: boolean;
  excluded: boolean;
  status: "proposed" | "accepted";
}

// Profiles saved before R4 embedded some rendering checks under artistic categories.
// Route them by the kind of instruction, independent of title, scene or model.
export function findingTrack(finding: Pick<TasteFinding, "track" | "category" | "en">): TasteTrack {
  if (finding.track === "technical" || finding.category === "risk") return "technical";
  return /\b(?:check|inspect|verify|audit|validate|screen for|look for|review|deprioritize)\b[^.!?]*\b(?:execution|render(?:ing|ed)?|arte?facts?|anatomy|fingers?|intersections?|unintentional|unintended|distortion|unnatural casts?|extra limbs?)\b/i.test(finding.en)
    || /\b(?:rendering errors?|extra limbs?|extra fingers?|malformed hands?|unintended facial marks)\b/i.test(finding.en) ? "technical" : "artistic";
}

export const findingSection = (f: TasteFinding) => findingTrack(f) === "technical" ? "technical"
  : f.confidence === "mixed" ? "mixed" : f.confidence === "limited" ? "limited" : "artistic";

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
  plannerIds?: string[];
  proposedPlannerIds?: string[];
  technicalRisks?: TasteFinding[];
  canRetry: boolean;
  consent?: { ticket: string; retry: boolean; chars: number; records: number; omitted: number; fields: string[]; text: string };
}
