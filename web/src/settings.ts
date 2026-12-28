import { isResolutionProfile } from "../../src/resolution";
import { isArtDirection, type ArtDirection } from "../../src/artDirection";
import { AUTO, COMPOSITION_FIELDS, COMPOSITION_OPTIONS, INHERIT } from "../../src/composition";
import { AUTO_MIX_MODELS } from "../../src/imageModels";
import { FRAME_CHOICES, VARIATION_CHOICES } from "./models";
import { blank, defaultForm, type FormState } from "./request";

export const PLANNER_KEY = "neurostudio.planner.v1";
export interface PlannerSettings {
  mode: "enhanced" | "freedom";
  memory: boolean;
  requireReference: boolean;
  artDirection: ArtDirection;
  referenceLibrary: boolean;
}

export function restorePlanner(raw: string | null, _existing = false): PlannerSettings {
  try {
    const data = JSON.parse(raw ?? "null");
    if ((data?.mode === "freedom" || data?.mode === "enhanced") && typeof data.memory === "boolean") {
      return { mode: data.mode, memory: data.memory, requireReference: data.requireReference === true,
        artDirection: isArtDirection(data.artDirection) ? data.artDirection : "character", referenceLibrary: data.referenceLibrary !== false };
    }
  } catch { /* Leave stored data untouched until an explicit change. */ }
  return { mode: "freedom", memory: true, requireReference: false, artDirection: "character", referenceLibrary: true };
}

export function recommendedPlanner(form: FormState, planner: PlannerSettings) {
  planner.mode = "freedom";
  planner.artDirection = "character";
  planner.referenceLibrary = true;
  planner.requireReference = false;
  form.modelMode = "auto";
  form.promptEvolution = false;
  form.poseMode = "free";
  form.depthMode = "off";
}

// Older settings keep their own keys. Only these additional fields survive a new session.
export const SETTINGS_KEY = "neurostudio.generation.v1";
export function generationSettings({ contentMode, sceneryDirection, frames, variations, modelMode, resolutionProfile, global, scenes }: FormState) {
  return { frames, variations, modelMode, resolutionProfile, global, scenes,
    ...(contentMode === "scenery" ? {contentMode} : {}),
    ...(sceneryDirection === "cinematic" ? {sceneryDirection} : {}) };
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
  if (data.contentMode === "scenery") result.contentMode = "scenery";
  if (data.sceneryDirection === "cinematic") result.sceneryDirection = "cinematic";
  if (isResolutionProfile(data.resolutionProfile)) result.resolutionProfile = data.resolutionProfile;
  if (AUTO_MIX_MODELS.some(id => data.modelMode === "only:" + id)) result.modelMode = data.modelMode;
  result.global = fields(data.global, false);
  if (Array.isArray(data.scenes)) result.scenes = result.scenes.map((_, i) => fields(data.scenes[i], true));
  return result;
}
