import { adult, figure, forbiddenWords, proportions } from "./sceneLanguage.ts";
import type { Requirements } from "./sceneLanguage.ts";
import type { CollectionFormat } from "./collectionFormat.ts";

// Public boundary for existing callers and historical plan contracts.
export { advisory, type Requirements } from "./sceneLanguage.ts";
export { requirements, sceneRules } from "./sceneRules.ts";
export { violations } from "./sceneValidation.ts";

const cleanFace = "Clean Face overrides all references, examples and historical feedback. Unless explicitly requested in this theme, omit moles, beauty marks or spots, under-eye or facial dots, decorative facial markings, facial tattoos, painted symbols and artificial freckles from every positive, both tags and prose. Express individuality through features, eyes, expression, hair, makeup, wardrobe or accessories. Natural freckles are fine when fitting, not a routine substitute. Normal makeup including eyeliner and shadow is welcome. Silently check every positive for this before returning JSON. Do not write negative wording into positives.";

// Load the rules with the server, so editing prompt files cannot mix versions
// during a running session. Older processes still read this Markdown boundary.
export function readContract(markdown: string) {
  const [mode, description, extra] = markdown.split(/^## Output contract\s*$/m);
  if (!mode?.trim() || !description?.trim() || extra !== undefined ||
      ![adult, figure, proportions, ...forbiddenWords].every(term => description.includes(term)))
    throw new Error("Creative Freedom contract does not match the validator");
  return { freedom: mode.trim(), positiveDescription: description.trim() };
}

export const artContract = [
  "Glossy semi-realistic illustration, expressive feminine features and silhouette, bold attractive fashion, detailed eyes, hair, skin and fabric textures, natural anatomical proportions and directional light. Keep imagery non-explicit. Default to a simple, unobtrusive background unless a richer setting serves the request.",
  "Leave neck length unmentioned and avoid distorting proportions unless the author explicitly requests that feature. Never put anatomical corrections or negations into the artwork description.",
  cleanFace,
  "Read the entire author brief including its last sentence. Its explicit artistic requirements override all defaults, history, taste, references, Skills and wallpaper suggestions. Preserve cast, identity, clothing, position, interaction, pose, gaze, expression, viewpoint and shot size in each applicable positive. Vary only unconstrained features. No prescribed length.",
].join("\n\n");

// Classify whole features, never delete words from prose. Keep allowances independent.
export function castDirection(r: Requirements, format?: CollectionFormat): string {
  if (r.scenes) return castDirection({ ...r, scenes: undefined }, format) + " Apply each local override only to its specified scene and trait. Retain other global requirements and the collection format.";
  if (r.separate && !r.alternating) return "Show the requested heroines separately. Follow any specified order.";
  if (r.together) return "Show two adult women together in every frame. Describe each adult woman separately with her own age, features, clothes and position, and show their interaction. Omit solo tags. Keep the requested pair across the series." +
    (format === "transformation" ? " Show the requested progression while preserving both identities." : "");
  if (r.alternating) return "Show one heroine per frame. Alternate the requested identities across frames, keeping their individual features and wardrobe.";
  if (r.continuous) return "Keep one recognizable heroine throughout. Maintain identity through any requested sequential transformation.";
  return "Default to one adult heroine per frame. Follow explicit cast changes in the brief.";
}
