import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FIELDS, MODELS, type ComfyClient, type Graph } from "../src/comfy.ts";
import { titleOf } from "../src/displayTitle.ts";
import { IMAGE_MODELS, MAX_FRAMES } from "../src/imageModels.ts";
import {
  EXPANSION_LOCKS, EXPANSION_MODES, MAX_SOURCE_PROMPT,
  type ExpansionLock, type ExpansionRecord, type ExpansionRequest, type GalleryPromptSource,
} from "../src/promptExpansion.ts";
import { collectionDir, parseFrame, parseVariant, readManifest, RegenError } from "../src/regenerate.ts";
import { RN } from "../src/repair.ts";

function isPositive(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_SOURCE_PROMPT;
}

export function parseExpansion(value: unknown): ExpansionRequest | undefined {
  if (value === undefined) return undefined;
  const raw = value as Partial<ExpansionRequest> | null;
  if (!raw || typeof raw !== "object" || !raw.source) throw new Error("Missing prompt expansion source");
  const s = raw.source;
  const mode = raw.mode ?? "preserve";
  if (!EXPANSION_MODES.includes(mode)) throw new Error("Unknown expansion mode");
  const locks = raw.locks ?? [];
  if (!Array.isArray(locks) || locks.length > EXPANSION_LOCKS.length ||
    !locks.every((key: ExpansionLock) => EXPANSION_LOCKS.includes(key))) throw new Error("Unknown expansion lock");
  const includeOriginal = raw.includeOriginal ?? (s.kind === "gallery");
  const exactFirst = raw.exactFirst ?? false;
  if (typeof includeOriginal !== "boolean" || typeof exactFirst !== "boolean") throw new Error("Invalid original settings");
  if (s.kind === "text" && isPositive(s.positive) && !includeOriginal) {
    return { source: { kind: "text", positive: s.positive }, mode, locks: [...new Set(locks)], includeOriginal, exactFirst };
  }
  if (s.kind === "gallery" && typeof s.collectionId === "string" && !exactFirst) {
    return {
      source: { kind: "gallery", collectionId: s.collectionId, frame: parseFrame(s.frame, MAX_FRAMES), variant: parseVariant(s.variant) },
      mode, locks: [...new Set(locks)], includeOriginal, exactFirst,
    };
  }
  throw new Error(`Invalid expansion source (positive prompt must contain 1–${MAX_SOURCE_PROMPT} characters)`);
}

const unavailable = () => new RegenError("EXPANSION_SOURCE_UNAVAILABLE", "The chosen variant has no readable PNG, actual positive prompt or recognized checkpoint", 409);

/** Expansion needs the actual CLIP input, including a local repair's input, without requiring a replayable graph. */
export async function readGalleryPrompt(dir: string, source: GalleryPromptSource) {
  const { collectionId, frame, variant } = source;
  const manifest = await readManifest(dir, collectionId);
  const rec = manifest.frames.find(f => f.frame === frame && (f.variant ?? 1) === variant);
  if (rec?.status !== "done" || !rec.png || !/^scene-\d{2}(-v\d{2})?\.png$/.test(rec.png)) throw unavailable();
  const cdir = collectionDir(dir, collectionId);
  try {
    const side = JSON.parse(await readFile(join(cdir, rec.png.replace(/\.png$/, ".json")), "utf8")) as { graph?: Graph; repair?: unknown };
    const repair = !!(rec.repair || side.repair);
    const pos = side.graph?.[repair ? RN.pos : FIELDS.positive.node];
    const unet = side.graph?.[repair ? RN.unet : FIELDS.unet.node];
    const model = IMAGE_MODELS.find(m => m.checkpoint === unet?.inputs?.[FIELDS.unet.input])?.id;
    const positive = pos?.inputs?.[FIELDS.positive.input];
    if (!model || unet?.class_type !== FIELDS.unet.cls || pos?.class_type !== FIELDS.positive.cls || !isPositive(positive)) throw unavailable();
    const titleRu: string | undefined = await readFile(join(cdir, "prompt-plan.json"), "utf8")
      .then(s => JSON.parse(s).concept?.titleRu, () => undefined).catch(() => undefined);
    const png = await readFile(join(cdir, rec.png));
    if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw unavailable();
    const ref: Extract<ExpansionRecord["source"], { kind: "gallery" }> = {
      ...source, title: titleOf({ title: manifest.title, titleRu, id: collectionId }), model, seed: rec.seed,
    };
    return { ref, positive, png, graph: side.graph!, repair };
  } catch {
    throw unavailable();
  }
}

export type GalleryPrompt = Awaited<ReturnType<typeof readGalleryPrompt>>;

/** Unknown availability (e.g. ComfyUI is offline) still permits selecting the source model. */
export async function sourceModelAvailable(client: Partial<Pick<ComfyClient, "objectInfo">>, model: GalleryPrompt["ref"]["model"]) {
  const info = await client.objectInfo?.().catch(() => undefined);
  const choices = info?.UNETLoader?.input?.required?.unet_name?.[0];
  return !Array.isArray(choices) || choices.includes(MODELS[model]);
}
