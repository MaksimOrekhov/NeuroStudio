import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Manifest } from "../src/collection.ts";
import { FIELDS, MODELS, type ComfyClient, type Graph } from "../src/comfy.ts";
import { titleOf } from "../src/displayTitle.ts";
import { IMAGE_MODELS, MAX_FRAMES } from "../src/imageModels.ts";
import {
  EXPANSION_LOCKS, EXPANSION_MODES, MAX_SOURCE_PROMPT,
  type ExpansionLock, type ExpansionRecord, type ExpansionRequest, type GalleryPromptSource, type RetainedGalleryPrompt,
} from "../src/promptExpansion.ts";
import { collectionDir, MAX_VARIANT, parseFrame, parseVariant, readManifest, RegenError } from "../src/regenerate.ts";
import { readRepairBase, repairModelSupported, RN } from "../src/repair.ts";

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

const unavailable = (reason: string) => new RegenError("EXPANSION_SOURCE_UNAVAILABLE", reason, 409);
const promptUnavailable = () => unavailable("Не удалось восстановить художественный промпт из сохранённых вариантов кадра.");
const pngUnavailable = () => unavailable("Исходный PNG отсутствует или повреждён.");

interface Sidecar {
  graph?: Graph;
  frame?: number;
  variant?: number;
  sourceVariant?: number;
  repair?: true | { base?: unknown };
  retainedPrompt?: RetainedGalleryPrompt;
}

async function loadVariant(cdir: string, manifest: Manifest, frame: number, variant: number) {
  const slots = manifest.frames.filter(f => f.frame === frame && (f.variant ?? 1) === variant);
  const rec = slots[0];
  if (slots.length !== 1 || rec.status !== "done") throw promptUnavailable();
  const stem = `scene-${String(frame).padStart(2, "0")}`;
  const numbered = `${stem}-v${String(variant).padStart(2, "0")}.png`;
  if (!rec.png || (rec.png !== numbered && !(variant === 1 && rec.png === stem + ".png"))) throw promptUnavailable();
  const path = join(cdir, rec.png);
  let side: Sidecar;
  try {
    side = JSON.parse(await readFile(path.replace(/\.png$/, ".json"), "utf8"));
  } catch {
    throw promptUnavailable();
  }
  if (!side || typeof side !== "object" || (side.frame !== undefined && side.frame !== frame) ||
      (side.variant !== undefined && side.variant !== variant)) throw promptUnavailable();
  const repaired = !!(rec.repair || side.repair || side.graph?.[RN.composite] || side.graph?.[RN.pos]);
  return { rec, side, path, repaired, variant };
}

function isGallerySource(value: unknown): value is GalleryPromptSource {
  const ref = value as Partial<GalleryPromptSource> | null;
  return !!ref && ref.kind === "gallery" && typeof ref.collectionId === "string" &&
    /^[A-Za-z0-9._-]+$/.test(ref.collectionId) && ref.collectionId !== "." && ref.collectionId !== ".." &&
    typeof ref.frame === "number" && Number.isInteger(ref.frame) && ref.frame >= 1 && ref.frame <= MAX_FRAMES &&
    typeof ref.variant === "number" && Number.isInteger(ref.variant) && ref.variant >= 1 && ref.variant <= MAX_VARIANT;
}

async function artisticPrompt(cdir: string, manifest: Manifest, source: GalleryPromptSource, selected: Awaited<ReturnType<typeof loadVariant>>) {
  let current = selected;
  for (;;) {
    const here = { ...source, variant: current.variant };
    const saved = current.side.retainedPrompt;
    if (current.rec.includedOriginal && saved) {
      if (!isPositive(saved.positive) || !isGallerySource(saved.promptSource) || !isGallerySource(saved.imageOrigin)) throw promptUnavailable();
      return { positive: saved.positive, promptSource: saved.promptSource };
    }
    if (!current.repaired) {
      const pos = current.side.graph?.[FIELDS.positive.node];
      const positive = pos?.inputs?.[FIELDS.positive.input];
      if (pos?.class_type !== FIELDS.positive.cls || !isPositive(positive)) throw promptUnavailable();
      return { positive, promptSource: here };
    }
    const parent = current.rec.sourceVariant;
    // Repairs only reference an earlier variant of the same frame. Strict descent also rejects cycles.
    if (parent === undefined || !Number.isInteger(parent) || parent < 1 || parent >= current.variant ||
        (current.side.sourceVariant !== undefined && current.side.sourceVariant !== parent)) throw promptUnavailable();
    current = await loadVariant(cdir, manifest, source.frame, parent);
    if (!(await stat(current.path).then(s => s.isFile(), () => false))) throw promptUnavailable();
  }
}

async function readPng(path: string) {
  try {
    const bytes = await readFile(path);
    if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw pngUnavailable();
    // libpng can decode pixels from a truncated stream that ends before IEND.
    // Walk the chunk boundaries so a partial file cannot pass solely on its decodable pixels.
    let offset = 8;
    while (offset + 12 <= bytes.length && bytes.toString("ascii", offset + 4, offset + 8) !== "IEND") {
      offset += 12 + bytes.readUInt32BE(offset);
    }
    if (offset + 12 !== bytes.length || bytes.subarray(offset).toString("hex") !== "0000000049454e44ae426082") throw pngUnavailable();
    await sharp(bytes, { failOn: "warning" }).raw().toBuffer();
    return bytes;
  } catch {
    throw pngUnavailable();
  }
}

/** Snapshot the selected PNG and checkpoint separately from the artistic input used to expand it. */
export async function readGalleryPrompt(dir: string, source: GalleryPromptSource) {
  const { collectionId, frame, variant } = source;
  const manifest = await readManifest(dir, collectionId);
  const cdir = collectionDir(dir, collectionId);
  const selected = await loadVariant(cdir, manifest, frame, variant);
  const graph = selected.side.graph;
  const unet = graph?.[selected.repaired ? RN.unet : FIELDS.unet.node];
  const model = IMAGE_MODELS.find(m => m.checkpoint === unet?.inputs?.[FIELDS.unet.input])?.id;
  if (!graph || !model || unet?.class_type !== FIELDS.unet.cls) throw unavailable("Не удалось определить фактическую модель выбранного изображения.");
  const { positive, promptSource } = await artisticPrompt(cdir, manifest, source, selected);
  const savedOrigin = selected.rec.includedOriginal && selected.side.retainedPrompt?.imageOrigin;
  const previous = selected.rec.includedOriginal && manifest.generation?.expansion?.source;
  const imageOrigin = isGallerySource(savedOrigin) ? savedOrigin
    : isGallerySource(previous) ? { kind: "gallery" as const, collectionId: previous.collectionId, frame: previous.frame, variant: previous.variant }
    : source;
  const titleRu: string | undefined = await readFile(join(cdir, "prompt-plan.json"), "utf8")
    .then(s => JSON.parse(s).concept?.titleRu).catch(() => undefined);
  const png = await readPng(selected.path);
  const base = readRepairBase(typeof selected.side.repair === "object" ? selected.side.repair?.base : undefined);
  const repair = selected.repaired ? base && repairModelSupported(model, base.unet) ? { base } : true as const : undefined;
  const ref: Extract<ExpansionRecord["source"], { kind: "gallery" }> = {
    ...source, title: titleOf({ title: manifest.title, titleRu, id: collectionId }), model, seed: selected.rec.seed,
    imageOrigin, promptSource,
  };
  return { ref, positive, png, graph, repair, retainedPrompt: { imageOrigin, promptSource, positive } };
}

export type GalleryPrompt = Awaited<ReturnType<typeof readGalleryPrompt>>;

/** Unknown availability (e.g. ComfyUI is offline) still permits selecting the source model. */
export async function sourceModelAvailable(client: Partial<Pick<ComfyClient, "objectInfo">>, model: GalleryPrompt["ref"]["model"]) {
  const info = await client.objectInfo?.().catch(() => undefined);
  const choices = info?.UNETLoader?.input?.required?.unet_name?.[0];
  return !Array.isArray(choices) || choices.includes(MODELS[model]);
}
