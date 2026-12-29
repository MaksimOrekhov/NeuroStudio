import type { DesktopFile } from "./desktopExport";

export const desktopBlock =
  "Desktop Edition v1 поддерживает только локальный импорт. Сайт ещё не принимает такие выпуски через очередь.";
export type ProtectedArea = { x: number; y: number; width: number; height: number };
export type DesktopChoice = {
  collection: string;
  frame: number;
  manual: string;
  title: string;
  alt: string;
  method: "ai" | "classic" | "off";
  focus?: { x: number; y: number };
  palette?: string[];
  protectedAreas?: ProtectedArea[];
};
export type DesktopDraft = {
  id: string;
  revision: number;
  title: string;
  description: string;
  cover: string;
  works: DesktopChoice[];
};

export type DesktopWork = {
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
  version: 1;
  release: { id: string; slug: string; title: string; cover: number; members: number[] };
  works: DesktopWork[];
};
export type DesktopReview = {
  reviewId: string;
  revision: number;
  base: string;
  fingerprint: string;
  edition: DesktopEdition;
  sources: { file: string; sha256: string; cleaned: boolean; privacy: string; variant: number }[];
};

export const frameKey = (w: Pick<DesktopChoice, "collection" | "frame">) => w.collection + ":" + w.frame;
export function automaticVariant<T extends { variant: number }>(options: T[], best?: number) {
  return options.find((o) => o.variant === best) ?? options[0];
}
export function newChoice(collection: string, frame: number): DesktopChoice {
  return { collection, frame, manual: "", method: "off", title: "", alt: "" };
}
