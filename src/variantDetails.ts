import type { NegativeInput } from "./generationPreview";
import type { CollectionFormat } from "./collectionFormat";
import type { ArtDirection } from "./artDirection";
import type { DepthReason } from "./depth";

export type Evidence<T> = { value: T; from: "graph" | "variant" | "collection" | "run" };
export type VariantPlanning = {
  mode?: "freedom" | "enhanced" | "classic";
  direction?: ArtDirection;
  format?: Evidence<CollectionFormat>;
  memory?: boolean;
  taste?: boolean;
  evolution?: boolean;
};

// Only projections. No prompt plans, paths, prompts from other variants or personalization text.
export interface VariantDetails {
  frame: number;
  variant: number;
  model?: Evidence<string>;
  seed?: Evidence<number>;
  size?: Evidence<[number,number]>;
  positive?: Evidence<string>;
  negative?: NegativeInput;
  repeat?: NegativeInput;
  sourceVariant?: number;
  edited?: boolean;
  inheritedEdit?: number;
  repair: boolean;
  pose?: { id: string; asPlanned: boolean; version: number };
  depth?: Evidence<boolean>;
  skipped?: DepthReason | "dropped";
  planning: VariantPlanning;
  conflicts: ("identity" | "positive" | "negative" | "model" | "seed" | "size" | "depth" | "pose" | "planning" | "origin")[];
}
