import { AUTO, COMPOSITION_FIELDS, COMPOSITION_OPTIONS, INHERIT } from "../../src/composition";
import { AUTO_MIX_MODELS } from "../../src/imageModels";
import { FRAME_CHOICES, VARIATION_CHOICES } from "./models";
import { blank, defaultForm, type FormState } from "./request";

// Older settings keep their own keys. Only these additional fields survive a new session.
export const SETTINGS_KEY = "neurostudio.generation.v1";
export function generationSettings({ frames, variations, modelMode, resolutionProfile, global, scenes }: FormState) {
  return { frames, variations, modelMode, resolutionProfile, global, scenes };
}

function fields(value: unknown, scene: boolean) {
  const result = blank(scene ? INHERIT : AUTO);
  if (!value || typeof value !== "object") return result;
  for (const key of COMPOSITION_FIELDS) {
    const id = (value as Record<string, unknown>)[key];
    if (typeof id === "string" && (id === AUTO || COMPOSITION_OPTIONS[key].some(x => x.id === id))) result[key] = id;
  }
  return result;
}

export function restoreGeneration(raw: string | null) {
  const result = generationSettings(defaultForm());
  let data;
  try {
    data = JSON.parse(raw ?? "null");
  } catch {
    return result;
  }
  if (!data || typeof data !== "object") return result;
  if (FRAME_CHOICES.includes(data.frames)) result.frames = data.frames;
  if (VARIATION_CHOICES.includes(data.variations)) result.variations = data.variations;
  if (data.resolutionProfile === "wallpaper") result.resolutionProfile = data.resolutionProfile;
  if (AUTO_MIX_MODELS.some(id => data.modelMode === "only:" + id)) result.modelMode = data.modelMode;
  result.global = fields(data.global, false);
  if (Array.isArray(data.scenes)) result.scenes = result.scenes.map((_, i) => fields(data.scenes[i], true));
  return result;
}
