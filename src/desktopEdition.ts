import type { DesktopFile } from "./desktopExport";

export const desktopBlock =
  "Для публикации нужен предпросмотр сайта с поддержкой Desktop v1. ZIP можно скачать отдельно.";
export type ProtectedArea = { x: number; y: number; width: number; height: number };
export const premiumBlock =
  "Сайт не подтвердил выбранный режим Premium QHD. Вы можете сохранить черновик, скачать локальный ZIP или выбрать доступный Native QHD.";
export type FieldOrigin = {
  source: "local" | "vision" | "manual" | "unknown";
  locked?: boolean;
  stale?: boolean;
};
export type SuggestionState = {
  fields?: Record<string, FieldOrigin>;
  key: string;
  values: Record<string, string>;
  vision?: boolean;
  note?: string;
  accepted?: boolean;
};
export type DesktopChoice = {
  suggestions?: SuggestionState;
  collection: string;
  frame: number;
  version?: string;
  approval?: string;
  manual: string;
  title: string;
  alt: string;
  method: "ai" | "classic" | "off";
  focus?: { x: number; y: number };
  palette?: string[];
  protectedAreas?: ProtectedArea[];
};
export type DesktopDraft = {
  suggestions?: SuggestionState;
  id: string;
  revision: number;
  title: string;
  description: string;
  themes?: string[];
  cover: string;
  works: DesktopChoice[];
};

export type DesktopWork = {
  proof?: {
    sourceKind: string;
    sourceWidth: number;
    sourceHeight: number;
    sourceSha256: string;
    sourceGraphSha256: string;
    retryOfSha256: string | null;
    profile: string;
    refineGraphSha256: string;
    resultSha256: string;
    cleanedSha256: string;
    pixelSha256: string;
    scale: string;
    pipeline: string;
    cropped: boolean;
    expanded: boolean;
    sourceVerified: boolean;
    refineVerified: boolean;
    ownerApproval: string;
  };
  orientation: "desktop";
  id: number;
  slug: string;
  title: string;
  alt: string;
  content: "character" | "scenery";
  focus?: DesktopChoice["focus"];
  palette?: string[];
  protectedAreas?: ProtectedArea[];
  thumb: DesktopFile;
  preview: DesktopFile;
  downloads: { qhd: DesktopFile; fullHd: DesktopFile; uhd?: DesktopFile };
};
export type DesktopEdition = {
  orientation: "desktop";
  version: 1 | 2;
  release: { description?: string; themes?: string[]; id: string; slug: string; title: string; cover: number; members: number[] };
  works: DesktopWork[];
};
export type DesktopReview = {
  reviewId: string;
  revision: number;
  base: string;
  fingerprint: string;
  edition: DesktopEdition;
  site?: DesktopAssignment & {
    preview: { url: string; release: string; expiresAt: string };
    changes: string[];
    availableThemes?: string[];
  };
  sources: {
    proof?: PixelProof;
    file: string;
    sha256: string;
    cleaned: boolean;
    privacy: string;
    variant: number;
  }[];
};

export interface PixelProof {
  profile: "cleaned-qhd-v1";
  decoder: string;
  rgbaBytes: number;
  identical: true;
  publicSha256: string;
}
export interface DesktopAssignment {
  mode?: "publish";
  dryRun?: boolean;
  orientation: "desktop";
  desktopVersion: 1 | 2;
  base: string;
  reviewId: string;
  catalogSha256: string;
  revision: string;
  entry: DesktopEdition;
  paths: string[];
}
export const frameKey = (w: Pick<DesktopChoice, "collection" | "frame">) => w.collection + ":" + w.frame;
export function automaticVariant<T extends { variant: number }>(options: T[], best?: number) {
  return options.find((o) => o.variant === best) ?? options[0];
}
export function newChoice(collection: string, frame: number): DesktopChoice {
  return { collection, frame, manual: "", method: "off", title: "", alt: "" };
}
