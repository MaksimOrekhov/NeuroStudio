import { sceneryErrors } from "./scenery.ts";
import type { FrameRules } from "./sceneRules.ts";
import { readPositive, type Requirements } from "./sceneLanguage.ts";
import { checkFrame, diagnostic } from "./sceneValidation.ts";
import {adaptNegative} from "./poseNegative.ts";
import { resolveNegative, executablePrompt, type NegativeState } from "./negativePrompt.ts";
import { randomInt, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ResolutionProfile } from "./resolution.ts";
import { modelIndex, type ImageModelAssignment } from "./imageModels.ts";
import type { Resolved } from "./composition.ts";
import { pngSize } from "./depthLibrary.ts";
import { desktopTarget, checkDesktopGraph, ComfyUnavailableError, FIELDS, MODELS, applyDepth, applyParams, type ComfyClient, type DepthParams, type Graph, type ImageRef } from "./comfy.ts";
import type { Conditioning } from "./depth.ts";
import { frameSnapshot, PlanError, type PromptPlan } from "./promptPlan.ts";
import { writeAtomic } from "./persistence.ts";
import { framePose, type FramePose } from "./poses.ts";

export function checkDesktopPng(png: Buffer, pose?: Parameters<typeof desktopTarget>[0], sceneryPremium = false) {
  const target = desktopTarget(pose, sceneryPremium);
  const [width,height] = pngSize(png) ?? [];
  if (width !== target.width || height !== target.height)
    throw new PlanError(`Desktop: размер PNG не соответствует ${target.width === 2560 ? "QHD" : "1280×720"}`);
}

export function checkArtwork(graph: Graph, rules?: Requirements | FrameRules, expected?: {positive:string; frame?:number}) {
  const text = graph[FIELDS.positive.node]?.inputs[FIELDS.positive.input];
  if (!rules) {
    // A literal manual edit is its own authority. It is not subject to today's art policy.
    if (expected && text !== expected.positive) throw new PlanError(`Invalid final positive: changed after manual edit [frame=${expected.frame ?? 1} trait=positive source=manual expected=verbatim observed=changed]`);
    return;
  }
  const scene: FrameRules = "contract" in rules ? rules :
    {frame:rules.sourceFrame ?? 1, composition:{}, decisions:{}, contract:rules, origin:"saved"};
  // Read the actual executable node afresh, including on every seed variant.
  const errors = typeof text === "string" ? checkFrame(scene,readPositive(text,scene.contract.version))
    : [diagnostic(scene,"positive","present","missing","missing positive")];
  if (expected && text !== expected.positive)
    errors.push(diagnostic(scene,"positive","validated","changed","positive changed after validation"));
  if (errors.length) throw new PlanError("Invalid final positive: " + errors.join(", "));
}

const SEED_MAX = 2 ** 48 - 1;

export interface Job {
  poseControl?: import("./poseControl.ts").Snapshot;
  controlMap?: Buffer;
  frame: number;
  /** 1-based seed variant of the frame; same prompt and settings, only the seed differs. */
  variant: number;
  /** File base name: scene-01 (single variation, legacy) or scene-01-v02. */
  file: string;
  model: PromptPlan["frames"][number]["model"];
  seed: number;
  summary: string;
  graph: Graph;
  negativeOverride?: string;
  /** NS-026: catalog pose of the plan frame (auto pose mode); every seed variant of the frame inherits it. */
  pose?: FramePose;
  /** NS-027: what was actually put into this job's graph when Depth was requested (absent when Depth is off). */
  conditioning?: Conditioning;
}

/** NS-027: per plan frame, the conditioning record and (when the map is applied) the Depth node parameters. */
export type FrameDepth = Map<number, { conditioning: Conditioning; params?: DepthParams }>;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Builds frames x variations jobs (variations = 1 keeps the legacy scene-NN names). Every variant of a frame uses
 * the same prompts and settings; only the seed differs, and all seeds are unique. Execution order groups
 * frames by model (fewer checkpoint reloads); frame numbers stay those of the plan.
 */
export function buildJobs(plan: PromptPlan, base: Graph, slug: string, variations = 1, poseCatalogVersion?: number, depth?: FrameDepth, replaySeeds?: readonly number[], negativeOverride?: string): Job[] {
  if (replaySeeds && (replaySeeds.length!==plan.frames.length || variations!==1 ||
    replaySeeds.some(n=>!Number.isSafeInteger(n)||n<0) || new Set(replaySeeds).size!==replaySeeds.length))
    throw new Error("Expected one unique replay seed per frame");
  const used = new Set<number>();
  const jobs: Job[] = [];
  for (const f of plan.frames) {
    const snapshot = frameSnapshot(plan,f.frame);
    for (let variant = 1; variant <= variations; variant++) {
      let seed = replaySeeds?.[f.frame-1] ?? randomInt(0, SEED_MAX);
      while (used.has(seed)) seed = randomInt(0, SEED_MAX);
      used.add(seed);
      const file = variations === 1 ? `scene-${pad(f.frame)}` : `scene-${pad(f.frame)}-v${pad(variant)}`;
      const params = applyParams(base, {
        positive: f.positive,
        negative: resolveNegative(plan.artRequirements?.negativePolicy,negativeOverride,plan.contentMode).text,
        seed,
        unet: MODELS[f.model],
        filenamePrefix: `NeuroStudio/${slug}/${file}`,
      });
      // NS-027: every seed variant of a frame gets the same decision; the map is added to this job's own copy only.
      const d = depth?.get(f.frame);
      const graph = d?.params ? applyDepth(params, d.params) : params;
      checkArtwork(graph,snapshot?.scene,snapshot);
      const pose = framePose(f.poseId, poseCatalogVersion);
      jobs.push({ ...(negativeOverride !== undefined ? { negativeOverride } : {}), frame: f.frame, variant, file, model: f.model, seed, summary: f.summary, graph, ...(pose ? { pose } : {}), ...(d ? { conditioning: structuredClone(d.conditioning) } : {}) });
    }
  }
  return jobs.sort((a, b) => (a.model === b.model ? a.frame - b.frame || a.variant - b.variant : modelIndex(a.model) - modelIndex(b.model)));
}

export function slugify(title: string): string {
  const s = title.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return s.slice(0, 40) || "collection";
}

export interface FrameRecord {
  poseControl?: import("./poseControl.ts").Snapshot;
  frame: number;
  /** Absent in collections made before NS-006: means variant 1. */
  variant?: number;
  model: string;
  seed: number;
  status: "pending" | "submitted" | "done" | "failed" | "timeout";
  promptId?: string;
  negativePrompt?: NegativeState;
  png?: string;
  seconds?: number;
  error?: string;
  /** NS-017: set only on variants made by targeted regeneration: the variant this one was created from. */
  sourceVariant?: number;
  /** NS-017: true when the positive prompt was edited before regenerating (absent otherwise). */
  promptEdited?: boolean;
  /** NS-026: the pose this image's prompt was PLANNED with (auto pose mode only); not a check of the image. promptAsPlanned=false after a prompt edit. */
  pose?: FramePose;
  /** NS-027: conditioning actually used (Depth map or text-only with the reason). Absent when Depth was not requested. */
  conditioning?: Conditioning;
  /** NS-031: set only on variants made by local repair (Inpainting v2) of `sourceVariant`. The full record is in the variant's sidecar. */
  repair?: RepairSummary;
}

/** NS-031: what the gallery needs to know about a repaired variant (no graph, no base parameters). */
export interface RepairSummary {
  method: "inpainting-v2";
  preset: "remove" | "fix" | "custom";
  denoise: number;
  strength: number;
  /** Processing area side in source pixels (512 is scaled x2 to the 1024 working size). */
  region: 512 | 1024;
  /** [x0, y0, x1, y1] of the processing area in the source image. */
  crop: [number, number, number, number];
  /** The repair description the user typed (English). */
  text: string;
  /** Files of this repair, relative to the collection folder. */
  files: { mask: string; blend: string; raw: string };
}

export function sceneryPass(g: Generation | undefined, model: string) {
  if (g?.sceneryPremium === undefined) return false;
  if (g.contentMode !== "scenery" || g.resolutionProfile !== "desktop" ||
      g.width !== 1280 || g.height !== 720 || model !== "crimson-oath-v03" ||
      !["gentle", "balanced"].includes(g.sceneryPremium))
    throw new PlanError("Несовместимый первый проход Desktop Scenery Premium");
  return true;
}

export interface Generation {
  sceneryPremium?: "gentle" | "balanced";
  /** Private orders require manual selection for a local release. */
  customCollection?: boolean;
  contentMode?: import("./contentMode.ts").ContentMode;
  resolutionProfile?: ResolutionProfile;
  width?: number;
  height?: number;
  theme: string | null;
  imageModels: ImageModelAssignment;
  /** Final per-frame composition requirements after inheritance (Auto fields absent); null = none given. */
  composition: Resolved | null;
  /** NS-026: present only when the run used the pose catalog. */
  pose?: { mode: "auto"; catalogVersion: number };
  /** NS-027: present only when Depth was requested; libraryVersion null = the library was unavailable. */
  depth?: { mode: "auto"; libraryVersion: number | null };
}

export interface Manifest {
  /** Provenance for initial release selection, not consent to publish. */
  releasePrivacy?: "public" | "private";
  collectionFormat?: PromptPlan["collectionFormat"];
  title: string;
  createdAt: string;
  status: "running" | "done" | "failed";
  dir: string;
  /** model / reasoningEffort: the user's explicit choice, null = Codex default. The effective model is not known to us. */
  codex?: { director?: string; seconds: number; tokens: unknown; model?: string | null; reasoningEffort?: string | null };
  comfySeconds?: number;
  /** Seed variants per frame (absent in older collections: 1). */
  variations?: number;
  /** Frames in the collection (absent in collections made before NS-014: 4). */
  frameCount?: number;
  /** What this collection was generated with (NS-014). Absent in older collections. The Prompt Plan itself is not duplicated here. */
  generation?: Generation;
  frames: FrameRecord[];
}

type Client = Pick<ComfyClient, "systemStats" | "checkDependencies" | "submit" | "waitForImages" | "download">;

/**
 * Runs the jobs one at a time. Never resubmits: a failed or timed-out job stops the run,
 * its prompt_id (if accepted) stays in the manifest. Does not touch the ComfyUI queue.
 */
export async function runCollection(opts: {
  plan: PromptPlan;
  jobs: Job[];
  dir: string;
  client: Client;
  codex?: Manifest["codex"];
  generation?: Generation;
  frameTimeoutMs?: number;
  log?: (s: string) => void;
  /** Cancellation boundary before changing a pending frame or submitting its graph. */
  beforeSubmit?: () => void;
  onGenerated?: (file:string,graph:Graph,promptId:string,bytes:Buffer,negative?:string)=>void;
  /** Called after every manifest save (progress for UIs). */
  onProgress?: (m: Manifest) => void;
}): Promise<Manifest> {
  const { plan, jobs, dir, client } = opts;
  if (opts.generation?.contentMode && opts.generation.contentMode !== (plan.contentMode ?? "character"))
    throw new PlanError("Content mode mismatch");
  const desktop = opts.generation?.resolutionProfile === "desktop" || plan.resolutionProfile === "desktop";
  if (desktop) for (const job of jobs) checkDesktopGraph(job.graph, job.poseControl, sceneryPass(opts.generation, job.model));
  const log = opts.log ?? (() => {});
  const frameTimeoutMs = opts.frameTimeoutMs ?? 20 * 60_000;
  await mkdir(dir, { recursive: true });
  for (const j of jobs) if (j.poseControl && j.variant===1) {
    await writeAtomic(join(dir, "pose-"+j.poseControl.sha+".png"),j.controlMap!);
  }
  await writeAtomic(join(dir, "prompt-plan.json"), JSON.stringify(plan, null, 2));

  const m: Manifest = {
    releasePrivacy: opts.generation?.customCollection ? "private" : "public",
    title: plan.concept.title,
    collectionFormat: plan.collectionFormat,
    createdAt: new Date().toISOString(),
    status: "running",
    dir,
    codex: opts.codex,
    variations: Math.max(1, ...jobs.map((j) => j.variant)),
    frameCount: plan.frames.length,
    generation: plan.contentMode === "scenery" ? {
      ...(opts.generation ?? {theme:null,composition:null,imageModels:{mode:"custom",models:plan.frames.map(f=>f.model)}}),
      contentMode:"scenery",
    } : opts.generation,
    frames: jobs.map((j) => ({ frame: j.frame, variant: j.variant, model: j.model, seed: j.seed, status: "pending", ...(j.poseControl ? {poseControl:j.poseControl} : {}), ...(j.pose ? { pose: j.pose } : {}), ...(j.conditioning ? { conditioning: j.conditioning } : {}) })),
  };
  const save = async () => {
    await writeAtomic(join(dir, "collection.json"), JSON.stringify(m, null, 2));
    opts.onProgress?.(m);
  };
  const t0 = Date.now();
  let current: FrameRecord | undefined;
  let failure: unknown;

  try {
    await client.systemStats();
    // One check per model, plus one per Depth map and model (NS-027): a Depth job uses nodes and files a plain job does not.
    const checked = new Set<string>();
    for (const job of jobs) {
      const key = job.conditioning?.mode === "depth" ? `${job.model} ${job.conditioning.comfyImage}` : job.model;
      if (checked.has(key)) continue;
      checked.add(key);
      const problems = await client.checkDependencies(job.graph);
      if (problems.length) throw new Error(`Missing dependencies for ${job.model}${job.conditioning?.mode === "depth" ? " with Depth" : ""}:\n  ${problems.join("\n  ")}`);
    }
    await save();

    for (const [i, job] of jobs.entries()) {
      opts.beforeSubmit?.();
      const rec = m.frames[i];
      current = rec;
      const name = job.file;
      const tj = Date.now();
      log(`[${i + 1}/${jobs.length}] ${name} ${job.model}: submitting`);
      const { text: originalNegative, source: negativeSource } = resolveNegative(plan.artRequirements?.negativePolicy, job.negativeOverride,plan.contentMode);
      const poseNegative = job.poseControl && process.env.NEUROSTUDIO_POSE_NEGATIVE==="1"
        ? adaptNegative(job.poseControl.scene.choice,originalNegative,negativeSource!=="standard") : undefined;
      const negative = poseNegative?.applied ?? originalNegative;
      const checkedPrompt = executablePrompt(job.graph, negative);
      if (negative && (!checkedPrompt.state.encoders || checkedPrompt.graph[FIELDS.negative.node]?.inputs.text !== negative))
        throw new PlanError("Negative Prompt mismatch before submission");
      if (plan.contentMode === "scenery") {
        const original = plan.frames[job.frame-1].positive;
        if (checkedPrompt.graph[FIELDS.positive.node]?.inputs.text !== original || sceneryErrors(original).length)
          throw new PlanError("Invalid scenery positive before submission");
      }
      const snapshot = frameSnapshot(plan,job.frame);
      const artRequirements = snapshot?.scene.contract;
      checkArtwork(checkedPrompt.graph,snapshot?.scene,snapshot);
      rec.negativePrompt = checkedPrompt.state;
      rec.promptId = await client.submit(checkedPrompt.graph, randomUUID(), negative); // failure here: nothing was accepted
      rec.status = "submitted";
      await save();
      let images: ImageRef[];
      let history: unknown;
      try {
        ({ images, history } = await client.waitForImages(rec.promptId, frameTimeoutMs));
      } catch (e) {
        // Indeterminate (timeout or ComfyUI vanished while the accepted job may still run): keep prompt_id, never resubmit.
        rec.status = /timed out/i.test((e as Error).message) || e instanceof ComfyUnavailableError ? "timeout" : "failed";
        throw e;
      }
      const png = await client.download(images[0]);
      if (desktop) checkDesktopPng(png, job.poseControl, sceneryPass(opts.generation, job.model));
      const seconds = (Date.now() - tj) / 1000;
      await writeAtomic(join(dir, `${name}.png`), png);
      await writeAtomic(
        join(dir, `${name}.json`),
        JSON.stringify({ contentMode:plan.contentMode, artRequirements, negativeSource, ...(poseNegative?{poseNegative,negativeInput:negative}:{}), negativeOverride: job.negativeOverride, frame: job.frame, model: job.model, summary: job.summary, variant: job.variant, seed: job.seed, ...(job.poseControl ? {poseControl:job.poseControl} : {}), ...(job.pose ? { pose: job.pose } : {}), ...(job.conditioning ? { conditioning: job.conditioning } : {}), promptId: rec.promptId, seconds, image: images[0], graph: checkedPrompt.graph, negativePrompt: rec.negativePrompt, history }, null, 2),
      );
      opts.onGenerated?.(name+'.png',checkedPrompt.graph,rec.promptId,png,negative);
      rec.png = `${name}.png`;
      rec.seconds = seconds;
      rec.status = "done";
      await save();
      log(`    done in ${rec.seconds.toFixed(1)}s -> ${rec.png}`);
      current = undefined;
    }
    m.status = "done";
  } catch (e) {
    failure = e;
    m.status = "failed";
    if (current) {
      current.error = (e as Error).message;
      if (current.status !== "timeout") current.status = "failed";
    }
    throw Object.assign(e as Error, { manifest: m });
  } finally {
    m.comfySeconds = (Date.now() - t0) / 1000;
    try {
      await save();
    } catch (e) {
      if (!failure) throw e;
      log(`Could not save collection status: ${(e as Error).message}`);
    }
  }
  return m;
}
