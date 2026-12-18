// Pure translation of the Create form into the NS-014 request. No Vue, no network: unit-tested without a browser.
import type { CollectionFormat } from "../../src/collectionFormat";
import { AUTO, COMPOSITION_FIELDS, INHERIT, type Composition, type CompositionField } from "../../src/composition";
import type { ExpansionLock, ExpansionMode } from "../../src/promptExpansion";
import type { ExpansionPreview, StartRequest } from "./api";
import { MAX_FRAMES, assignModels, type ModelMode } from "./models";

export type Fields = Record<CompositionField, string>;
export const blank = (v: string): Fields => ({ pose: v, orientation: v, framing: v, viewpoint: v });

export interface FormState {
  collectionFormat: CollectionFormat;
  theme: string;
  collections: number;
  frames: number;
  variations: number;
  modelMode: ModelMode;
  /** Custom picks for all MAX_FRAMES scenes (hidden scenes keep theirs locally). */
  custom: string[];
  codexModel: string;
  codexEffort: string;
  /** NS-020: take my ratings into account (off until the user switches it on). */
  promptEvolution: boolean;
  /** NS-026: "free" (default, as before) or "auto" (Codex picks from the pose library). */
  poseMode: "free" | "auto";
  /** NS-027: experimental depth maps; used only together with poseMode "auto"; off by default. */
  depthMode: "off" | "auto";
  global: Fields;
  /** Settings of all MAX_FRAMES scenes; only the first `frames` are ever sent. */
  scenes: Fields[];
}

export interface ExpansionDraft {
  gallery: ExpansionPreview | null;
  positive: string;
  mode: ExpansionMode;
  locks: ExpansionLock[];
  frames: number;
  variations: number;
  includeOriginal: boolean;
  exactFirst: boolean;
  models: "settings" | "source" | "auto" | "only:crimson-oath-v03" | "only:duskrose";
}

export function newExpansion(gallery: ExpansionPreview | null = null): ExpansionDraft {
  return {
    gallery, positive: gallery?.positive ?? "", mode: "preserve", locks: [],
    frames: gallery ? 3 : 4, variations: 1, includeOriginal: !!gallery, exactFirst: false,
    models: gallery?.modelAvailable ? "source" : "settings",
  };
}

export function buildExpansionRequest(form: FormState, draft: ExpansionDraft): Readonly<StartRequest> {
  const { gallery, positive, mode, locks, frames, variations, includeOriginal, exactFirst, models } = draft;
  const settings = buildStartRequest({ ...form, frames, modelMode: models === "settings" || models === "source" ? form.modelMode : models });
  const request: StartRequest = {
    theme: "", collections: 1, frames, variations,
    ...(models !== "source" ? { imageModels: settings.imageModels } : {}),
    codexModel: settings.codexModel,
    codexReasoningEffort: settings.codexReasoningEffort,
    promptEvolution: settings.promptEvolution,
    expansion: {
      source: gallery ? { kind: "gallery", collectionId: gallery.source.collectionId, frame: gallery.source.frame, variant: gallery.source.variant }
        : { kind: "text", positive },
      mode, locks: [...locks], includeOriginal, exactFirst,
    },
  };
  return freeze(request);
}

export function defaultForm(): FormState {
  return {
    collectionFormat: "free",
    theme: "",
    collections: 1,
    frames: MAX_FRAMES,
    variations: 1,
    modelMode: "auto",
    custom: assignModels("auto", MAX_FRAMES),
    codexModel: "",
    codexEffort: "",
    promptEvolution: false,
    poseMode: "free",
    depthMode: "off",
    global: blank(AUTO),
    scenes: Array.from({ length: MAX_FRAMES }, () => blank(INHERIT)),
  };
}

const freeze = <T>(o: T): T => {
  if (o && typeof o === "object") Object.values(o).forEach(freeze);
  return Object.freeze(o);
};

/** Does the composition of the ACTIVE frames constrain anything? Hidden frames never count. */
export function compositionGuided(f: Pick<FormState, "frames" | "global" | "scenes">): boolean {
  return COMPOSITION_FIELDS.some((k) => f.global[k] !== AUTO) || f.scenes.slice(0, f.frames).some((s) => COMPOSITION_FIELDS.some((k) => s[k] !== INHERIT));
}

/**
 * The immutable snapshot that is sent when the user starts a run: a deep copy, frozen, so later edits
 * of the form cannot change a request that is already built or in flight.
 */
export function buildStartRequest(f: FormState): Readonly<StartRequest> {
  const frames = f.frames;
  const models = assignModels(f.modelMode, frames, f.custom);
  const imageModels: StartRequest["imageModels"] =
    f.modelMode === "auto" ? { mode: "auto" } : f.modelMode === "custom" ? { mode: "custom", perScene: models } : { mode: "only", model: f.modelMode.slice("only:".length) };
  const req: StartRequest = {
    theme: f.theme.trim(),
    collections: f.collections,
    frames,
    variations: f.variations,
    imageModels,
  };
  if (f.collectionFormat !== "free") req.collectionFormat = f.collectionFormat;
  if (compositionGuided(f)) {
    const composition: Composition = { global: { ...f.global }, scenes: f.scenes.slice(0, frames).map((s) => ({ ...s })) };
    req.composition = composition;
  }
  if (f.codexModel) req.codexModel = f.codexModel;
  if (f.codexEffort) req.codexReasoningEffort = f.codexEffort;
  if (f.promptEvolution) req.promptEvolution = true; // off = the request is exactly what it was before NS-020
  if (f.poseMode === "auto") req.poseSelection = "auto"; // free = the request is exactly what it was before NS-026
  if (f.poseMode === "auto" && f.depthMode === "auto") req.depthConditioning = "auto"; // off = exactly the pre-NS-027 request
  return freeze(structuredClone(req));
}
