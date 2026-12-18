import type { ImageModelId } from "./imageModels.ts";

export const EXPANSION_MODES = ["preserve", "develop", "inspired"] as const;
export type ExpansionMode = typeof EXPANSION_MODES[number];
export const EXPANSION_LOCKS = ["identity", "hair", "outfit", "style", "palette"] as const;
export type ExpansionLock = typeof EXPANSION_LOCKS[number];
export const MAX_SOURCE_PROMPT = 32_000;

export interface GalleryPromptSource {
  kind: "gallery";
  collectionId: string;
  frame: number;
  variant: number;
}

/** A copied PNG keeps the prompt and both variant identities even after the source collection is removed. */
export interface RetainedGalleryPrompt {
  imageOrigin: GalleryPromptSource;
  promptSource: GalleryPromptSource;
  positive: string;
}

export type ExpansionSource = { kind: "text"; positive: string } | GalleryPromptSource;

export interface ExpansionRequest {
  source: ExpansionSource;
  mode: ExpansionMode;
  locks: ExpansionLock[];
  includeOriginal: boolean;
  exactFirst: boolean;
}

export interface ExpansionRecord extends Omit<ExpansionRequest, "source"> {
  source: { kind: "text" } | (GalleryPromptSource & {
    title: string;
    model: ImageModelId;
    seed: number;
    imageOrigin?: GalleryPromptSource;
    promptSource?: GalleryPromptSource;
  });
  positive: string;
}

export function expansionPrompt(expansion: ExpansionRecord, instructions: string): string {
  const directions: Record<ExpansionMode, string> = {
    preserve: "Preserve the heroine’s recognizable appearance, hairstyle and hair color, clothing, materials and accessories, artistic manner, atmosphere and palette. Freely explore poses, emotions, gestures, body positions, viewpoints and compositions.",
    develop: "Keep the heroine recognizable and retain the core artistic idea. Develop the look freely, including details of clothing, lighting, accessories and mood.",
    inspired: "Use the source as inspiration. Invent independent looks, including different heroines if useful, while keeping a legible artistic relationship to the original idea.",
  };
  const locks: Record<ExpansionLock, string> = {
    identity: "the heroine’s recognizable identity",
    hair: "hairstyle and hair color",
    outfit: "clothing, materials and accessories",
    style: "artistic manner",
    palette: "palette and atmosphere",
  };
  return [
    instructions,
    directions[expansion.mode],
    ...(expansion.locks.length ? [`Keep these source characteristics where present: ${expansion.locks.map(k => locks[k]).join("; ")}.`] : []),
    ...(expansion.includeOriginal ? ["The original image will be included automatically. Plan only the new images, beginning at frame 1 in your JSON."] : []),
    ...(expansion.exactFirst ? ["Frame 1 will render the source text verbatim. Give that frame an accurate heroine profile and shot brief, and plan the remaining frames as developments of it."] : []),
    `Source positive prompt (JSON string): ${JSON.stringify(expansion.positive)}`,
  ].join("\n");
}
