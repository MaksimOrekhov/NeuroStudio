import type { CompositionField } from "./composition";
import type { CollectionFormat } from "./collectionFormat";
import type { ArtDirection } from "./artDirection";

// Display contract. No titles, prompts, examples, profile text or filesystem paths.
export type NegativeSource = "scenery" | "standard" | "manual" | "empty" | "legacy" | "unknown";
export interface NegativeInput {
  source: NegativeSource;
  text: string;
}
export type PreviewField = {
  field: CompositionField;
  source: "scene.brief" | "global.brief" | "scene.field" | "global.field" | "default";
  value?: string;
  excluded?: string[];
  inherited: boolean;
  auto: boolean;
  overridden?: string;
};
export interface SceneNote {
  kind: "mutual" | "direct" | "closed" | "away" | "no-contact" | "free"
    | "smiles" | "unsmiling" | "pair" | "single" | "alternating" | "separate" | "continuous";
  source: PreviewField["source"];
}
export interface GenerationPreview {
  contentMode?: import("./contentMode").ContentMode;
  mode: "classic" | "freedom" | "enhanced";
  direction?: ArtDirection;
  library: boolean;
  requireReference: boolean;
  format: CollectionFormat;
  explicitCast: boolean;
  size: [number,number] | null;
  collections: number;
  variations: number;
  total: number;
  custom: boolean;
  memory: "classic" | "off" | "theme" | "empty" | "shots" | "recent";
  taste: "off" | "empty" | "used" | "error";
  evolution: "off" | "profile" | "empty" | "used" | "custom" | "error";
  poses: "free" | "auto";
  depth: "off" | "unavailable" | "conditional";
  negative: NegativeSource;
  frames: { frame: number; model: string; fields: PreviewField[]; conflict: boolean; notes: SceneNote[] }[];
}
