import { parseContentMode, sceneryFormat, type ContentMode } from "./contentMode.ts";
import { sceneryErrors } from "./scenery.ts";
import type { Composition } from "./composition.ts";
import { type Intent, validIntent } from "./sceneIntent.ts";
import { bindIntent, compileScenes, savedFrame, type FrameRules, type ScenePlan } from "./sceneRules.ts";
import { readPositive, type Requirements } from "./sceneLanguage.ts";
import { checkFrame, checkSeries, diagnostic, unversionedErrors, type CheckedScene } from "./sceneValidation.ts";
import { isCollectionFormat, type CollectionFormat } from "./collectionFormat.ts";
import { CUSTOM_FRAMES } from "./custom.ts";
import { MAX_FRAMES, isModelId, type ImageModelId } from "./imageModels.ts";

export interface Frame {
  sceneId?: string;
  intent?: Intent;
  outfitId?: string | null;
  heroine?: string;
  frame: number;
  model: ImageModelId;
  /** English shot brief. */
  summary: string;
  /** Russian shot brief for the UI. Required in new (v3) plans, absent in older ones. */
  summaryRu?: string;
  positive: string;
  /** Present only in plans made before Creative Director v2; kept for reading historical plans. */
  negative?: string;
  /**
   * NS-026: catalog pose the frame is built on (auto pose mode), or FREE_POSE when no listed pose fitted. Absent in free mode and in
   * every older plan. Metadata only: never part of the prompt text.
   */
  poseId?: string;
}
export interface PromptPlan {
  contentMode?: ContentMode;
  resolutionProfile?: import("./resolution.ts").ResolutionProfile;
  artRequirements?: Requirements;
  outfits?: { id: string; description: string; requestedFrames: number | null }[];
  allocation?: "free" | "partial" | "full";
  collectionFormat?: CollectionFormat;
  /** Application-stamped so a saved plan can be replayed with its original validation rules. */
  planningStyle?: "light-freedom";
  /** title/description are English (kept for compatibility); the *Ru fields are for the UI and exist in v3 plans only. */
  concept: { title: string; titleRu?: string; description: string; descriptionRu?: string; heroine?: string; shared?: string };
  frames: Frame[];
}

export { BANNED } from "./sceneLanguage.ts";

/** NS-026: poseId value meaning "no catalog pose fits this frame; Codex invented one". */
export const FREE_POSE = "free";
/** Anything that looks like a catalog id; it must never leak into prompt text. */
const POSE_ID_TEXT = /\bND-P\d{2}\b/i;

export class PlanError extends Error {}
export class ArtworkError extends PlanError {}

export interface ValidateOptions {
  generation?: boolean;
  contentMode?: ContentMode;
  scenes?: ScenePlan;
  /** Present only for newly composed plans, including an empty brief. */
  brief?: string;
  requireIntent?: boolean;
  /** New automatic requests only. Replays use the saved contract. */
  composition?: Composition;
  custom?: boolean;
  lightFreedom?: boolean;
  /**
   * Accept plans saved before Creative Director v2 (any 2+2 model order, no "huge breast" / adult-age wording rules).
   * New Codex output is always validated strictly.
   */
  legacy?: boolean;
  /**
   * Plan v3 (NS-014): the model the server assigned to each frame (index 0 = frame 1). Fixes the frame count to
   * `models.length` (1-4), requires every frame to use exactly its assigned model and requires the Russian metadata.
   * Without it a plan is validated the old way: exactly 4 frames, 2 + 2 models, Russian fields optional.
   */
  models?: readonly string[];
  /** Only classic generation requires a number. */
  requireAge?: boolean;
  requireFrameProfiles?: boolean;
  collectionFormat?: CollectionFormat;
  /**
   * NS-026 auto pose mode: the catalog ids actually offered to Codex. Every frame must then carry one of them or FREE_POSE.
   * Without it (free mode) a frame may have no poseId or FREE_POSE only.
   */
  poseIds?: readonly string[];
  /**
   * NS-026: per frame (index 0 = frame 1) the ids allowed by that frame's explicit composition requirements; null/absent = any id of
   * `poseIds`. [] = only FREE_POSE. Same requirements apply to every collection of a batch.
   */
  framePoseIds?: ReadonlyArray<readonly string[] | null>;
}

// Per-plan, in-memory only. A JSON roundtrip deliberately goes through the v1–v4 adapter.
interface Snapshot { scene: FrameRules; positive: string }
const validated = new WeakMap<PromptPlan, Snapshot[]>();
export function frameSnapshot(plan: PromptPlan, frame: number): Snapshot | undefined {
  const snapshot = validated.get(plan)?.[frame-1];
  if (snapshot) return snapshot;
  const r = plan.artRequirements;
  if (!r) return;
  const f = plan.frames[frame-1];
  return { scene: bindIntent(savedFrame(r,frame),f.intent,plan.frames,!!r.scenes), positive:f.positive };
}

function requestScenes(opts: ValidateOptions) {
  return opts.scenes ?? (opts.brief === undefined ? undefined : compileScenes(opts.brief,{
    count:opts.models?.length ?? 4, composition:opts.composition, collectionFormat:opts.collectionFormat,
  }));
}

function checkPose(f: Frame, i: number, opts: ValidateOptions) {
  const {poseId} = f;
  const fail = (why: string, expected: string, observed: string) =>
    `frames[${i}].poseId ${why} [frame=${i+1} trait=pose source=catalog expected=${expected} observed=${observed}]`;
  if (opts.poseIds) {
    if (typeof poseId !== "string" || (poseId !== FREE_POSE && !opts.poseIds.includes(poseId)))
      return fail(`must be one of the offered poses or "${FREE_POSE}"`,"offered",poseId === undefined ? "missing" : "unknown");
    const own = opts.framePoseIds?.[i];
    if (own && poseId !== FREE_POSE && !own.includes(poseId))
      return fail("does not fit this frame's composition requirements","compatible","incompatible");
  } else if (poseId !== undefined && poseId !== FREE_POSE) {
    return fail("was not requested","free","assigned");
  }
}

function checkStructure(p: PromptPlan, opts: ValidateOptions) {
  const errs: string[] = [];
  const str = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  const v3 = opts.models !== undefined;
  const n = v3 ? opts.models!.length : 4;
  if (!p || typeof p !== "object") throw new PlanError("plan is not an object");
  if (v3 && (n < 1 || n > (opts.custom ? CUSTOM_FRAMES : MAX_FRAMES) || !opts.models!.every(isModelId))) throw new PlanError(`invalid model assignment: ${JSON.stringify(opts.models)}`);
  if (p.collectionFormat !== undefined && !isCollectionFormat(p.collectionFormat)) errs.push("invalid collectionFormat");
  // Saved Classic and pre-format plans use a single concept.heroine.
  const profiles = opts.requireFrameProfiles || p.concept?.shared !== undefined
    || (p.collectionFormat !== undefined && p.collectionFormat !== "same-heroine");
  const scenery = opts.contentMode === "scenery";
  const profileKey = scenery || profiles ? "shared" : "heroine";
  for (const k of ["title", "description", profileKey] as const) {
    if (!str(p.concept?.[k])) errs.push(`concept.${k} missing`);
  }
  // Russian metadata: required in v3, optional (but well-formed) in older plans.
  const ru = (v: unknown, where: string) => {
    if (v === undefined && !v3) return;
    if (!str(v)) errs.push(`${where} missing`);
    else if (v3 && !/[а-яё]/i.test(v as string)) errs.push(`${where} must be Russian text`);
  };
  ru(p.concept?.titleRu, "concept.titleRu");
  ru(p.concept?.descriptionRu, "concept.descriptionRu");
  if (!Array.isArray(p.frames) || p.frames.length !== n) {
    errs.push(`frames must be an array of exactly ${n}`);
  } else {
    p.frames.forEach((f, i) => {
      if (f.frame !== i + 1) errs.push(`frames[${i}].frame must be ${i + 1}`);
      if (v3) {
        if (f.model !== opts.models![i]) errs.push(`frames[${i}].model must be ${opts.models![i]} (assigned), got ${JSON.stringify(f.model)}`);
      } else if (!isModelId(f.model)) errs.push(`frames[${i}].model invalid`);
      for (const k of ["summary", "positive"] as const) if (!str(f[k])) errs.push(`frames[${i}].${k} missing`);
      if (profiles && !scenery && !str(f.heroine)) errs.push(`frames[${i}].heroine missing`);
      ru(f.summaryRu, `frames[${i}].summaryRu`);
      if (f.negative !== undefined && typeof f.negative !== "string") errs.push(`frames[${i}].negative must be a string`);
      const poseError = checkPose(f,i,opts);
      if (poseError) errs.push(poseError);
      if (POSE_ID_TEXT.test(`${f.positive} ${f.summary} ${f.summaryRu ?? ""}`)) errs.push(`frames[${i}] must not mention a pose id in its prompt or summary`);
    });
    if (!v3) {
      for (const m of ["crimson-oath", "duskrose"]) {
        if (p.frames.filter((f) => f.model === m).length !== 2) errs.push(`expected exactly 2 frames for ${m}`);
      }
      if (!opts.legacy && !(p.frames[0]?.model === "crimson-oath" && p.frames[1]?.model === "crimson-oath" && p.frames[2]?.model === "duskrose" && p.frames[3]?.model === "duskrose")) {
        errs.push("frames 1-2 must use crimson-oath and frames 3-4 duskrose");
      }
    }
    if (new Set(p.frames.map((f) => f.positive)).size !== n) errs.push("frame prompts must be distinct");
  }
  if (errs.length) throw new PlanError("Invalid prompt plan:\n  " + errs.join("\n  "));
}

function inspectScenes(p: PromptPlan, opts: ValidateOptions, artRequirements: Requirements, scenes?: ScenePlan) {
  if (scenes && scenes.frames.length !== p.frames.length) throw new PlanError("scene count must match assigned models");
  const artErrors: string[] = [];
  const rows: CheckedScene[] = [];
  p.frames.forEach((f,i) => {
    const intent = validIntent(f.intent) ? f.intent : undefined;
    const frame = scenes?.frames[i] ?? savedFrame(artRequirements,i+1);
    const bound = bindIntent(frame,intent,p.frames,!!artRequirements.scenes);
    const scene = artRequirements.relaxedDefaults
      ? {...bound, contract:{...bound.contract, relaxedDefaults:true}} : bound;
    if (f.negative) artErrors.push(diagnostic(scene,"negative","empty","present","Negative Prompt must be empty"));
    if ((opts.requireIntent && !intent?.expression) || (f.intent !== undefined && !intent))
      artErrors.push(diagnostic(scene,"intent","valid","invalid","missing or malformed scene intent"));
    const positive = readPositive(f.positive,scene.contract.version);
    rows.push({ scene, positive, intent });
    for (const reason of checkFrame(scene,positive)) artErrors.push(`frames[${i}] ${reason}`);
  });
  artErrors.push(...checkSeries(rows,artRequirements,!!scenes && !opts.custom,artRequirements.relaxedDefaults));
  if (artErrors.length) throw new ArtworkError("Invalid artwork:\n  " + artErrors.join("\n  "));
  return rows.map(({scene},i) => ({scene,positive:p.frames[i].positive}));
}

/** Structure errors are terminal. Only artwork errors allow one correction. */
export function validatePlan(x: unknown, opts: ValidateOptions = {}): PromptPlan {
  const p = x as PromptPlan;
  const mode = parseContentMode(opts.contentMode ?? (opts.scenes || opts.brief !== undefined ? "character" : p?.contentMode));
  if (p?.contentMode !== undefined && p.contentMode !== mode) throw new PlanError("Content mode mismatch");
  checkStructure(p,{...opts,contentMode:mode});
  if (mode === "scenery") {
    const collectionFormat = sceneryFormat(opts.collectionFormat ?? p.collectionFormat);
    if (p.artRequirements || p.concept.heroine || p.allocation || p.outfits || opts.custom ||
        p.frames.some(f => f.heroine || f.intent || f.poseId || f.outfitId || f.negative !== undefined))
      throw new PlanError("Unexpected fields in scenery plan");
    const errors = p.frames.flatMap(f=>sceneryErrors(f.positive).map(reason=>"Frame "+f.frame+": "+reason));
    if (errors.length) throw new ArtworkError(errors.join("\n"));
    return {...p, contentMode:mode, collectionFormat};
  }
  const scenes = requestScenes(opts);
  const rules = scenes?.contract ?? p.artRequirements;
  const artRequirements = rules && opts.generation ? {...rules, relaxedDefaults:true} : rules;
  if (!artRequirements) {
    const errors = p.frames.flatMap((f,i) => unversionedErrors(f.positive,f.negative ?? "",opts)
      .map(reason => `frames[${i}] ${reason}`));
    if (errors.length) throw new PlanError("Invalid prompt plan:\n  " + errors.join("\n  "));
  }
  const collectionFormat = scenes?.format ?? opts.collectionFormat;
  const result = { ...p, ...(artRequirements ? { artRequirements } : {}), ...(collectionFormat ? { collectionFormat } : {}),
    ...(opts.lightFreedom ? { planningStyle: "light-freedom" as const } : {}) };
  if (artRequirements) validated.set(result,inspectScenes(p,opts,artRequirements,scenes));
  return result;
}

export function summarize(p: PromptPlan): string {
  const lines = [`Concept: ${p.concept.title}${p.concept.titleRu ? ` / ${p.concept.titleRu}` : ""}`, p.concept.description, p.concept.shared ?? `Heroine: ${p.concept.heroine}`];
  for (const f of p.frames) lines.push(`  #${f.frame} [${f.model}] ${f.summary}`);
  return lines.join("\n");
}

export const MAX_COLLECTIONS = 3;

/** Accepts 1..MAX_COLLECTIONS (integer); undefined means 1. */
export function parseCount(x: unknown): number {
  if (x === undefined || x === null) return 1;
  if (typeof x !== "number" || !Number.isInteger(x) || x < 1 || x > MAX_COLLECTIONS) {
    throw new PlanError(`collections must be an integer from 1 to ${MAX_COLLECTIONS}`);
  }
  return x;
}

/** Batch Plan = { collections: PromptPlan[] }. Exactly `count` valid plans with distinct titles. */
export function validateBatch(x: unknown, count: number, opts: ValidateOptions = {}): PromptPlan[] {
  const list = (x as { collections?: unknown })?.collections;
  if (!Array.isArray(list) || list.length !== count) {
    throw new PlanError(`Batch plan must contain exactly ${count} collections, got ${Array.isArray(list) ? list.length : "none"}`);
  }
  const options = { ...opts, scenes:opts.contentMode === "scenery" ? undefined : requestScenes(opts) };
  const plans = list.map((p, i) => {
    try {
      return validatePlan(p, options);
    } catch (e) {
      const Failure = e instanceof ArtworkError ? ArtworkError : PlanError;
      throw new Failure(`Collection ${i + 1}: ${(e as Error).message}`);
    }
  });
  const titles = new Set(plans.map((p) => p.concept.title.trim().toLowerCase()));
  if (titles.size !== plans.length) throw new PlanError("Collections in a batch must have distinct concepts (duplicate title)");
  return plans;
}

export const VARIATION_CHOICES = [1, 2, 4];

/** Seed variations per frame: 1, 2 or 4; undefined means 1. */
export function parseVariations(x: unknown): number {
  if (x === undefined || x === null) return 1;
  if (typeof x !== "number" || !VARIATION_CHOICES.includes(x)) throw new PlanError("variations must be 1, 2 or 4");
  return x;
}

export const FRAME_CHOICES = [1, 2, 3, 4];

/** Frames per collection: 1..MAX_FRAMES (integer); undefined means 4 (the pre-NS-014 behaviour). */
export function parseFrames(x: unknown, maximum = MAX_FRAMES): number {
  if (x === undefined || x === null) return MAX_FRAMES;
  if (typeof x !== "number" || !Number.isInteger(x) || x < 1 || x > maximum) throw new PlanError(`frames must be an integer from 1 to ${maximum}`);
  return x;
}
